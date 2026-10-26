# A push is stuck

**Signs:** the monitor says `worker: N pushes have waited over 5 minutes`, or
a push stays *In progress* on the business object's Upload to Cloud panel
with no step moving.

1. Is the worker running? `./deploy.sh status` — `worker` must be *Up*.
   - Not running: `./deploy.sh up` starts it. It carries on where it stopped:
     each step's result is saved first (ADR 0008).
2. Is it failing? `./deploy.sh logs worker` — look for `unexpected error`.
   After five of those the push is marked *Failed* with "Charlie hit an
   unexpected error"; send the log lines to the developers.
3. Is the pod slow? Open **Logs** (`/logs/<upload>`): status polls keep
   arriving every 30 s while Oracle imports and loads. That is not stuck;
   Oracle can take hours. After 6 h the console stops watching and says so
   ("the data set may still finish in Oracle"): check it in the pod
   (Data Exchange → View Business Objects) using the RequestId.
4. Never push the same file again while the first may still be loading in
   Oracle: check the pod first.
