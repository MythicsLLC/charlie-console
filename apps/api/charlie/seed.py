"""Load the mockup's demo accounts into the identity database (local, test, dev).

    uv run python -m charlie.seed [path/to/seed.json | -]

`-` reads the JSON from stdin, which is how CI seeds a running container.
Idempotent: existing usernames are updated, not duplicated.
"""

import json
import sys
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import get_settings
from charlie.db import get_identity_sessionmaker
from charlie.models import Role, User

ROLES = {"Administrator": Role.admin, "Analyst": Role.analyst, "Customer": Role.customer}


def seed_users(identity_db: Session, accounts: list[dict[str, Any]]) -> int:
    for account in accounts:
        username = account["username"]
        user = identity_db.scalar(select(User).where(User.username == username))
        if user is None:
            user = User(username=username)
            identity_db.add(user)
        user.display_name = account.get("displayName", username)
        user.email = f"{username.lower()}@charlie.local"
        user.role = ROLES[account["role"]]
        user.active = True
    return len(accounts)


def main(argv: list[str]) -> None:
    settings = get_settings()
    if not settings.is_local and settings.env != "dev":
        raise SystemExit(f"Refusing to seed demo accounts in {settings.env}")
    source = argv[1] if len(argv) > 1 else settings.seed_path
    raw = sys.stdin.read() if source == "-" else Path(source).read_text(encoding="utf-8")
    with get_identity_sessionmaker().begin() as identity_db:
        count = seed_users(identity_db, json.loads(raw)["users"])
    print(f"Seeded {count} users from {'stdin' if source == '-' else source}")


if __name__ == "__main__":
    main(sys.argv)
