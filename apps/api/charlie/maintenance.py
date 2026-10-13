"""Periodic housekeeping, run hourly by the `maintenance` service in
infra/prod/compose.yaml:

    python -m charlie.maintenance

Only touches the server's own database, so it never wakes Neon.
"""

import sys

from charlie.auth.sessions import purge_expired
from charlie.db import get_engine, get_sessionmaker
from charlie.services import sandbox, staging


def main(argv: list[str]) -> None:
    with get_sessionmaker().begin() as db:
        purged = purge_expired(db)
    print(f"Purged {purged} expired session(s)")
    # A run drops its own schema; these are left from a crash mid-run.
    dropped = sandbox.drop_stale_schemas(get_engine())
    print(f"Dropped {dropped} stale rule-run schema(s)")
    # Customer rows must not outlive the workspace that held them.
    orphans = staging.drop_orphan_schemas(get_engine())
    print(f"Dropped {orphans} orphaned workspace schema(s)")


if __name__ == "__main__":
    main(sys.argv)
