"""Manage accounts from the server's shell, before the Users page exists
(Phase 1), and to create the first administrator on a fresh install.

    python -m charlie.users list
    python -m charlie.users add <username> <email> <admin|analyst|customer> [display name]
    python -m charlie.users role <username> <admin|analyst|customer>
    python -m charlie.users deactivate <username>
    python -m charlie.users activate <username>

On the server: `./deploy.sh users add ...` (see infra/prod/README.md).
Deactivating also ends every session the person has, immediately.
"""

import argparse
import sys

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth.directory import bump_revision
from charlie.auth.sessions import end_all_sessions
from charlie.db import get_identity_sessionmaker, get_sessionmaker
from charlie.models import Role, User


def _find(identity_db: Session, username: str) -> User:
    user = identity_db.scalar(select(User).where(User.username == username))
    if user is None:
        raise SystemExit(f"No user named {username!r}")
    return user


def list_users(identity_db: Session) -> list[str]:
    rows = identity_db.scalars(select(User).order_by(User.id))
    return [
        f"{u.id:>4}  {u.username:<24} {u.role.value:<9} "
        f"{'active' if u.active else 'INACTIVE':<9} {u.email or '-'}"
        f"{'  (SSO linked)' if u.idp_subject else ''}"
        for u in rows
    ]


def add_user(
    identity_db: Session, username: str, email: str, role: Role, display_name: str | None
) -> User:
    email = email.strip().lower()
    clash = identity_db.scalar(
        select(User).where((User.username == username) | (User.email == email))
    )
    if clash is not None:
        raise SystemExit(f"A user with that username or email already exists: {clash.username}")
    user = User(username=username, email=email, role=role, display_name=display_name or username)
    identity_db.add(user)
    identity_db.flush()
    return user


def set_active(identity_db: Session, app_db: Session, username: str, active: bool) -> int:
    user = _find(identity_db, username)
    user.active = active
    return 0 if active else end_all_sessions(app_db, user.id)


def main(argv: list[str]) -> None:
    parser = argparse.ArgumentParser(prog="python -m charlie.users")
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("list")
    add = sub.add_parser("add")
    add.add_argument("username")
    add.add_argument("email")
    add.add_argument("role", choices=[r.value for r in Role])
    add.add_argument("display_name", nargs="?")
    role = sub.add_parser("role")
    role.add_argument("username")
    role.add_argument("role", choices=[r.value for r in Role])
    for name in ("deactivate", "activate"):
        sub.add_parser(name).add_argument("username")
    args = parser.parse_args(argv[1:])

    changed: int | None = None  # a user whose record the running API must re-read
    with get_identity_sessionmaker().begin() as identity_db, get_sessionmaker().begin() as app_db:
        if args.command == "list":
            print("\n".join(list_users(identity_db)) or "No users yet.")
        elif args.command == "add":
            user = add_user(
                identity_db, args.username, args.email, Role(args.role), args.display_name
            )
            print(
                f"Added {user.username} ({user.role.value}). They sign in with SSO as {user.email}."
            )
        elif args.command == "role":
            user = _find(identity_db, args.username)
            user.role, changed = Role(args.role), user.id
            print(f"{args.username} is now {args.role}.")
        else:
            ended = set_active(identity_db, app_db, args.username, args.command == "activate")
            changed = _find(identity_db, args.username).id
            suffix = f"; ended {ended} session(s)" if args.command == "deactivate" else ""
            print(f"{args.username}: {args.command}d{suffix}.")
    if changed is not None:
        # Only now that Neon has committed: see charlie.auth.directory.
        with get_sessionmaker().begin() as app_db:
            bump_revision(app_db, changed)


if __name__ == "__main__":
    main(sys.argv)
