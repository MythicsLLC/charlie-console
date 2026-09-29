# Service levels

What "working" means for the Mythics HDL Console, how it is measured, and
what happens when it is not. `infra/prod/monitor.sh` checks the measurable
ones every 5 minutes and alerts on a change.

| Objective | Target | Measured by |
| --- | --- | --- |
| The console answers | 99.5 % of 5-minute checks per month (≈ 3.6 h down) | `/api/health/ready` |
| Pushes keep moving | No queued or running push waits > 5 min for the worker | `/api/health/worker` |
| A push is tracked to the end | Every push ends Succeeded, Completed with errors, Failed or Cancelled, or is marked "stopped watching" after 6 h | the engine (ADR 0008) |
| Data can be recovered | A complete backup every night; restore drilled on every release (CI) and each quarter on the server | backup age < 26 h |
| Recovery point (RPO) | ≤ 24 h of data (nightly backups, copied off the server) | backup age |
| Recovery time (RTO) | ≤ 1 h to a working console from a backup | the quarterly drill |
| Room to run | Disks under 85 % | `df` |

## When an alert fires

| Alert | Runbook |
| --- | --- |
| `api:` | [Rollback](runbooks/rollback.md), then `./deploy.sh logs api` |
| `worker:` | [A push is stuck](runbooks/stuck-upload.md) |
| `backup:` | `./deploy.sh logs backup`; take one now: `./deploy.sh backup` |
| `disk:` | `docker system df`; prune old images; check `BACKUP_KEEP_DAYS` |

A pod that cannot be reached is a customer-side problem, not an outage:
[Pod unreachable or refusing](runbooks/pod-unreachable.md).
