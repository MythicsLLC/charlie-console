# The first push to a pod

**When:** a pod is about to receive a real load for the first time — a new
customer's UAT instance, or a server that has only ever been demoed on.

A push writes into the customer's Oracle HCM and cannot be taken back. It
also empties the workspace's copy of the customer's records when it finishes
(the three files it keeps are what is left of them, see step 6). Walk this
once per pod.

## 1. The server allows pushing

Pushing is on unless the server's `.env` says `HDL_PUSH_ENABLED=false`, so
there is nothing to set here — only something to check for: a `.env` carried
over from an older server may still say false, and that is final. Look at the
file on the server itself, not the example. Then `./deploy.sh status` —
`worker` must be *Up*; nothing moves without it, and `./deploy.sh logs worker`
says on its first line whether pushing is on.

A pod whose environment is **Production** needs `HDL_PUSH_TO_PRODUCTION=true`
as well. Leave that off until the go-live itself: with it off, a mistyped
workspace cannot reach the live instance.

## 2. The pod can be reached

**Pods** → the pod → **Edit**: its base URL, its service account, and its
password (stored encrypted, ADR 0007; it is never shown again). Then **Test**.
The pod must come back *Connected* — the console refuses to push to a pod
whose last Test was anything else. If it does not, see
[Pod unreachable or refusing](pod-unreachable.md).

The service account needs the HCM Data Loader privileges for the business
objects being loaded, and *Load Data From File* in the pod. A 403 at
`uploadFile` is nearly always a missing role rather than a wrong password.

## 3. The workspace points at that pod

**Workspaces** → the workspace. The pod on it is the one the push goes to;
nothing on the business object's screen chooses a different one.

## 4. The file is the one you mean to send

Open the workspace, pick the business object, and on **Create DAT file**:

- **Choose components** says which ones are in this load. One left out keeps
  its rows, runs and rules, and takes no part in the file or the report.
- **Generate HDL** builds it. The card then shows the record count, the size
  and the sha256, and whether it is *Current* or *Out of date*.
- **Download HDL file** and read it before the first push to a new pod. The
  .dat that goes up is the one in your hand: same bytes, same sha256.

## 5. Push, and watch it

**Upload to Cloud**, under the cards on the same screen. **Start upload** is
on the *Push to cloud* card; while it is disabled, its tooltip is the exact
reason the server gave:

| The tooltip says | What to do |
| --- | --- |
| Pushing to pods is turned off on this server | Step 1 |
| Pushing to a Production pod is turned off | Step 1, and mean it |
| Set *pod*'s service account and password first | Step 2 |
| Test *pod* first: its last Test was not Connected | Step 2 |
| Generate the .dat first | Step 4 |
| *file* is out of date (… changed) | Generate it again: something changed under it |
| *file* is already being pushed to *pod* | One at a time; the one running is on the panel |

The panel then shows the steps as they happen — upload to UCM, submit the
data set, import, load, the error report — with Oracle's own counts, the
ContentId and the RequestId. **Cancel push** is offered only until the data
set is submitted; after that the load is Oracle's and no REST call is
invented to stop it. Every call made to the pod is on **Logs**.

A push that stops moving: [A push is stuck](stuck-upload.md).

## 6. After it finishes

The load keeps three files, on the panel under *What this load kept*: the
workbook that came in, the .dat that went out, and Oracle's own messages as
an error report. Download all three for the first push to a pod.

The workspace's copy of the customer's records is then cleared — they are in
the pod now. Attribute settings, flexfields, keys and rules are kept, so the
next cycle starts from the workbook, not from scratch.

## Trying it without the console

To prove a pod before any of the above, the API's opt-in live test walks the
same calls and loads a file you choose:

```bash
cd apps/api
ORACLE_TEST_POD_URL=https://<pod>.fa.<region>.oraclecloud.com \
ORACLE_TEST_POD_USER=<service account> \
ORACLE_TEST_POD_PASSWORD=<password> \
uv run pytest -m live_pod --no-cov -s
```

That much only shakes hands. Add `ORACLE_TEST_POD_ALLOW_LOAD=1` and
`ORACLE_TEST_POD_DAT=<path to a .dat>` and it uploads, submits, polls to the
end and reads Oracle's messages back — a real load into that pod. Never
against Production.
