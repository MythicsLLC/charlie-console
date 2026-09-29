# 0008. A worker service with PostgreSQL as its queue

- **Status:** Accepted
- **Date:** 2026-09-29

## Context

Pushing a .dat to a pod (Phase 4.3) takes minutes to hours: upload to UCM,
submit the data set, then poll Oracle until the import and load finish. That
cannot run inside an API request, must survive restarts, and must never load
a file twice. The ADR list left the job runner open ("Arq or Celery"); both
need Redis, which the one-server stack (ADR 0006) does not run.

## Decision

- A `worker` Compose service runs `python -m charlie.workers` from the API
  image.
- The queue is the `uploads` table. A due upload (`next_poll_at <= now`) is
  claimed with `SELECT ... FOR UPDATE SKIP LOCKED`, advanced by one step
  (`charlie.services.push.advance`) and committed; several workers never
  share an upload.
- Each step's result (ContentId, RequestId) is committed before the next step
  starts, so a restarted worker resumes and never repeats a completed step.
  A data-set submission is never retried.
- An unexpected error reschedules the upload a minute later and fails it after
  five such errors, so a bug cannot spin.
- `deploy.sh restore` stops the worker with the API.

Rejected: Arq/Celery (a Redis service to run, back up and secure);
FastAPI background tasks (lost on restart, and every API process would run
them).

## Consequences

- No new infrastructure; the queue is backed up with everything else.
- Throughput is one step at a time per worker, which is ample for HDL pushes;
  more workers can be added with `docker compose up --scale worker=2`.
- Later background jobs (BI Publisher report runs, Phase 4.4) use the same
  pattern with their own table.
