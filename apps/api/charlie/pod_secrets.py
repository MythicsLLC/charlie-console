"""Operate on stored pod passwords from the server's shell (ADR 0007).

    python -m charlie.pod_secrets rotate   # re-encrypt every password under the first key
    python -m charlie.pod_secrets check    # report passwords this keyring cannot open

On the server: `./deploy.sh pod-secrets rotate` (docs/runbooks/pod-credential-rotation.md).
Neither command prints a password.
"""

import argparse
import sys

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import get_settings
from charlie.db import get_sessionmaker
from charlie.models import Pod, PodSecret
from charlie.services.secrets import Keyring, SecretError, get_keyring, reveal, store


def _stored(db: Session) -> list[Pod]:
    return list(db.scalars(select(Pod).join(PodSecret).order_by(Pod.name)))


def rotate(db: Session, keyring: Keyring) -> int:
    """Re-encrypts every password not already under the current key. Returns
    how many moved; fails (changing nothing) if any cannot be opened."""
    moved = 0
    for pod in _stored(db):
        secret = pod.secret
        if secret is None or secret.key_version == keyring.current:
            continue
        password = reveal(keyring, pod)
        if password is None:
            continue
        store(db, keyring, pod, password, secret.set_by)
        moved += 1
    db.flush()
    return moved


def check(db: Session, keyring: Keyring) -> list[str]:
    """One line per pod whose password this keyring cannot open."""
    problems = []
    for pod in _stored(db):
        try:
            reveal(keyring, pod)
        except SecretError as err:
            problems.append(f"{pod.name}: {err}")
    return problems


def main(argv: list[str]) -> None:
    parser = argparse.ArgumentParser(prog="python -m charlie.pod_secrets")
    parser.add_argument("command", choices=["rotate", "check"])
    args = parser.parse_args(argv[1:])
    keyring = get_keyring(get_settings())
    with get_sessionmaker().begin() as db:
        if args.command == "rotate":
            moved = rotate(db, keyring)
            print(f"Re-encrypted {moved} pod password(s) under key {keyring.current}.")
        else:
            problems = check(db, keyring)
            print("\n".join(problems) or "Every stored pod password opens with this keyring.")
            if problems:
                raise SystemExit(1)


if __name__ == "__main__":
    main(sys.argv)
