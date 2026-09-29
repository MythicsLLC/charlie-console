# Roll back a release

**Signs:** the console is down or broken right after a deploy.

1. What is running: `./auto-deploy.sh status` (behind the proxy) or
   `./deploy.sh status`.
2. Automatic deploys already roll back when the new build fails its health
   check; the failed commit is not retried until `prod` moves.
3. By hand: `./deploy.sh rollback <tag>` — `sha-<commit>` from GitHub →
   Actions → Promote, or `local-<commit>` behind the proxy
   (`docker images 'charlie-local-*'`).
4. The database stays as the newer release left it: migrations are
   additive for one release, and `migrate` leaves a newer database alone.
   Rolling back further than one release: see infra/prod/README.md,
   "Rolling back across a migration".
5. Fix forward on `dev`; the pipeline promotes the fix when it passes.
