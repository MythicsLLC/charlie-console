"""Periodic housekeeping, run hourly by the `maintenance` service in
infra/prod/compose.yaml:

    python -m charlie.maintenance

Only touches the server's own database, so it never wakes Neon.
"""

import sys

from charlie.auth.sessions import purge_expired
from charlie.db import get_sessionmaker


def main(argv: list[str]) -> None:
    with get_sessionmaker().begin() as db:
        purged = purge_expired(db)
    print(f"Purged {purged} expired session(s)")


if __name__ == "__main__":
    main(sys.argv)
