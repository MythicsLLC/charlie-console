"""Load the mockup's demo accounts into the database (local and dev only).

    uv run python -m charlie.seed [path/to/seed.json]

Idempotent: existing usernames are updated, not duplicated. Later phases
extend this to pods, workspaces and libraries from the same file.
"""

import json
import sys
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import get_settings
from charlie.db import get_sessionmaker
from charlie.models import Role, User

ROLES = {"Administrator": Role.admin, "Analyst": Role.analyst, "Customer": Role.customer}


def seed_users(db: Session, accounts: list[dict[str, Any]]) -> int:
    for account in accounts:
        username = account["username"]
        user = db.scalar(select(User).where(User.username == username))
        if user is None:
            user = User(username=username)
            db.add(user)
        user.display_name = account.get("displayName", username)
        user.email = f"{username.lower()}@charlie.local"
        user.role = ROLES[account["role"]]
        user.active = True
    return len(accounts)


def main(argv: list[str]) -> None:
    settings = get_settings()
    if not settings.is_local and settings.env != "dev":
        raise SystemExit(f"Refusing to seed demo accounts in {settings.env}")
    path = Path(argv[1] if len(argv) > 1 else settings.seed_path)
    data = json.loads(path.read_text(encoding="utf-8"))
    with get_sessionmaker().begin() as db:
        count = seed_users(db, data["users"])
    print(f"Seeded {count} users from {path}")


if __name__ == "__main__":
    main(sys.argv)
