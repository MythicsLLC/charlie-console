"""JSON endpoints.

Access rules live here rather than in the browser, so the two product rules
that matter are enforced for real:

  * only administrators can create an HDL workspace;
  * only administrators register a pod - an analyst loads through the service
    account an admin stored on it, and cannot mint one;
  * an analyst is scoped by workspace membership - never by customer or
    instance - and simply is not sent data for workspaces they cannot reach.
"""
from __future__ import annotations

import re
import zlib

from . import ai, conditions as sql_conditions, generic_rules, schema as sql_schema, store, uploads


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


# --------------------------------------------------------------------------
# session helpers
# --------------------------------------------------------------------------
def resolve_user(state, username):
    for user in state["users"]:
        if user["username"] == username:
            return user
    raise ApiError(401, "Unknown user '%s'" % username)


def is_admin(user):
    return user["role"] == "Administrator"


def require_admin(user):
    if not is_admin(user):
        raise ApiError(403, "Administrators only")


def is_customer(user):
    """A customer account: sees the upload audit for its own pods, nothing else."""
    return user["role"] == "Customer"


def customer_pods(user):
    return set(user.get("customerPods", []))


def visible_workspaces(state, user):
    if is_customer(user):
        return []
    if user.get("allWorkspaces"):
        return list(state["workspaces"])
    allowed = set(user.get("workspaces", []))
    return [w for w in state["workspaces"] if w["id"] in allowed]


def require_workspace(state, user, workspace_id):
    for workspace in visible_workspaces(state, user):
        if workspace["id"] == workspace_id:
            return workspace
    raise ApiError(403, "No access to workspace %s" % workspace_id)


def workspace_components(workspace):
    components = set()
    for objects in workspace["structure"].values():
        for names in objects.values():
            components.update(names)
    return components


def rule_sql(state, rule, component, module=None):
    """The SQL a rule runs as against one component.

    A component rule carries its own SQL. A common rule is generated from the
    component's schema, so it always names columns that actually exist.
    """
    if rule.get("scope") != "common":
        return rule.get("sql", "")
    if module is None:
        module = component_module(state, component)
    schema = sql_schema.build(state, component, module)
    if rule.get("kind"):
        return generic_rules.build(schema, rule["kind"]) or ""
    # Authored with the condition builder over attribute classes.
    try:
        return sql_conditions.build(schema, rule.get("join"), rule.get("conditions") or [])
    except sql_conditions.ConditionError:
        return ""


# A rule is drafted, becomes configured once its author has tested it, and is
# only usable in a workspace after an administrator approves it.
RULE_STATES = ("draft", "configured", "approved")


def can_edit_rule(user, rule):
    """Authors manage their own rules until approval; admins manage any."""
    if is_admin(user):
        return True
    return rule.get("created_by") == user["username"] and rule.get("status") != "approved"


def require_rule_access(user, rule):
    if not can_edit_rule(user, rule):
        if rule.get("status") == "approved":
            raise ApiError(403, "%s is approved; only an administrator can change it." % rule["name"])
        raise ApiError(403, "Only %s or an administrator can change that rule."
                            % rule.get("created_by", "its author"))


def _all_components(state):
    return [c for objects in state["catalogLibrary"].values()
            for names in objects.values() for c in names]


def component_module(state, component):
    """The catalog module a component belongs to."""
    for module, objects in state["catalogLibrary"].items():
        for names in objects.values():
            if component in names:
                return module
    raise ApiError(400, "%s is not in the HDL catalog" % component)


def rule_fits(state, rule, component):
    """Whether a rule can be added to a component at all."""
    if rule.get("scope") != "common":
        return rule.get("component") == component
    module = component_module(state, component)
    schema = sql_schema.build(state, component, module)
    if rule.get("kind"):
        return generic_rules.build(schema, rule["kind"]) is not None
    try:
        sql_conditions.build(schema, rule.get("join"), rule.get("conditions") or [])
        return True
    except sql_conditions.ConditionError:
        return False


def applicable_rules(state, workspace, component=None):
    """Rules attached to a workspace, as (rule, component, is_active) triples.

    The component comes from the assignment, not the rule: a common rule can be
    attached to several components in the same workspace.
    """
    present = workspace_components(workspace)
    by_id = {r["id"]: r for r in state["rules"]}
    out = []
    for assignment in state["ruleAssignments"]:
        if assignment["workspaceId"] != workspace["id"]:
            continue
        if component and assignment["component"] != component:
            continue
        if assignment["component"] not in present:
            continue
        rule = by_id.get(assignment["ruleId"])
        if rule:
            out.append((rule, assignment["component"], assignment["isActive"]))
    return out


def plural(count, one):
    return "%d %s" % (count, one if count == 1 else one + "s")


def find(rows, row_id, label):
    for row in rows:
        if row["id"] == row_id:
            return row
    raise ApiError(404, "%s %s not found" % (label, row_id))


# --------------------------------------------------------------------------
# GET /api/state - everything the signed-in account is allowed to see
# --------------------------------------------------------------------------
def _customer_state(ctx):
    """Everything a customer account is sent: who they are, their pods (the
    public fields only) and those pods' uploads. The other collections are
    empty rather than missing, so the console's shape doesn't change."""
    state, user = _with_uploads(ctx), ctx["user"]
    mine = customer_pods(user)
    pods = [{k: p[k] for k in ("id", "name", "env", "customer", "url", "status", "reachable") if k in p}
            for p in state["pods"] if p["id"] in mine]
    return {
        "session": {"username": user["username"], "role": user["role"], "isAdmin": False,
                    "isCustomer": True, "loadPods": [], "customerPods": sorted(mine)},
        "accounts": [{"username": u["username"], "role": u["role"]} for u in state["users"]],
        "pods": pods, "workspaces": [], "rules": [], "ruleAssignments": [], "runs": [],
        "users": [], "aiModels": [], "hdlLibrary": [], "catalogStatus": {}, "componentParents": {},
        "catalogLibrary": {}, "aiCapability": None, "attributes": state["attributes"],
        "uploads": [uploads.snapshot(u, detail=False) for u in _visible_uploads(state, user)],
    }


def migrate(state):
    """Bring an older state file up to date before anyone is looked up in it.
    Today: customer accounts didn't exist, so add the demo one, once."""
    if any(u["role"] == "Customer" for u in state["users"]) or state.get("customerDemoSeeded"):
        return state

    def apply(s):
        if not any(u["role"] == "Customer" for u in s["users"]):
            acme = [p["id"] for p in s["pods"] if p.get("customer") == "ACME Corporation"]
            s["users"].append({"id": store.next_id(s["users"]), "username": "acme.customer", "role": "Customer",
                               "allWorkspaces": False, "workspaces": [], "loadPods": [],
                               "customerPods": acme, "created_by": "system"})
        s["customerDemoSeeded"] = True
        return s

    return store.mutate(apply)


def get_state(ctx):
    if is_customer(ctx["user"]):
        return _customer_state(ctx)
    state, user = ctx["state"], ctx["user"]
    admin = is_admin(user)
    workspaces = visible_workspaces(state, user)
    by_rule_id = {r["id"]: r for r in state["rules"]}
    ws_ids = set(w["id"] for w in workspaces)
    pod_ids = set(w["podId"] for w in workspaces)

    if admin:
        pods = state["pods"]
        runs = state["runs"]
    else:
        # Pods behind a workspace they can open, plus pods an admin assigned
        # them for loading lookups and mandatory fields.
        reachable = pod_ids | set(user.get("loadPods", []))
        pods = [{k: v for k, v in p.items() if k not in ("miscSetup", "transformationFile")}
                for p in state["pods"] if p["id"] in reachable]
        runs = [r for r in state["runs"] if r["executed_by"] == user["username"]]

    return {
        "session": {
            "username": user["username"],
            "role": user["role"],
            "isAdmin": admin,
            "loadPods": [p["id"] for p in state["pods"]] if admin else user.get("loadPods", []),
        },
        "accounts": [
            {"username": u["username"], "role": u["role"]} for u in state["users"]
        ],
        "pods": pods,
        "workspaces": workspaces,
        # The rule library: everything for an admin, and for an analyst the
        # rules that could apply to a workspace they can open.
        # The library is shared: everyone sees it, and writes to it are guarded
        # per rule rather than by hiding rows.
        "rules": state["rules"],
        "ruleAssignments": [
            dict(a, sql=rule_sql(state, by_rule_id[a["ruleId"]], a["component"]))
            for a in state["ruleAssignments"]
            if (admin or a["workspaceId"] in ws_ids) and a["ruleId"] in by_rule_id
        ],
        "runs": sorted(runs, key=lambda r: r.get("at", ""), reverse=True),
        "users": state["users"] if admin else [],
        "aiModels": state["aiModels"] if admin else [],
        # Read-only for everyone: the workspace journey's HDL template step
        # compares against a golden template regardless of role. Only an
        # administrator can add or remove one (see save_hdl_library).
        "hdlLibrary": state.get("hdlLibrary", []),
        # Active/inactive per catalog entry (see _set_active) — admin-only,
        # same as the catalog editor itself.
        "catalogStatus": state.get("catalogStatus", {}) if admin else {},
        # Component nesting (Work Terms under Work Relationship, say) — see
        # _set_component_parent. Admin-only, same as the rest of the catalog.
        "componentParents": state.get("componentParents", {}) if admin else {},
        "catalogLibrary": state["catalogLibrary"],
        "aiCapability": ai.capability() if admin else None,
        "attributes": state["attributes"],
        # The upload audit, newest first — summaries only; the step-by-step
        # detail and the calls to the instance come from GET /api/uploads/{id}.
        "uploads": [uploads.snapshot(u, detail=False) for u in _visible_uploads(_with_uploads(ctx), user)],
    }


# --------------------------------------------------------------------------
# workspaces - admin only
# --------------------------------------------------------------------------
def _clean_structure(library, raw):
    """Keep only real catalog entries, in the library's own order."""
    structure = {}
    for module, objects in (raw or {}).items():
        if module not in library:
            continue
        for bo, components in (objects or {}).items():
            if bo not in library[module]:
                continue
            picked = [c for c in library[module][bo] if c in (components or [])]
            if picked:
                structure.setdefault(module, {})[bo] = picked
    return structure


def create_workspace(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    name = (body.get("name") or "").strip()
    if not name:
        raise ApiError(400, "Workspace name is required")

    def apply(state):
        find(state["pods"], body.get("podId"), "Pod")
        structure = _clean_structure(state["catalogLibrary"], body.get("structure"))
        if not structure:
            raise ApiError(400, "Select at least one HDL component")

        source = None
        if body.get("cloneFrom"):
            source = find(state["workspaces"], body["cloneFrom"], "Workspace")

        members = [m for m in (body.get("members") or []) if m != ctx["user"]["username"]]
        workspace = {
            "id": store.next_id(state["workspaces"]),
            "name": name,
            "podId": body["podId"],
            "created_by": ctx["user"]["username"],
            "created_on": store.now_iso()[:10],
            "members": [ctx["user"]["username"]] + members,
            "structure": structure,
        }
        state["workspaces"].append(workspace)

        for member in members:
            for user in state["users"]:
                if user["username"] == member and not user.get("allWorkspaces"):
                    if workspace["id"] not in user["workspaces"]:
                        user["workspaces"].append(workspace["id"])

        copied = {"rules": 0, "components": 0}
        if source:
            # Carry across everything the new structure still has room for.
            present = workspace_components(workspace)

            for assignment in list(state["ruleAssignments"]):
                if assignment["workspaceId"] != source["id"]:
                    continue
                if assignment["component"] not in present:
                    continue
                state["ruleAssignments"].append({
                    "workspaceId": workspace["id"],
                    "ruleId": assignment["ruleId"],
                    "component": assignment["component"],
                    "isActive": assignment["isActive"],
                    "added_by": ctx["user"]["username"],
                })
                copied["rules"] += 1

            # Rebuilt level by level so the clone shares no dict with its source.
            overrides = {
                component: {attr: dict(flags) for attr, flags in attrs.items()}
                for component, attrs in (source.get("attributeOverrides") or {}).items()
                if component in present
            }
            workspace["attributeOverrides"] = overrides
            copied["components"] = len(overrides)

        # A shallow copy, so `copied` is reported without being stored.
        result = dict(workspace)
        result["copied"] = copied
        return result

    return 201, store.mutate(apply)


def update_workspace(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    ws_id = int(ctx["params"]["id"])

    def apply(state):
        workspace = find(state["workspaces"], ws_id, "Workspace")
        if "name" in body and body["name"].strip():
            workspace["name"] = body["name"].strip()
        if "podId" in body:
            find(state["pods"], body["podId"], "Pod")
            workspace["podId"] = body["podId"]
        dropped = 0
        if "structure" in body:
            structure = _clean_structure(state["catalogLibrary"], body["structure"])
            if not structure:
                raise ApiError(400, "A workspace needs at least one HDL component")
            workspace["structure"] = structure

            # Anything hanging off a component that is no longer here goes with
            # it, rather than lingering as an attachment to nothing.
            present = workspace_components(workspace)
            before = len(state["ruleAssignments"])
            state["ruleAssignments"] = [
                a for a in state["ruleAssignments"]
                if a["workspaceId"] != ws_id or a["component"] in present
            ]
            dropped = before - len(state["ruleAssignments"])
            workspace["attributeOverrides"] = {
                component: flags
                for component, flags in (workspace.get("attributeOverrides") or {}).items()
                if component in present
            }
        if "members" in body:
            members = [m for m in body["members"] if m != workspace["created_by"]]
            workspace["members"] = [workspace["created_by"]] + members
            for user in state["users"]:
                if user.get("allWorkspaces"):
                    continue
                joined = user["username"] in workspace["members"]
                has = ws_id in user["workspaces"]
                if joined and not has:
                    user["workspaces"].append(ws_id)
                elif not joined and has:
                    user["workspaces"].remove(ws_id)

        # A shallow copy, so `dropped` is reported without being stored.
        result = dict(workspace)
        result["dropped"] = dropped
        return result

    return 200, store.mutate(apply)


def set_attribute(ctx):
    """Flip required / key / included for one attribute inside one workspace.

    The catalog holds the component's default shape; a workspace layers its own
    load decisions on top. Administrators only - this is load configuration.
    """
    require_admin(ctx["user"])
    body = ctx["body"]
    ws_id = int(ctx["params"]["id"])
    component = body.get("component")
    attribute = body.get("attribute")
    field = body.get("field")
    if field not in ("required", "key", "included"):
        raise ApiError(400, "field must be required, key or included")

    def apply(state):
        workspace = find(state["workspaces"], ws_id, "Workspace")
        known = {a["name"] for a in (state["attributes"].get(component) or state["attributes"]["_default"])}
        if attribute not in known:
            raise ApiError(400, "%s is not an attribute of %s" % (attribute, component))
        overrides = workspace.setdefault("attributeOverrides", {})
        per_component = overrides.setdefault(component, {})
        per_attribute = per_component.setdefault(attribute, {})
        per_attribute[field] = bool(body.get("value"))
        return {"component": component, "attribute": attribute, field: per_attribute[field]}

    return 200, store.mutate(apply)


def delete_workspace(ctx):
    require_admin(ctx["user"])
    ws_id = int(ctx["params"]["id"])

    def apply(state):
        find(state["workspaces"], ws_id, "Workspace")
        state["workspaces"] = [w for w in state["workspaces"] if w["id"] != ws_id]
        # Library rules outlive the workspace; only the attachments go.
        state["ruleAssignments"] = [
            a for a in state["ruleAssignments"] if a["workspaceId"] != ws_id
        ]
        state["runs"] = [r for r in state["runs"] if r["workspaceId"] != ws_id]
        for user in state["users"]:
            if ws_id in user.get("workspaces", []):
                user["workspaces"].remove(ws_id)
        return {"deleted": ws_id}

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# pods - admin only
# --------------------------------------------------------------------------
def create_pod(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    name = (body.get("name") or "").strip().upper()
    customer = (body.get("customer") or "").strip()
    if not name or not customer:
        raise ApiError(400, "Pod code and customer are both required")

    def apply(state):
        if any(p["name"] == name for p in state["pods"]):
            raise ApiError(409, "Pod '%s' already exists" % name)
        pod = {
            "id": store.next_id(state["pods"]),
            "name": name,
            "customer": customer,
            "env": body.get("env") or "UAT",
            "url": (body.get("url") or "").strip(),
            "oracleUser": (body.get("oracleUser") or "").strip(),
            "secret_set": bool(body.get("password")),
            "status": "Not tested",
            "reachable": True,
            "created_by": ctx["user"]["username"],
        }
        state["pods"].append(pod)
        return pod

    return 201, store.mutate(apply)


def delete_pod(ctx):
    require_admin(ctx["user"])
    pod_id = int(ctx["params"]["id"])

    def apply(state):
        find(state["pods"], pod_id, "Pod")
        attached = [w["name"] for w in state["workspaces"] if w["podId"] == pod_id]
        if attached:
            raise ApiError(409, "Pod still carries: %s" % ", ".join(attached))
        state["pods"] = [p for p in state["pods"] if p["id"] != pod_id]
        for user in state["users"]:
            if pod_id in user.get("loadPods", []):
                user["loadPods"].remove(pod_id)
        return {"deleted": pod_id}

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# users - admin only. Access is granted per workspace, nothing else.
# --------------------------------------------------------------------------
def create_user(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    username = (body.get("username") or "").strip()
    if not re.match(r"^[A-Za-z0-9._-]{2,32}$", username):
        raise ApiError(400, "Username must be 2-32 chars: letters, digits, . _ -")
    role = body.get("role") or "Analyst"

    def apply(state):
        if any(u["username"].lower() == username.lower() for u in state["users"]):
            raise ApiError(409, "User '%s' already exists" % username)
        if role not in ROLES:
            raise ApiError(400, "Role must be one of %s" % ", ".join(ROLES))
        admin = role == "Administrator"
        customer = role == "Customer"
        valid = set(w["id"] for w in state["workspaces"])
        granted = [] if admin or customer else [w for w in (body.get("workspaces") or []) if w in valid]
        valid_pods = set(p["id"] for p in state["pods"])
        user = {
            "id": store.next_id(state["users"]),
            "username": username,
            "role": role,
            "allWorkspaces": admin,
            "workspaces": granted,
            "loadPods": [] if admin or customer else [p for p in (body.get("loadPods") or []) if p in valid_pods],
            "created_by": ctx["user"]["username"],
        }
        if customer:
            user["customerPods"] = [p for p in (body.get("customerPods") or []) if p in valid_pods]
            if not user["customerPods"]:
                raise ApiError(400, "Pick at least one pod this customer can see uploads for")
        state["users"].append(user)
        for workspace in state["workspaces"]:
            if workspace["id"] in granted and username not in workspace["members"]:
                workspace["members"].append(username)
        return user

    return 201, store.mutate(apply)


def update_user(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    user_id = int(ctx["params"]["id"])

    def apply(state):
        user = find(state["users"], user_id, "User")
        if "role" in body:
            if body["role"] not in ROLES:
                raise ApiError(400, "Role must be one of %s" % ", ".join(ROLES))
            user["role"] = body["role"]
            user["allWorkspaces"] = body["role"] == "Administrator"
        if is_customer(user):
            # A customer opens no workspaces and loads nothing; it sees uploads.
            user["workspaces"], user["loadPods"] = [], []
            if "customerPods" in body:
                valid_pods = set(p["id"] for p in state["pods"])
                user["customerPods"] = [p for p in body["customerPods"] if p in valid_pods]
        else:
            user.pop("customerPods", None)
        if "workspaces" in body and not user["allWorkspaces"] and not is_customer(user):
            valid = set(w["id"] for w in state["workspaces"])
            user["workspaces"] = [w for w in body["workspaces"] if w in valid]
        if "loadPods" in body and not user["allWorkspaces"] and not is_customer(user):
            valid_pods = set(p["id"] for p in state["pods"])
            user["loadPods"] = [p for p in body["loadPods"] if p in valid_pods]
        for workspace in state["workspaces"]:
            joined = user["allWorkspaces"] or workspace["id"] in user["workspaces"]
            listed = user["username"] in workspace["members"]
            if joined and not listed:
                workspace["members"].append(user["username"])
            elif not joined and listed and workspace["created_by"] != user["username"]:
                workspace["members"].remove(user["username"])
        return user

    return 200, store.mutate(apply)


def delete_user(ctx):
    require_admin(ctx["user"])
    user_id = int(ctx["params"]["id"])

    def apply(state):
        user = find(state["users"], user_id, "User")
        if user["username"] == ctx["user"]["username"]:
            raise ApiError(409, "You cannot remove the account you are signed in as")
        state["users"] = [u for u in state["users"] if u["id"] != user_id]
        for workspace in state["workspaces"]:
            if user["username"] in workspace["members"]:
                workspace["members"].remove(user["username"])
        return {"deleted": user_id}

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# rules
# --------------------------------------------------------------------------
def create_rule(ctx):
    """Add a rule to the library.

    A rule either targets one component - module, business object, component -
    or is common, written over attribute classes so it fits many components.

    Anyone may write one. It starts as a draft and has to be tested, then
    approved, before a workspace can use it.
    """
    body = ctx["body"]
    name = (body.get("name") or "").strip()
    if not name:
        raise ApiError(400, "Rule name is required")
    scope = "common" if body.get("scope") == "common" else "component"

    def apply(state):
        rule = {
            "id": store.next_id(state["rules"]),
            "name": name,
            "scope": scope,
            "status": "draft",
            "created_by": ctx["user"]["username"],
            "reviewed_by": "",
            "review_note": "",
            "description": (body.get("description") or "").strip(),
            "generated_by": body.get("generated_by") or "manual",
            "conditions": body.get("conditions") or [],
            "join": body.get("join") or "and",
        }

        if scope == "common":
            if not rule["conditions"]:
                raise ApiError(400, "A common rule needs at least one condition.")
            # It has to produce valid SQL somewhere, or it is not a rule.
            if not any(rule_fits(state, rule, c) for c in _all_components(state)):
                raise ApiError(400, "These conditions do not fit any component.")
        else:
            module, bo, component = _catalog_target(
                state, body.get("module"), body.get("bo"), body.get("component")
            )
            built = sql_schema.build(state, component, module)
            verdict = sql_schema.verify(body.get("sql", ""), built)
            if not verdict["ok"]:
                raise ApiError(400, "SQL rejected: %s" % " ".join(verdict["errors"]))
            rule.update({"module": module, "bo": bo, "component": component,
                         "sql": body.get("sql") or ""})

        state["rules"].append(rule)
        return rule

    return 201, store.mutate(apply)


def update_rule(ctx):
    """Edit a library rule, including its logic. Turning one on or off is a
    workspace concern.

    Name and description change freely. The logic - SQL for a component rule,
    conditions for a common one - only resets approval back to draft when it
    actually changes, so a wording tweak does not send an approved rule back
    through review.
    """
    body = ctx["body"]
    rule_id = int(ctx["params"]["id"])

    def apply(state):
        rule = find(state["rules"], rule_id, "Rule")
        require_rule_access(ctx["user"], rule)
        if "name" in body and body["name"].strip():
            rule["name"] = body["name"].strip()
        if "description" in body:
            rule["description"] = body["description"].strip()

        if rule["scope"] == "common":
            if "conditions" in body:
                conditions = body.get("conditions") or []
                join = body.get("join") or rule.get("join") or "and"
                if conditions != rule.get("conditions") or join != rule.get("join"):
                    if not conditions:
                        raise ApiError(400, "A common rule needs at least one condition.")
                    candidate = dict(rule, conditions=conditions, join=join)
                    if not any(rule_fits(state, candidate, c) for c in _all_components(state)):
                        raise ApiError(400, "These conditions do not fit any component.")
                    rule["conditions"] = conditions
                    rule["join"] = join
                    if "generated_by" in body:
                        rule["generated_by"] = body["generated_by"]
                    # The tested version is gone, so the testing starts again.
                    rule["status"] = "draft"
                    rule["reviewed_by"] = ""
        elif "sql" in body and body["sql"] != rule.get("sql"):
            built = sql_schema.build(state, rule["component"], rule["module"])
            verdict = sql_schema.verify(body["sql"], built)
            if not verdict["ok"]:
                raise ApiError(400, "SQL rejected: %s" % " ".join(verdict["errors"]))
            rule["sql"] = body["sql"]
            rule["conditions"] = body.get("conditions") or []
            rule["join"] = body.get("join") or rule.get("join") or "and"
            if "generated_by" in body:
                rule["generated_by"] = body["generated_by"]
            # The tested version is gone, so the testing starts again.
            rule["status"] = "draft"
            rule["reviewed_by"] = ""
        return rule

    return 200, store.mutate(apply)


def delete_rule(ctx):
    rule_id = int(ctx["params"]["id"])

    def apply(state):
        rule = find(state["rules"], rule_id, "Rule")
        require_rule_access(ctx["user"], rule)
        if rule.get("scope") == "common":
            raise ApiError(409, "%s is built in and cannot be deleted." % rule["name"])
        state["rules"] = [r for r in state["rules"] if r["id"] != rule_id]
        state["ruleAssignments"] = [a for a in state["ruleAssignments"] if a["ruleId"] != rule_id]
        return {"deleted": rule_id}

    return 200, store.mutate(apply)


def test_rule(ctx):
    """Dry-run a rule. A clean run moves a draft on to configured."""
    rule_id = int(ctx["params"]["id"])
    wanted = (ctx["body"] or {}).get("component")

    def apply(state):
        rule = find(state["rules"], rule_id, "Rule")
        component = wanted or rule.get("component")
        if not component:
            component = next((c for c in _all_components(state) if rule_fits(state, rule, c)), None)
        if not component:
            raise ApiError(400, "There is no component this rule can be tested against.")
        if not rule_fits(state, rule, component):
            raise ApiError(400, "%s cannot run against %s." % (rule["name"], component))

        module = component_module(state, component)
        sql = rule_sql(state, rule, component, module)
        verdict = sql_schema.verify(sql, sql_schema.build(state, component, module))
        if not verdict["ok"]:
            return {"ok": False, "component": component, "sql": sql,
                    "verification": verdict, "status": rule["status"],
                    "message": "The SQL does not hold up: %s" % " ".join(verdict["errors"])}

        records = 25 + len(component) * 3
        findings = _mock_findings(rule, component, records)
        if rule["status"] == "draft":
            rule["status"] = "configured"
        return {
            "ok": True, "component": component, "sql": sql, "verification": verdict,
            "status": rule["status"], "records": records, "findings": findings,
            "message": "Ran against %d %s records — %s."
                       % (records, component,
                          "no findings" if not findings else "%d flagged" % findings),
        }

    return 200, store.mutate(apply)


def approve_rule(ctx):
    """Approve a configured rule so workspaces can use it."""
    require_admin(ctx["user"])
    rule_id = int(ctx["params"]["id"])

    def apply(state):
        rule = find(state["rules"], rule_id, "Rule")
        if rule["status"] == "draft":
            raise ApiError(409, "%s has not been tested yet." % rule["name"])
        if rule["status"] == "approved":
            raise ApiError(409, "%s is already approved." % rule["name"])
        rule["status"] = "approved"
        rule["reviewed_by"] = ctx["user"]["username"]
        rule["review_note"] = (ctx["body"] or {}).get("note", "").strip()
        return rule

    return 200, store.mutate(apply)


def reject_rule(ctx):
    """Send a configured rule back to its author with a reason."""
    require_admin(ctx["user"])
    rule_id = int(ctx["params"]["id"])
    note = ((ctx["body"] or {}).get("note") or "").strip()
    if not note:
        raise ApiError(400, "Say what needs changing.")

    def apply(state):
        rule = find(state["rules"], rule_id, "Rule")
        if rule["status"] != "configured":
            raise ApiError(409, "Only a rule awaiting approval can be sent back.")
        rule["status"] = "draft"
        rule["reviewed_by"] = ctx["user"]["username"]
        rule["review_note"] = note
        return rule

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# attaching library rules to a workspace
# --------------------------------------------------------------------------
def attach_rules(ctx):
    """Add existing library rules to a workspace."""
    require_admin(ctx["user"])
    ws_id = int(ctx["params"]["id"])
    body = ctx["body"]
    rule_ids = body.get("ruleIds") or []
    component = body.get("component")

    def apply(state):
        workspace = find(state["workspaces"], ws_id, "Workspace")
        if component not in workspace_components(workspace):
            raise ApiError(400, "%s is not part of this workspace." % component)
        already = {
            a["ruleId"] for a in state["ruleAssignments"]
            if a["workspaceId"] == ws_id and a["component"] == component
        }
        added = []
        for rule_id in rule_ids:
            rule = find(state["rules"], rule_id, "Rule")
            if rule.get("status") != "approved":
                raise ApiError(409, "%s is %s, not approved." % (rule["name"], rule.get("status")))
            if not rule_fits(state, rule, component):
                if rule.get("scope") == "common":
                    raise ApiError(400, "%s needs %s, and %s has none."
                                        % (rule["name"], generic_rules.requirement(rule["kind"]), component))
                raise ApiError(400, "%s is written for %s, not %s."
                                    % (rule["name"], rule["component"], component))
            if rule["id"] in already:
                continue
            state["ruleAssignments"].append({
                "workspaceId": ws_id, "ruleId": rule["id"], "component": component,
                "isActive": True, "added_by": ctx["user"]["username"],
            })
            added.append(rule["id"])
        return {"added": added}

    return 200, store.mutate(apply)


def available_rules(ctx):
    """Library rules that could still be added to one component here.

    Fit is decided server-side so the browser never has to reason about which
    common rule a component can support.
    """
    ws_id = int(ctx["params"]["id"])
    component = (ctx.get("query") or {}).get("component")
    state = ctx["state"]
    workspace = require_workspace(state, ctx["user"], ws_id)
    if component not in workspace_components(workspace):
        raise ApiError(400, "%s is not part of this workspace." % component)

    taken = {
        a["ruleId"] for a in state["ruleAssignments"]
        if a["workspaceId"] == ws_id and a["component"] == component
    }
    out = []
    for rule in state["rules"]:
        # A workspace only ever sees approved rules.
        if rule.get("status") != "approved":
            continue
        if rule["id"] in taken or not rule_fits(state, rule, component):
            continue
        out.append({
            "id": rule["id"],
            "name": rule["name"],
            "description": rule.get("description", ""),
            "scope": rule.get("scope", "component"),
            "sql": rule_sql(state, rule, component),
        })
    return 200, {"component": component, "rules": out}


def detach_rule(ctx):
    require_admin(ctx["user"])
    ws_id = int(ctx["params"]["id"])
    rule_id = int(ctx["params"]["ruleId"])
    # A common rule can be attached to several components here, so the
    # component is part of the address.
    component = (ctx.get("query") or {}).get("component")

    def apply(state):
        before = len(state["ruleAssignments"])
        state["ruleAssignments"] = [
            a for a in state["ruleAssignments"]
            if not (a["workspaceId"] == ws_id and a["ruleId"] == rule_id
                    and (component is None or a["component"] == component))
        ]
        if len(state["ruleAssignments"]) == before:
            raise ApiError(404, "That rule is not attached to this component.")
        return {"detached": rule_id}

    return 200, store.mutate(apply)


def toggle_rule(ctx):
    """Enable or disable an attached rule. Any workspace member may do this."""
    ws_id = int(ctx["params"]["id"])
    rule_id = int(ctx["params"]["ruleId"])

    def apply(state):
        require_workspace(state, ctx["user"], ws_id)
        find(state["rules"], rule_id, "Rule")
        component = ctx["body"].get("component")
        for assignment in state["ruleAssignments"]:
            if (assignment["workspaceId"] == ws_id and assignment["ruleId"] == rule_id
                    and (component is None or assignment["component"] == component)):
                assignment["isActive"] = bool(ctx["body"].get("isActive"))
                return assignment
        raise ApiError(404, "That rule is not attached to this component.")

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# runs - a deterministic mock of the validation engine
# --------------------------------------------------------------------------
def _mock_findings(rule, component, records):
    """Stand in for executing the SQL.

    There is no PostgreSQL here, so a run needs some other way to decide what a
    rule found. A stable hash of the rule and component gives the same answer
    every time, which keeps the demo consistent without pretending to execute.
    """
    seed = zlib.crc32(("%s|%s" % (rule["name"], component)).encode())
    if seed % 4:
        return 0
    return 1 + (seed // 4) % max(1, records // 8)


def create_run(ctx):
    body = ctx["body"]

    def apply(state):
        workspace = require_workspace(state, ctx["user"], body.get("workspaceId"))
        pod = find(state["pods"], workspace["podId"], "Pod")
        if not pod.get("oracleUser"):
            raise ApiError(409, "%s has no service account yet. An administrator has to "
                                "add one before this pod can be validated." % pod["name"])
        component = body.get("component")
        records = 25 + (len(component) * 3 if component else 0)

        # An edit can send an already-attached rule back to draft; it stays
        # listed in the workspace, but does not run until re-approved.
        active = [r for r, _, is_on in applicable_rules(state, workspace, component)
                  if is_on and r.get("status") == "approved"]

        results = []
        for rule in active:
            findings = _mock_findings(rule, component, records)
            results.append({
                "rule": rule["name"],
                "status": "Passed" if not findings else "Failed",
                "findings": findings,
                "message": (
                    "%d records checked, nothing flagged." % records
                    if not findings else
                    "%d of %d records flagged." % (findings, records)
                ),
            })

        run = {
            "id": store.next_id(state["runs"]),
            "workspaceId": workspace["id"],
            "component": component,
            "status": "Failed" if any(r["status"] == "Failed" for r in results) else "Passed",
            "records": records,
            "executed_by": ctx["user"]["username"],
            "at": store.now_iso(),
            "results": results,
        }
        state["runs"].insert(0, run)
        return run

    return 201, store.mutate(apply)


# --------------------------------------------------------------------------
# cloud uploads - pushing a business object's .dat into its pod (uploads.py)
# --------------------------------------------------------------------------
def _with_uploads(ctx):
    """The state, with an uploads list (seeded once for older state files)."""
    state = ctx["state"]
    if "uploads" not in state:
        state = store.mutate(lambda s: (uploads.ensure(s), s)[1])
        ctx["state"] = state
    return state


def _visible_uploads(state, user):
    """Everything for an administrator; an analyst sees uploads for the
    workspaces they can open, the same scoping as the rest of the state."""
    if is_customer(user):
        mine = customer_pods(user)
        rows = [u for u in state["uploads"] if u.get("podId") in mine]
        return sorted(rows, key=lambda u: u["startedAt"], reverse=True)
    ws_ids = set(w["id"] for w in visible_workspaces(state, user))
    rows = [u for u in state["uploads"] if is_admin(user) or u["workspaceId"] in ws_ids]
    return sorted(rows, key=lambda u: u["startedAt"], reverse=True)


def list_uploads(ctx):
    state = _with_uploads(ctx)
    return [uploads.snapshot(u, detail=False) for u in _visible_uploads(state, ctx["user"])]


def get_upload(ctx):
    """One upload, as of now: each step and every call made to the instance.
    The console polls this while an upload is running."""
    state = _with_uploads(ctx)
    upload_id = int(ctx["params"]["id"])
    for upload in _visible_uploads(state, ctx["user"]):
        if upload["id"] == upload_id:
            return uploads.snapshot(upload)
    raise ApiError(404, "Upload %s not found" % upload_id)


def list_logs(ctx):
    """Every call made to an instance, across the uploads this account can
    see, newest first — the console's Logs page."""
    state = _with_uploads(ctx)
    out = []
    for upload in _visible_uploads(state, ctx["user"]):
        for seq, call in enumerate(uploads.snapshot(upload)["calls"]):
            out.append(dict(call, seq=seq, uploadId=upload["id"], fileName=upload["fileName"],
                            podName=upload["podName"], bo=upload["bo"], workspaceName=upload["workspaceName"]))
    out.sort(key=lambda c: (c["at"], c["uploadId"], c["seq"]), reverse=True)
    return out[:1000]


def create_upload(ctx):
    """Push a business object's .dat to the workspace's pod.

    Body: workspaceId, module, bo, name, fileName, components (the ones the
    .dat bundles) and validated (which of them passed Validate — validation
    state lives in the console in this mockup, so it says).
    """
    body = ctx["body"] or {}

    def apply(state):
        uploads.ensure(state)
        workspace = require_workspace(state, ctx["user"], body.get("workspaceId"))
        module, bo = body.get("module"), body.get("bo")
        structure = workspace.get("structure", {})
        if module not in structure or bo not in structure[module]:
            raise ApiError(400, "%s > %s is not in %s" % (module, bo, workspace["name"]))
        components = body.get("components") or []
        unknown = [c for c in components if c not in structure[module][bo]]
        if not components or unknown:
            raise ApiError(400, "Pick components of %s to push%s" % (
                bo, " (not in %s: %s)" % (bo, ", ".join(unknown)) if unknown else ""))
        pod = next((p for p in state["pods"] if p["id"] == workspace.get("podId")), None)
        upload = uploads.start(state, ctx["user"], workspace, pod, body, set(body.get("validated") or []))
        return uploads.snapshot(upload)

    return 201, store.mutate(apply)


# --------------------------------------------------------------------------
# pod credentials - the URL and the service account live on the same record
# --------------------------------------------------------------------------
def update_pod(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    pod_id = int(ctx["params"]["id"])

    def apply(state):
        pod = find(state["pods"], pod_id, "Pod")
        if "name" in body and body["name"].strip():
            pod["name"] = body["name"].strip().upper()
        if "customer" in body and body["customer"].strip():
            pod["customer"] = body["customer"].strip()
        if "env" in body and body["env"]:
            pod["env"] = body["env"]
        if "url" in body:
            pod["url"] = body["url"].strip()
            pod["status"] = "Not tested"
        if "oracleUser" in body:
            pod["oracleUser"] = body["oracleUser"].strip()
            pod["status"] = "Not tested"
        if body.get("password"):
            # The password itself is deliberately never written to disk.
            pod["secret_set"] = True
            pod["status"] = "Not tested"
        return pod

    return 200, store.mutate(apply)


def test_pod(ctx):
    """Mock handshake against the pod's stored URL and service account."""
    require_admin(ctx["user"])
    pod_id = int(ctx["params"]["id"])

    def apply(state):
        pod = find(state["pods"], pod_id, "Pod")
        if not pod.get("oracleUser"):
            pod["status"] = "Failed"
            message = "No service account stored for %s." % pod["name"]
        elif not pod.get("secret_set"):
            pod["status"] = "Failed"
            message = "No password stored for %s." % pod["oracleUser"]
        elif not pod.get("reachable", True):
            pod["status"] = "Failed"
            message = "%s is not responding." % pod["url"]
        else:
            pod["status"] = "Connected"
            message = "Signed in to %s as %s." % (pod["name"], pod["oracleUser"])
        pod["checked_at"] = store.now_iso()
        return {"pod": pod, "message": message}

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# miscellaneous setup - action codes and the rule-based status mapping.
# The same rules live in web/js/miscSetupData.js; keep the messages alike.
# --------------------------------------------------------------------------
_MISC_GROUPS = ("hire", "rehire", "termination", "globalTransfer")
_MISC_MAX_RULES = 20


def _misc_codes(value, path):
    if value is None:
        return []
    if not isinstance(value, list) or any(not isinstance(c, str) for c in value):
        raise ApiError(400, "%s must be a list of codes" % path)
    codes = []
    for raw in value:
        code = raw.strip().upper()
        if code and code not in codes:
            codes.append(code)
    return codes


def _misc_text(value, path):
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ApiError(400, "%s must be text" % path)
    return value.strip()


def clean_misc_setup(raw):
    if not isinstance(raw, dict):
        raise ApiError(400, "The setup must be a JSON object")
    if raw.get("version") != 1:
        raise ApiError(400, "version must be 1")
    if not isinstance(raw.get("actionCodes"), dict):
        raise ApiError(400, "actionCodes is missing")
    if not isinstance(raw.get("statusMapping"), dict):
        raise ApiError(400, "statusMapping is missing")

    action_codes = {key: _misc_codes(raw["actionCodes"].get(key), "actionCodes.%s" % key)
                    for key in _MISC_GROUPS}

    mapping = raw["statusMapping"]
    if not isinstance(mapping.get("rules"), list):
        raise ApiError(400, "statusMapping.rules must be a list")
    if len(mapping["rules"]) > _MISC_MAX_RULES:
        raise ApiError(400, "Use at most %d rules" % _MISC_MAX_RULES)

    rules = []
    for i, rule in enumerate(mapping["rules"]):
        at = "statusMapping.rules[%d]" % i
        if not isinstance(rule, dict):
            raise ApiError(400, "%s must be an object" % at)
        codes = _misc_codes(rule.get("ifActionCodes"), at + ".ifActionCodes")
        then = _misc_text(rule.get("then"), at + ".then")
        if not codes and not then:
            continue
        if not codes:
            raise ApiError(400, "Rule %d has a result value but no action codes" % (i + 1))
        if not then:
            raise ApiError(400, "Rule %d has action codes but no result value" % (i + 1))
        rules.append({"ifActionCodes": codes, "then": then})

    return {
        "version": 1,
        "actionCodes": action_codes,
        "statusMapping": {"rules": rules, "else": _misc_text(mapping.get("else"), "statusMapping.else")},
    }


def save_misc_setup(ctx):
    require_admin(ctx["user"])
    pod_id = int(ctx["params"]["id"])
    setup = clean_misc_setup(ctx["body"])

    def apply(state):
        pod = find(state["pods"], pod_id, "Pod")
        pod["miscSetup"] = dict(setup, updated_at=store.now_iso(), updated_by=ctx["user"]["username"])
        return pod

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# HDL catalog - the module > business object > component taxonomy everything
# else in the app (workspace structures, rules, attributes, golden templates)
# is built from. A rename here has to follow every one of those references so
# nothing is left pointing at a name that no longer exists; a delete is
# refused instead, the same way deleting a pod that still carries a workspace
# is refused, since there is no single safe way to guess what should happen
# to a workspace that was already validating the thing being removed.
# --------------------------------------------------------------------------
def _dupe(names, candidate):
    return any(n.lower() == candidate.lower() for n in names)


def _reorder(names, name, before):
    """`names` with `name` moved to sit directly before `before` — or to the
    end, if `before` is falsy or isn't actually in the list. Pure reordering:
    every name stays, nothing is added or removed, so this is safe to use for
    modules, business objects, or components alike."""
    remaining = [n for n in names if n != name]
    if before and before in remaining:
        remaining.insert(remaining.index(before), name)
    else:
        remaining.append(name)
    return remaining


def _name_field(body, key="name"):
    name = (body.get(key) or "").strip()
    if not name:
        raise ApiError(400, "A name is required")
    return name


# Active/inactive and mandatory/optional are tracked apart from
# catalogLibrary itself, keyed by "module", "module|bo" or
# "module|bo|component" — catalogLibrary stays a plain nested list of name
# strings, which every other consumer (workspace structures, rule targets,
# schema building) already assumes. Both flags default to True (active,
# mandatory); only an explicit False for a field is ever stored, and setting
# one field never disturbs the other already stored on the same entry.
def _status_key(*parts):
    return "|".join(parts)


def _set_status_field(state, field, value, *parts):
    status = state.setdefault("catalogStatus", {})
    key = _status_key(*parts)
    entry = dict(status.get(key) or {})
    if value:
        entry.pop(field, None)
    else:
        entry[field] = False
    if entry:
        status[key] = entry
    else:
        status.pop(key, None)


def _set_active(state, active, *parts):
    _set_status_field(state, "active", active, *parts)


def _set_mandatory(state, mandatory, *parts):
    _set_status_field(state, "mandatory", mandatory, *parts)


def _migrate_status(state, old_key, new_key):
    """Carry a rename across the status map, including anything nested under it."""
    status = state.get("catalogStatus")
    if not status:
        return
    for key in list(status.keys()):
        if key == old_key:
            status[new_key] = status.pop(key)
        elif key.startswith(old_key + "|"):
            status[new_key + key[len(old_key):]] = status.pop(key)


def _delete_status(state, key):
    status = state.get("catalogStatus")
    if not status:
        return
    for k in [k for k in status if k == key or k.startswith(key + "|")]:
        del status[k]


def create_module(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    name = _name_field(body)

    def apply(state):
        library = state["catalogLibrary"]
        if _dupe(library.keys(), name):
            raise ApiError(409, "%s already exists" % name)
        library[name] = {}
        if body.get("active") is False:
            _set_active(state, False, name)
        return {"module": name}

    return 201, store.mutate(apply)


def rename_module(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    old = _name_field(body)
    new = _name_field(body, "newName")

    def apply(state):
        library = state["catalogLibrary"]
        if old not in library:
            raise ApiError(404, "%s is not in the catalog" % old)
        if new != old and _dupe(library.keys(), new):
            raise ApiError(409, "%s already exists" % new)
        # Rebuilt so the module keeps its place in the list rather than
        # jumping to the end the way a plain pop+insert would.
        state["catalogLibrary"] = {(new if d == old else d): bos for d, bos in library.items()}
        _migrate_status(state, old, new)

        for workspace in state["workspaces"]:
            if old in workspace["structure"]:
                workspace["structure"] = {
                    (new if d == old else d): bos for d, bos in workspace["structure"].items()
                }
        for template in state.get("hdlLibrary", []):
            if template.get("module") == old:
                template["module"] = new
        for rule in state["rules"]:
            if rule.get("module") == old:
                rule["module"] = new
        if "active" in body:
            _set_active(state, bool(body["active"]), new)
        return {"module": new}

    return 200, store.mutate(apply)


def delete_module(ctx):
    require_admin(ctx["user"])
    name = _name_field(ctx["body"])

    def apply(state):
        library = state["catalogLibrary"]
        if name not in library:
            raise ApiError(404, "%s is not in the catalog" % name)
        bos = list(library[name].keys())
        if bos:
            raise ApiError(409, "%s still has %s: %s. Delete them first."
                                % (name, plural(len(bos), "business object"), ", ".join(bos)))
        del library[name]
        _delete_status(state, name)
        return {"deleted": name}

    return 200, store.mutate(apply)


def reorder_modules(ctx):
    """Drag-to-rearrange in the HDL Library: move one module to sit before
    another (or to the end), leaving every other module's position alone."""
    require_admin(ctx["user"])
    body = ctx["body"]
    name = _name_field(body)
    before = (body.get("before") or "").strip() or None

    def apply(state):
        library = state["catalogLibrary"]
        if name not in library:
            raise ApiError(404, "%s is not in the catalog" % name)
        order = _reorder(list(library.keys()), name, before)
        state["catalogLibrary"] = {m: library[m] for m in order}
        return {"order": order}

    return 200, store.mutate(apply)


def create_bo(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    module = _name_field(body, "module")
    name = _name_field(body)

    def apply(state):
        library = state["catalogLibrary"]
        if module not in library:
            raise ApiError(404, "%s is not in the catalog" % module)
        if _dupe(library[module].keys(), name):
            raise ApiError(409, "%s already has a business object called %s" % (module, name))
        library[module][name] = []
        if body.get("active") is False:
            _set_active(state, False, module, name)
        return {"module": module, "bo": name}

    return 201, store.mutate(apply)


def rename_bo(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    module = _name_field(body, "module")
    old = _name_field(body)
    new = _name_field(body, "newName")

    def apply(state):
        library = state["catalogLibrary"]
        if module not in library or old not in library[module]:
            raise ApiError(404, "%s > %s is not in the catalog" % (module, old))
        if new != old and _dupe(library[module].keys(), new):
            raise ApiError(409, "%s already has a business object called %s" % (module, new))
        library[module] = {(new if b == old else b): comps for b, comps in library[module].items()}
        _migrate_status(state, _status_key(module, old), _status_key(module, new))

        for workspace in state["workspaces"]:
            objects = workspace["structure"].get(module)
            if objects and old in objects:
                workspace["structure"][module] = {
                    (new if b == old else b): comps for b, comps in objects.items()
                }
        for template in state.get("hdlLibrary", []):
            if template.get("module") == module and template.get("bo") == old:
                template["bo"] = new
        for rule in state["rules"]:
            if rule.get("module") == module and rule.get("bo") == old:
                rule["bo"] = new
        if "active" in body:
            _set_active(state, bool(body["active"]), module, new)
        return {"module": module, "bo": new}

    return 200, store.mutate(apply)


def delete_bo(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    module = _name_field(body, "module")
    name = _name_field(body)

    def apply(state):
        library = state["catalogLibrary"]
        if module not in library or name not in library[module]:
            raise ApiError(404, "%s > %s is not in the catalog" % (module, name))
        components = library[module][name]
        if components:
            raise ApiError(409, "%s still has %s: %s. Delete them first."
                                % (name, plural(len(components), "component"), ", ".join(components)))
        del library[module][name]
        _delete_status(state, _status_key(module, name))
        return {"deleted": name}

    return 200, store.mutate(apply)


def reorder_bos(ctx):
    """Move one business object to sit before another, within the same
    module — no cross-module moves here, just position within its module."""
    require_admin(ctx["user"])
    body = ctx["body"]
    module = _name_field(body, "module")
    name = _name_field(body)
    before = (body.get("before") or "").strip() or None

    def apply(state):
        library = state["catalogLibrary"]
        if module not in library or name not in library[module]:
            raise ApiError(404, "%s > %s is not in the catalog" % (module, name))
        order = _reorder(list(library[module].keys()), name, before)
        library[module] = {b: library[module][b] for b in order}
        return {"order": order}

    return 200, store.mutate(apply)


def _component_users(state, module, bo, component):
    """Who is still relying on a component: workspaces that load it, library
    rules written against it, and sub-components nested under it. All have to
    be empty before it can go."""
    workspaces = [w["name"] for w in state["workspaces"]
                  if component in (w["structure"].get(module, {}).get(bo, []))]
    rules = [r["name"] for r in state["rules"]
             if r.get("scope") != "common" and r.get("component") == component]
    children = _component_children(state, component)
    return workspaces, rules, children


def _component_children(state, component):
    """Components nested directly under this one (see componentParents)."""
    parents = state.get("componentParents") or {}
    return [c for c, p in parents.items() if p == component]


def _set_component_parent(state, module, bo, component, parent):
    """A component can nest under another component in the SAME business
    object — real HDL components do this (Work Terms under Work
    Relationship, say). It's tracked apart from catalogLibrary's own flat
    name list, so nothing that already reads that list (workspace
    structures, rules, schema building) has to change: a nested component is
    still an ordinary component everywhere except how this page groups it.
    `parent` of None/"" clears it, promoting the component to top-level.
    """
    parents = state.setdefault("componentParents", {})
    if not parent:
        parents.pop(component, None)
        return
    if parent == component:
        raise ApiError(400, "A component cannot be nested under itself")
    library = state["catalogLibrary"]
    if parent not in library.get(module, {}).get(bo, []):
        raise ApiError(400, "%s is not in %s > %s, so %s can't nest under it" % (parent, module, bo, component))
    # Walking up from the proposed parent must never reach `component` -
    # that would nest it under its own descendant.
    cursor, seen = parent, set()
    while cursor:
        if cursor == component:
            raise ApiError(400, "That would nest %s under one of its own sub-components" % component)
        if cursor in seen:
            break
        seen.add(cursor)
        cursor = parents.get(cursor)
    parents[component] = parent


def create_component(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    module = _name_field(body, "module")
    bo = _name_field(body, "bo")
    name = _name_field(body)
    parent = (body.get("parent") or "").strip() or None

    def apply(state):
        library = state["catalogLibrary"]
        if module not in library or bo not in library[module]:
            raise ApiError(404, "%s > %s is not in the catalog" % (module, bo))
        if _dupe(_all_components(state), name):
            raise ApiError(409, "%s already exists elsewhere in the catalog" % name)
        library[module][bo].append(name)
        if body.get("active") is False:
            _set_active(state, False, module, bo, name)
        if body.get("mandatory") is False:
            _set_mandatory(state, False, module, bo, name)
        if parent:
            _set_component_parent(state, module, bo, name, parent)
        return {"module": module, "bo": bo, "component": name}

    return 201, store.mutate(apply)


def rename_component(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    module = _name_field(body, "module")
    bo = _name_field(body, "bo")
    old = _name_field(body)
    new = _name_field(body, "newName")

    def apply(state):
        library = state["catalogLibrary"]
        if module not in library or bo not in library[module] or old not in library[module][bo]:
            raise ApiError(404, "%s > %s > %s is not in the catalog" % (module, bo, old))
        if new != old and _dupe(_all_components(state), new):
            raise ApiError(409, "%s already exists elsewhere in the catalog" % new)

        components = library[module][bo]
        components[components.index(old)] = new
        _migrate_status(state, _status_key(module, bo, old), _status_key(module, bo, new))

        parents = state.setdefault("componentParents", {})
        if old in parents:
            parents[new] = parents.pop(old)
        for child, p in list(parents.items()):
            if p == old:
                parents[child] = new

        for workspace in state["workspaces"]:
            row = workspace["structure"].get(module, {}).get(bo)
            if row and old in row:
                row[row.index(old)] = new
            overrides = workspace.get("attributeOverrides", {})
            if old in overrides:
                overrides[new] = overrides.pop(old)
        if old in state["attributes"]:
            state["attributes"][new] = state["attributes"].pop(old)
        for rule in state["rules"]:
            if rule.get("scope") != "common" and rule.get("component") == old:
                rule["component"] = new
        for assignment in state["ruleAssignments"]:
            if assignment.get("component") == old:
                assignment["component"] = new
        for template in state.get("hdlLibrary", []):
            if template.get("component") == old:
                template["component"] = new
        if "active" in body:
            _set_active(state, bool(body["active"]), module, bo, new)
        if "mandatory" in body:
            _set_mandatory(state, bool(body["mandatory"]), module, bo, new)
        if "parent" in body:
            _set_component_parent(state, module, bo, new, (body.get("parent") or "").strip() or None)
        return {"module": module, "bo": bo, "component": new}

    return 200, store.mutate(apply)


def delete_component(ctx):
    require_admin(ctx["user"])
    body = ctx["body"]
    module = _name_field(body, "module")
    bo = _name_field(body, "bo")
    name = _name_field(body)

    def apply(state):
        library = state["catalogLibrary"]
        if module not in library or bo not in library[module] or name not in library[module][bo]:
            raise ApiError(404, "%s > %s > %s is not in the catalog" % (module, bo, name))
        workspaces, rules, children = _component_users(state, module, bo, name)
        if workspaces or rules or children:
            parts = []
            if workspaces:
                parts.append("%s: %s" % (plural(len(workspaces), "workspace"), ", ".join(workspaces)))
            if rules:
                parts.append("%s: %s" % (plural(len(rules), "rule"), ", ".join(rules)))
            if children:
                parts.append("%s: %s" % (plural(len(children), "sub-component"), ", ".join(children)))
            raise ApiError(409, "%s is still used by %s." % (name, " and ".join(parts)))

        library[module][bo].remove(name)
        state["attributes"].pop(name, None)
        state["hdlLibrary"] = [t for t in state.get("hdlLibrary", []) if t.get("component") != name]
        _delete_status(state, _status_key(module, bo, name))
        state.get("componentParents", {}).pop(name, None)
        return {"deleted": name}

    return 200, store.mutate(apply)


def reorder_components(ctx):
    """Move one component to sit before another, within the same business
    object. This only ever changes list position, never componentParents —
    nesting a component and ordering it among its siblings are independent
    (see _set_component_parent), so dragging a sub-component to a new
    position among its true siblings never disturbs who it's nested under."""
    require_admin(ctx["user"])
    body = ctx["body"]
    module = _name_field(body, "module")
    bo = _name_field(body, "bo")
    name = _name_field(body)
    before = (body.get("before") or "").strip() or None

    def apply(state):
        library = state["catalogLibrary"]
        if module not in library or bo not in library[module] or name not in library[module][bo]:
            raise ApiError(404, "%s > %s > %s is not in the catalog" % (module, bo, name))
        library[module][bo] = _reorder(library[module][bo], name, before)
        return {"order": library[module][bo]}

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# HDL library - golden templates, one per component, parsed client-side from
# an uploaded .dat file (its METADATA line names the component and its
# attributes; see buildComponentDat/buildBoDat in hdl.js for the format this
# mirrors). Uploading again for the same component replaces its template.
# --------------------------------------------------------------------------
def _component_location(state, component):
    """(module, bo) a component belongs to, or (None, None) if it's not in
    the catalog — the golden library only accepts real HDL components."""
    for module, objects in state["catalogLibrary"].items():
        for bo, names in objects.items():
            if component in names:
                return module, bo
    return None, None


def _clean_hdl_entry(state, raw, index):
    if not isinstance(raw, dict):
        raise ApiError(400, "entries[%d] must be an object" % index)
    component = (raw.get("component") or "").strip()
    if not component:
        raise ApiError(400, "entries[%d] is missing a component name" % index)
    file_name = (raw.get("fileName") or "").strip()
    if not file_name:
        raise ApiError(400, "entries[%d] is missing which file it came from" % index)
    attrs_raw = raw.get("attributes")
    if not isinstance(attrs_raw, list) or any(not isinstance(a, str) for a in attrs_raw):
        raise ApiError(400, "entries[%d].attributes must be a list of names" % index)
    attributes = []
    for a in attrs_raw:
        name = a.strip()
        if name and name not in attributes:
            attributes.append(name)
    if not attributes:
        raise ApiError(400, "%s has no attributes in its METADATA line" % component)
    record_count = raw.get("recordCount")
    if record_count is not None and (not isinstance(record_count, int) or record_count < 0):
        raise ApiError(400, "entries[%d].recordCount must be a non-negative whole number" % index)
    module, bo = _component_location(state, component)
    if module is None:
        raise ApiError(400, "%s is not in the HDL catalog" % component)
    return {"component": component, "module": module, "bo": bo,
            "attributes": attributes, "recordCount": record_count, "fileName": file_name}


def save_hdl_library(ctx):
    """Add or replace golden templates from one or more uploaded .dat files.
    Files are parsed in the browser; this only validates and stores the
    result, one entry per component with the file it came from. Rejects the
    whole batch if any component in it isn't in the HDL catalog, so a stray
    file never leaves the library half-updated.
    """
    require_admin(ctx["user"])
    body = ctx["body"] or {}
    raw_entries = body.get("entries")
    if not isinstance(raw_entries, list) or not raw_entries:
        raise ApiError(400, "Nothing to import — no METADATA blocks were found")

    def apply(state):
        library = state.setdefault("hdlLibrary", [])
        cleaned = [_clean_hdl_entry(state, e, i) for i, e in enumerate(raw_entries)]
        saved = []
        for entry in cleaned:
            record = dict(entry, uploaded_at=store.now_iso(), uploaded_by=ctx["user"]["username"])
            existing = next((t for t in library if t["component"] == entry["component"]), None)
            if existing:
                record["id"] = existing["id"]
                library[library.index(existing)] = record
            else:
                record["id"] = store.next_id(library)
                library.append(record)
            saved.append(record)
        return saved

    return 200, store.mutate(apply)


def delete_hdl_template(ctx):
    require_admin(ctx["user"])
    template_id = int(ctx["params"]["id"])

    def apply(state):
        library = state.setdefault("hdlLibrary", [])
        find(library, template_id, "Template")
        state["hdlLibrary"] = [t for t in library if t["id"] != template_id]
        return {"deleted": template_id}

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# transformation file - uploaded by hand, one per pod
# --------------------------------------------------------------------------
def save_transformation_file(ctx):
    require_admin(ctx["user"])
    pod_id = int(ctx["params"]["id"])
    body = ctx["body"] or {}
    name = (body.get("name") or "").strip()
    if not name:
        raise ApiError(400, "A file name is required")
    size = body.get("size")
    if size is not None and (not isinstance(size, (int, float)) or size < 0):
        raise ApiError(400, "size must be a non-negative number")

    def apply(state):
        pod = find(state["pods"], pod_id, "Pod")
        pod["transformationFile"] = {
            "name": name, "size": size,
            "uploaded_at": store.now_iso(), "uploaded_by": ctx["user"]["username"],
        }
        return pod

    return 200, store.mutate(apply)


def remove_transformation_file(ctx):
    require_admin(ctx["user"])
    pod_id = int(ctx["params"]["id"])

    def apply(state):
        pod = find(state["pods"], pod_id, "Pod")
        pod["transformationFile"] = None
        return pod

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# lookups and mandatory fields - pulled from the pod's instance report
# --------------------------------------------------------------------------
_REFERENCE_LOOKUPS = [
    "PER_TITLE", "PER_MARITAL_STATUS", "EMPLOYEE_CATG", "ORA_PER_NAMESTYLE",
    "HRC_ADDRESS_TYPE", "PER_NATIONAL_IDENTIFIER_TYPE", "ORA_HRX_ASSIGNMENT_STATUS",
    "PER_HIRE_REASON", "PER_TERMINATION_REASON", "FREQUENCY", "PER_GENDER",
    "ORA_PER_RELIGION", "PER_ETHNICITY", "PER_CONTACT_TYPE",
]
_REFERENCE_MANDATORY = [
    ("PersonNumber", "Unique identifier for the worker."),
    ("LastName", "Required on every name record."),
    ("LegislationCode", "Sets which country's rules apply."),
    ("EffectiveStartDate", "The date the record takes effect."),
    ("ActionCode", "Why the record changed, such as HIRE."),
    ("AssignmentNumber", "Identifies the worker's assignment."),
    ("WorkerType", "Employee or contingent worker."),
]


_KIND_LABEL = {"lookups": "lookups", "mandatoryFields": "mandatory fields"}


def _mock_reference(pod, kind):
    """Stand in for running the instance report: stable per pod, varied across pods."""
    seed = zlib.crc32(pod["name"].encode())
    if kind == "lookups":
        names = _REFERENCE_LOOKUPS[:6 + seed % (len(_REFERENCE_LOOKUPS) - 5)]
        return [{"name": n, "values": 3 + zlib.crc32(("%s|%s" % (pod["name"], n)).encode()) % 40}
                for n in names]
    picked = _REFERENCE_MANDATORY[:3 + (seed // 7) % (len(_REFERENCE_MANDATORY) - 2)]
    return [{"name": n, "description": d} for n, d in picked]


def load_reference(ctx):
    """Run the lookup or the mandatory-fields report against one pod.

    The two load independently. Administrators may run either on any pod; an
    analyst only on a pod an administrator assigned to them. It goes through
    the pod's stored service account, so the analyst never handles the credential.
    """
    user = ctx["user"]
    pod_id = int(ctx["params"]["id"])
    kind = (ctx["body"] or {}).get("kind")
    # Which Report Library report the load ran (its name), when the console
    # says; kept with the loaded data so the pod shows where it came from.
    report = str((ctx["body"] or {}).get("report") or "").strip()[:200] or None
    if kind not in ("lookups", "mandatoryFields"):
        raise ApiError(400, "kind must be lookups or mandatoryFields")
    if not is_admin(user) and pod_id not in user.get("loadPods", []):
        raise ApiError(403, "No access to load from pod %s" % pod_id)

    def apply(state):
        pod = find(state["pods"], pod_id, "Pod")
        if not pod.get("oracleUser"):
            raise ApiError(409, "%s has no service account yet. An administrator has to "
                                "add one before anything can load from it." % pod["name"])
        items = _mock_reference(pod, kind)
        pod.setdefault("reference", {})[kind] = {
            "items": items, "loaded_at": store.now_iso(), "loaded_by": user["username"],
            "report": report,
        }
        via = " using %s" % report if report else ""
        return {"pod": pod, "kind": kind, "count": len(items),
                "message": "Loaded %d %s from %s%s." % (len(items), _KIND_LABEL[kind], pod["name"], via)}

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
# SQL schema + AI assist
# --------------------------------------------------------------------------
def _catalog_target(state, module, bo, component):
    """Validate a module / business object / component against the HDL catalog."""
    library = state["catalogLibrary"]
    if module not in library or bo not in library[module] or component not in library[module][bo]:
        raise ApiError(400, "%s > %s > %s is not in the HDL catalog" % (module, bo, component))
    return module, bo, component


def get_schema(ctx):
    """The tables and columns a rule for this component may reference."""
    query = ctx.get("query") or {}
    module, bo, component = _catalog_target(
        ctx["state"], query.get("module"), query.get("bo"), query.get("component")
    )
    built = sql_schema.build(ctx["state"], component, module)
    built["ddl"] = sql_schema.render_ddl(built)
    built["bo"] = bo
    return 200, built


def verify_sql(ctx):
    """Lint SQL - typed by hand or generated - against the component's schema."""
    body = ctx["body"]
    module, bo, component = _catalog_target(
        ctx["state"], body.get("module"), body.get("bo"), body.get("component")
    )
    built = sql_schema.build(ctx["state"], component, module)
    return 200, sql_schema.verify(body.get("sql", ""), built)


def sql_fields(ctx):
    """Columns and the operators each one accepts, for the condition builder."""
    query = ctx.get("query") or {}
    state = ctx["state"]
    scope = "common" if query.get("scope") == "common" else "component"
    if scope == "common":
        # Classes are the same whatever the component; any one will do.
        component = query.get("component") or _all_components(state)[0]
        module = component_module(state, component)
    else:
        module, bo, component = _catalog_target(
            state, query.get("module"), query.get("bo"), query.get("component")
        )
    schema = sql_schema.build(state, component, module)
    return 200, sql_conditions.describe(schema, scope)


def build_sql(ctx):
    """Configured conditions -> SQL, verified before it comes back."""
    body = ctx["body"]
    state = ctx["state"]
    if body.get("scope") == "common":
        # A common rule has no component of its own; preview it against one.
        component = body.get("component") or _all_components(state)[0]
        module = component_module(state, component)
    else:
        module, bo, component = _catalog_target(
            state, body.get("module"), body.get("bo"), body.get("component")
        )
    schema = sql_schema.build(state, component, module)
    try:
        sql = sql_conditions.build(schema, body.get("join"), body.get("conditions") or [])
    except sql_conditions.ConditionError as err:
        raise ApiError(400, str(err))
    return 200, {"sql": sql, "component": component,
                 "verification": sql_schema.verify(sql, schema)}


def preview_rule(ctx):
    """A common rule's SQL for one component, plus everywhere else it fits."""
    state = ctx["state"]
    rule = find(state["rules"], int(ctx["params"]["id"]), "Rule")

    supported = []
    for module, objects in state["catalogLibrary"].items():
        for bo, components in objects.items():
            for component in components:
                if rule_fits(state, rule, component):
                    supported.append({"component": component, "module": module, "bo": bo})

    wanted = (ctx.get("query") or {}).get("component")
    target = next((c for c in supported if c["component"] == wanted), None) or (
        supported[0] if supported else None
    )
    if target is None:
        return 200, {"sql": "", "components": [], "component": None}

    return 200, {
        "component": target["component"],
        "components": [c["component"] for c in supported],
        "sql": rule_sql(state, rule, target["component"], target["module"]),
    }


def generate_sql(ctx):
    """English -> PostgreSQL, verified against the component's real schema."""
    body = ctx["body"]
    request_text = (body.get("request") or "").strip()
    if not request_text:
        raise ApiError(400, "Describe the rule in English first")

    state = ctx["state"]
    module, bo, component = _catalog_target(
        state, body.get("module"), body.get("bo"), body.get("component")
    )

    engines = state["aiModels"]
    engine = None
    if body.get("engineId"):
        engine = next((m for m in engines if m["id"] == body["engineId"]), None)
    if engine is None:
        engine = next((m for m in engines if m.get("isDefault")), engines[0])

    result = ai.generate(state, engine, component, module, request_text)
    result["request"] = request_text
    result["component"] = component
    return 200, result


def update_model(ctx):
    """Pick which engine authors SQL."""
    require_admin(ctx["user"])
    body = ctx["body"]
    model_id = ctx["params"]["id"]

    def apply(state):
        target = next((m for m in state["aiModels"] if m["id"] == model_id), None)
        if target is None:
            raise ApiError(404, "Model %s not found" % model_id)
        if body.get("isDefault"):
            for model in state["aiModels"]:
                model["isDefault"] = model["id"] == model_id
        if "effort" in body and body["effort"] in ("low", "medium", "high", "xhigh", "max"):
            target["effort"] = body["effort"]
        return target

    return 200, store.mutate(apply)


# --------------------------------------------------------------------------
def reset_state(ctx):
    require_admin(ctx["user"])
    store.reset()
    return 200, {"ok": True}


ROUTES = [
    ("GET",    r"^/api/state$",            get_state),
    ("POST",   r"^/api/workspaces$",       create_workspace),
    ("PATCH",  r"^/api/workspaces/(?P<id>\d+)$", update_workspace),
    ("DELETE", r"^/api/workspaces/(?P<id>\d+)$", delete_workspace),
    ("PATCH",  r"^/api/workspaces/(?P<id>\d+)/attributes$", set_attribute),
    ("POST",   r"^/api/pods$",             create_pod),
    ("DELETE", r"^/api/pods/(?P<id>\d+)$", delete_pod),
    ("POST",   r"^/api/users$",            create_user),
    ("PATCH",  r"^/api/users/(?P<id>\d+)$", update_user),
    ("DELETE", r"^/api/users/(?P<id>\d+)$", delete_user),
    ("POST",   r"^/api/rules$",            create_rule),
    ("PATCH",  r"^/api/rules/(?P<id>\d+)$", update_rule),
    ("GET",    r"^/api/workspaces/(?P<id>\d+)/rules/available$", available_rules),
    ("POST",   r"^/api/workspaces/(?P<id>\d+)/rules$", attach_rules),
    ("PATCH",  r"^/api/workspaces/(?P<id>\d+)/rules/(?P<ruleId>\d+)$", toggle_rule),
    ("DELETE", r"^/api/workspaces/(?P<id>\d+)/rules/(?P<ruleId>\d+)$", detach_rule),
    ("DELETE", r"^/api/rules/(?P<id>\d+)$", delete_rule),
    ("POST",   r"^/api/rules/(?P<id>\d+)/test$",    test_rule),
    ("POST",   r"^/api/rules/(?P<id>\d+)/approve$", approve_rule),
    ("POST",   r"^/api/rules/(?P<id>\d+)/reject$",  reject_rule),
    ("POST",   r"^/api/runs$",             create_run),
    ("GET",    r"^/api/uploads$",          list_uploads),
    ("POST",   r"^/api/uploads$",          create_upload),
    ("GET",    r"^/api/uploads/(?P<id>\d+)$", get_upload),
    ("GET",    r"^/api/logs$",             list_logs),
    ("GET",    r"^/api/schema$",           get_schema),
    ("POST",   r"^/api/sql/verify$",       verify_sql),
    ("GET",    r"^/api/sql/fields$",       sql_fields),
    ("POST",   r"^/api/sql/build$",        build_sql),
    ("GET",    r"^/api/rules/(?P<id>\d+)/preview$", preview_rule),
    ("POST",   r"^/api/ai/sql$",           generate_sql),
    ("PATCH",  r"^/api/models/(?P<id>[A-Za-z0-9_-]+)$", update_model),
    ("PATCH",  r"^/api/pods/(?P<id>\d+)$", update_pod),
    ("POST",   r"^/api/pods/(?P<id>\d+)/test$", test_pod),
    ("POST",   r"^/api/pods/(?P<id>\d+)/reference$", load_reference),
    ("PUT",    r"^/api/pods/(?P<id>\d+)/misc-setup$", save_misc_setup),
    ("PUT",    r"^/api/pods/(?P<id>\d+)/transformation-file$", save_transformation_file),
    ("DELETE", r"^/api/pods/(?P<id>\d+)/transformation-file$", remove_transformation_file),
    ("POST",   r"^/api/hdl-library$",            save_hdl_library),
    ("DELETE", r"^/api/hdl-library/(?P<id>\d+)$", delete_hdl_template),
    ("POST",   r"^/api/catalog/modules$",    create_module),
    ("PATCH",  r"^/api/catalog/modules$",    rename_module),
    ("DELETE", r"^/api/catalog/modules$",    delete_module),
    ("PATCH",  r"^/api/catalog/modules/reorder$",    reorder_modules),
    ("POST",   r"^/api/catalog/bos$",        create_bo),
    ("PATCH",  r"^/api/catalog/bos$",        rename_bo),
    ("DELETE", r"^/api/catalog/bos$",        delete_bo),
    ("PATCH",  r"^/api/catalog/bos/reorder$",        reorder_bos),
    ("POST",   r"^/api/catalog/components$", create_component),
    ("PATCH",  r"^/api/catalog/components$", rename_component),
    ("DELETE", r"^/api/catalog/components$", delete_component),
    ("PATCH",  r"^/api/catalog/components/reorder$", reorder_components),
    ("POST",   r"^/api/reset$",            reset_state),
]

COMPILED = [(method, re.compile(pattern), fn) for method, pattern, fn in ROUTES]

ROLES = ("Administrator", "Analyst", "Customer")

# A customer account reads its own pods' upload audit and nothing else; every
# other endpoint refuses it, whatever it would otherwise allow an analyst.
CUSTOMER_ROUTES = {get_state, list_uploads, get_upload}


def authorize(user, fn):
    if is_customer(user) and fn not in CUSTOMER_ROUTES:
        raise ApiError(403, "Customer accounts can only view their upload audit")
