"""Cloud uploads: pushing a business object's .dat into a pod's HCM instance.

A real push is the Oracle HCM Data Loader sequence:

  1. build the business-object .dat (here, on the server);
  2. upload it to Universal Content Management (UCM)          -> ContentId
  3. submit it as a data set (createFileDataSet)              -> RequestId
  4. poll the data set (GET dataLoadDataSets/{RequestId}) until the
     import phase and then the load phase finish.

There is no real instance behind this mockup, so steps 2-4 are simulated —
but in the same shape, with the same endpoints, codes and counts, so a real
client can replace `snapshot` without the console changing. An upload row
stores only what was decided when it started (who, what, where, and how it
will end); everything else — which calls have been made, what each poll
returned, the counts — is derived from the time since it started. That keeps
every GET consistent and makes the history exact after a restart.
"""
from __future__ import annotations

import time
import zlib

HCM_REST = "/hcmRestApi/resources/11.13.18.05/dataLoadDataSets"
POLL_EVERY = 2.0  # seconds between status polls, as a real client would

# Seconds from the start at which each step finishes.
T_BUILD = 1.5
T_UCM = 4.0
T_SUBMIT = 5.5
T_IMPORT = 13.5
T_LOAD = 21.5
T_UCM_FAIL = 3.5  # an unreachable pod fails while uploading to UCM

LINES_PER_COMPONENT = 24


def _seed(*parts):
    return zlib.crc32("|".join(str(p) for p in parts).encode())


def plan(upload, pod, validated):
    """Decide how an upload will end, from facts known when it starts.

    - a pod that isn't reachable (never tested / no service account) rejects
      the UCM upload;
    - components that never passed Validate load with record errors;
    - otherwise the data set succeeds.
    """
    total = len(upload["components"]) * LINES_PER_COMPONENT
    if not pod or not pod.get("oracleUser") or not pod.get("reachable"):
        return {"outcome": "rejected", "records": total, "errors": 0}
    unvalidated = [c for c in upload["components"] if c not in validated]
    errors = 0
    if unvalidated:
        # Only the unvalidated components' lines can fail.
        room = LINES_PER_COMPONENT * len(unvalidated)
        errors = min(room, 3 + _seed(upload["id"], *unvalidated) % room)
    return {"outcome": "errors" if errors else "success", "records": total, "errors": errors}


def _ids(upload):
    seed = _seed(upload["id"], upload["fileName"], upload["startedAt"])
    return {"contentId": "UCMFA%08d" % (seed % 100000000),
            "requestId": str(300100000000000 + seed % 900000000)}


def _pct(t, start, end):
    if t <= start:
        return 0
    if t >= end:
        return 100
    return int((t - start) * 100 / (end - start))


def _stamp(epoch):
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(epoch)) + "Z"


def snapshot(upload, now=None, detail=True):
    """The upload as the console shows it at `now`: overall status, each
    step, the counts, and (with `detail`) every call made to the instance."""
    now = time.time() if now is None else now
    t = max(0.0, now - upload["startedAt"])
    p = upload["plan"]
    ids = _ids(upload)
    records, errors = p["records"], p["errors"]
    rejected = p["outcome"] == "rejected"
    end = T_UCM_FAIL if rejected else T_LOAD
    done = t >= end

    def step(key, label, start, finish, state_fn, detail_text):
        state = state_fn()
        return {"key": key, "label": label, "state": state,
                "startedAt": _stamp(upload["startedAt"] + start) if t >= start else None,
                "finishedAt": _stamp(upload["startedAt"] + finish) if state in ("done", "failed") else None,
                "detail": detail_text}

    def phase(start, finish, fail=False):
        def fn():
            if t < start:
                return "waiting"
            if t < finish:
                return "running"
            return "failed" if fail else "done"
        return fn

    import_pct = _pct(t, T_SUBMIT, T_IMPORT)
    load_pct = _pct(t, T_IMPORT, T_LOAD)
    loaded_ok = (records - errors) * load_pct // 100
    load_err = errors * load_pct // 100

    size_kb = max(1, records * 180 // 1024)
    steps = [
        step("build", "Build the .dat file", 0, T_BUILD, phase(0, T_BUILD),
             "%s · %d component%s · %d lines · %d KB" % (
                 upload["fileName"], len(upload["components"]), "" if len(upload["components"]) == 1 else "s",
                 records + len(upload["components"]), size_kb)),
    ]
    if rejected:
        steps.append(step("ucm", "Upload to UCM", T_BUILD, T_UCM_FAIL, phase(T_BUILD, T_UCM_FAIL, fail=True),
                          "401 Unauthorized — %s rejected the service account. Test the pod on the Pods page, then push again." % upload["podName"]
                          if t >= T_UCM_FAIL else "Sending %s to %s" % (upload["fileName"], upload["podName"])))
        for key, label in (("submit", "Submit the data set"), ("import", "Import"), ("load", "Load")):
            steps.append({"key": key, "label": label, "state": "skipped" if done else "waiting",
                          "startedAt": None, "finishedAt": None, "detail": "Not reached"})
    else:
        steps += [
            step("ucm", "Upload to UCM", T_BUILD, T_UCM, phase(T_BUILD, T_UCM),
                 "ContentId %s" % ids["contentId"] if t >= T_UCM else "Sending %s to %s" % (upload["fileName"], upload["podName"])),
            step("submit", "Submit the data set", T_UCM, T_SUBMIT, phase(T_UCM, T_SUBMIT),
                 "RequestId %s" % ids["requestId"] if t >= T_SUBMIT else "createFileDataSet with ContentId %s" % ids["contentId"]),
            step("import", "Import", T_SUBMIT, T_IMPORT, phase(T_SUBMIT, T_IMPORT),
                 "%d of %d lines imported" % (records * import_pct // 100, records)),
            step("load", "Load", T_IMPORT, T_LOAD, phase(T_IMPORT, T_LOAD),
                 "%d loaded · %d in error" % (loaded_ok, load_err) if t >= T_IMPORT else "Waits for the import to finish"),
        ]

    if not done:
        status, phase_label = "In progress", next(s["label"] for s in steps if s["state"] == "running") if any(
            s["state"] == "running" for s in steps) else "Starting"
    elif rejected:
        status, phase_label = "Failed", "Upload to UCM"
    elif errors:
        status, phase_label = "Completed with errors", "Load"
    else:
        status, phase_label = "Succeeded", "Load"

    out = {k: upload[k] for k in ("id", "name", "fileName", "workspaceId", "workspaceName", "podId", "podName",
                                    "module", "bo", "components", "startedBy")}
    out.update({
        "startedAt": _stamp(upload["startedAt"]),
        "finishedAt": _stamp(upload["startedAt"] + end) if done else None,
        "durationSeconds": round(min(t, end), 1),
        "status": status,
        "phase": phase_label,
        "contentId": ids["contentId"] if (not rejected and t >= T_UCM) else None,
        "requestId": ids["requestId"] if (not rejected and t >= T_SUBMIT) else None,
        "counts": {"records": records,
                   "imported": records * import_pct // 100 if not rejected else 0,
                   "loaded": loaded_ok if not rejected else 0,
                   "errors": load_err if not rejected else 0},
        "steps": steps,
    })
    if detail:
        out["calls"] = _calls(upload, t, ids, rejected)
    return out


def _calls(upload, t, ids, rejected):
    """Every request made to the instance so far, oldest first."""
    at = lambda s: _stamp(upload["startedAt"] + s)  # noqa: E731
    calls = []
    if t >= T_BUILD:
        calls.append({"at": at(T_BUILD), "method": "POST", "path": HCM_REST + "/action/uploadFile",
                      "status": None, "summary": "Sending %s (base64, zip)" % upload["fileName"]})
    if rejected:
        if t >= T_UCM_FAIL:
            calls[-1].update(status=401, summary="401 Unauthorized — service account rejected")
        return calls
    if t >= T_UCM:
        calls[-1].update(status=200, summary="ContentId: %s" % ids["contentId"])
        calls.append({"at": at(T_UCM), "method": "POST", "path": HCM_REST + "/action/createFileDataSet",
                      "status": 201 if t >= T_SUBMIT else None,
                      "summary": ("RequestId: %s · FileAction: IMPORT_AND_LOAD" % ids["requestId"])
                      if t >= T_SUBMIT else "ContentId %s, FileAction IMPORT_AND_LOAD" % ids["contentId"]})
    s = T_SUBMIT + POLL_EVERY
    records, errors = upload["plan"]["records"], upload["plan"]["errors"]
    while s <= min(t, T_LOAD + POLL_EVERY):
        ip, lp = _pct(s, T_SUBMIT, T_IMPORT), _pct(s, T_IMPORT, T_LOAD)
        if s >= T_LOAD:
            code = "ORA_ERROR" if errors else "ORA_SUCCESS"
            summary = "DataSetStatusCode %s · LoadSuccessCount %d · LoadErrorCount %d" % (code, records - errors, errors)
        elif ip < 100:
            summary = "ImportStatusCode ORA_IN_PROGRESS · ImportPercentageComplete %d" % ip
        else:
            summary = "ImportStatusCode ORA_SUCCESS · LoadStatusCode ORA_IN_PROGRESS · LoadPercentageComplete %d" % lp
        calls.append({"at": at(s), "method": "GET", "path": "%s/%s" % (HCM_REST, ids["requestId"]),
                      "status": 200, "summary": summary})
        if s >= T_LOAD:
            break
        s += POLL_EVERY
    return calls


def start(state, user, workspace, pod, body, validated, now=None):
    """Record a new upload. Returns the stored row."""
    now = time.time() if now is None else now
    components = [c for c in (body.get("components") or []) if isinstance(c, str)]
    upload = {
        "id": max([u["id"] for u in state["uploads"]], default=0) + 1,
        "name": str(body.get("name") or body.get("bo") or "Upload")[:120],
        "fileName": str(body.get("fileName") or "%s.dat" % body.get("bo", "upload"))[:160],
        "workspaceId": workspace["id"], "workspaceName": workspace["name"],
        "podId": pod["id"] if pod else None, "podName": pod["name"] if pod else "No pod",
        "module": str(body.get("module") or ""), "bo": str(body.get("bo") or ""),
        "components": components,
        "startedBy": user["username"],
        "startedAt": now,
    }
    upload["plan"] = plan(upload, pod, validated)
    state["uploads"].append(upload)
    return upload


# Demo history so the audit opens with something in it: uploads that finished
# hours ago, one of each outcome.
_DEMO = [
    # (workspace id, module, bo, components, hours ago, validated?, started by)
    (2, "Core HR", "Worker", ["PersonName", "Assignment", "Work Relationship"], 26, True, "admin"),
    (2, "Core HR", "Organization", ["Department"], 20, False, "john.doe"),
    (1, "Core HR", "Worker", ["PersonName", "National Identifier"], 5, True, "admin"),
    (3, "Payroll", "Element Entry", ["ElementEntry"], 3, True, "Priya"),
    (4, "Core HR", "Organization", ["Department", "Location"], 1.5, True, "user"),
]


def ensure(state, now=None):
    """Give old state files an uploads list, seeded with demo history once."""
    if "uploads" in state:
        return False
    state["uploads"] = []
    now = time.time() if now is None else now
    workspaces = {w["id"]: w for w in state.get("workspaces", [])}
    pods = {p["id"]: p for p in state.get("pods", [])}
    for ws_id, module, bo, components, hours, ok, who in _DEMO:
        ws = workspaces.get(ws_id)
        if not ws:
            continue
        pod = pods.get(ws.get("podId"))
        count = sum(1 for u in state["uploads"] if u["bo"] == bo and u["workspaceId"] == ws_id)
        name = bo if not count else "%s_%d" % (bo, count)
        user = {"username": who}
        body = {"name": name, "fileName": "%s.dat" % bo.replace(" ", "_"), "module": module, "bo": bo,
                "components": components}
        start(state, user, ws, pod, body, set(components) if ok else set(), now=now - hours * 3600)
    return True
