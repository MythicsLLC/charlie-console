"""Pod passwords at rest: AES-GCM under a versioned keyring (ADR 0007)."""

import base64
import os

import pytest
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.config import Settings
from charlie.models import Pod, PodEnv, PodSecret
from charlie.services.secrets import (
    DEV_KEYRING,
    Keyring,
    Sealed,
    SecretError,
    clear,
    reveal,
    store,
)


def key() -> str:
    return base64.b64encode(os.urandom(32)).decode()


def test_round_trip_keeps_any_characters() -> None:
    ring = Keyring.parse(f"v1:{key()}")
    sealed = ring.encrypt("pässwörd€ 🔑", "pod:1")
    assert ring.decrypt(sealed, "pod:1") == "pässwörd€ 🔑"
    assert "pässwörd".encode() not in sealed.ciphertext


def test_each_encryption_uses_a_fresh_nonce() -> None:
    ring = Keyring.parse(f"v1:{key()}")
    assert ring.encrypt("same", "pod:1").nonce != ring.encrypt("same", "pod:1").nonce


def test_ciphertext_does_not_open_for_another_pod() -> None:
    ring = Keyring.parse(f"v1:{key()}")
    sealed = ring.encrypt("secret", "pod:1")
    with pytest.raises(SecretError, match="could not be decrypted"):
        ring.decrypt(sealed, "pod:2")


def test_tampered_ciphertext_is_refused() -> None:
    ring = Keyring.parse(f"v1:{key()}")
    sealed = ring.encrypt("secret", "pod:1")
    flipped = bytes([sealed.ciphertext[0] ^ 1]) + sealed.ciphertext[1:]
    with pytest.raises(SecretError):
        ring.decrypt(Sealed(sealed.key_version, sealed.nonce, flipped), "pod:1")


def test_the_first_key_encrypts_and_every_key_decrypts() -> None:
    old = Keyring.parse(f"v1:{key()}")
    sealed_v1 = old.encrypt("secret", "pod:1")
    new_key = key()
    ring = Keyring.parse(f"v2:{new_key},{old.spec}")
    assert ring.current == "v2"
    assert ring.encrypt("x", "pod:1").key_version == "v2"
    assert ring.decrypt(sealed_v1, "pod:1") == "secret"


def test_an_unknown_key_version_says_which() -> None:
    sealed = Keyring.parse(f"v1:{key()}").encrypt("secret", "pod:1")
    with pytest.raises(SecretError, match="key v1 is not in POD_SECRET_KEYS"):
        Keyring.parse(f"v2:{key()}").decrypt(sealed, "pod:1")


@pytest.mark.parametrize(
    "text",
    [
        "",
        "v1",
        "v1:not-base64!!",
        f"v1:{base64.b64encode(os.urandom(16)).decode()}",  # AES-128: too short
        f"v1:{key()},v1:{key()}",  # the same version twice
        f":{key()}",
    ],
)
def test_malformed_keyrings_are_refused(text: str) -> None:
    with pytest.raises(SecretError):
        Keyring.parse(text)


def test_the_development_key_works_locally() -> None:
    assert Settings(env="test").pod_secret_keys == DEV_KEYRING
    Keyring.parse(DEV_KEYRING)


@pytest.mark.parametrize("keys", [DEV_KEYRING, "", "v1:short"])
def test_production_needs_its_own_valid_keyring(keys: str) -> None:
    with pytest.raises(ValidationError, match="POD_SECRET_KEYS"):
        Settings(
            env="prod",
            auth_mode="oidc",
            oidc_issuer="https://idp",
            oidc_client_id="c",
            oidc_client_secret="s",
            session_secret="x" * 40,
            database_url="postgresql+psycopg://charlie:strong@db/charlie",
            identity_database_url="postgresql+psycopg://id:strong@neon/identity",
            sandbox_password="a1b2c3d4e5f6a1b2c3d4e5f6",
            pod_secret_keys=keys,
        )


# ------------------------------------------------------ stored on the pod
def make_pod(db: Session, name: str) -> Pod:
    pod = Pod(name=name, customer="Acme", env=PodEnv.uat)
    db.add(pod)
    db.flush()
    return pod


def test_a_stored_password_opens_again(app_db: Session) -> None:
    ring = Keyring.parse(f"v1:{key()}")
    pod = make_pod(app_db, "ACME-UAT")
    store(app_db, ring, pod, "pässwörd€", "admin")
    app_db.commit()
    app_db.expire_all()
    assert reveal(ring, app_db.get(Pod, pod.id)) == "pässwörd€"  # type: ignore[arg-type]
    row = app_db.get(PodSecret, pod.id)
    assert row is not None and row.set_by == "admin" and row.key_version == "v1"
    assert "pässwörd".encode() not in row.ciphertext


def test_replacing_keeps_one_row(app_db: Session) -> None:
    ring = Keyring.parse(f"v1:{key()}")
    pod = make_pod(app_db, "ACME-UAT")
    store(app_db, ring, pod, "first", "admin")
    store(app_db, ring, pod, "second", "ops")
    app_db.flush()
    assert reveal(ring, pod) == "second"
    assert pod.secret is not None and pod.secret.set_by == "ops"
    assert app_db.scalar(select(func.count()).select_from(PodSecret)) == 1


def test_clearing_removes_it(app_db: Session) -> None:
    ring = Keyring.parse(f"v1:{key()}")
    pod = make_pod(app_db, "ACME-UAT")
    assert reveal(ring, pod) is None
    assert clear(pod) is False
    store(app_db, ring, pod, "secret", "admin")
    assert clear(pod) is True
    app_db.flush()
    assert reveal(ring, pod) is None
    assert app_db.scalar(select(func.count()).select_from(PodSecret)) == 0


def test_a_row_moved_to_another_pod_does_not_open(app_db: Session) -> None:
    ring = Keyring.parse(f"v1:{key()}")
    first, second = make_pod(app_db, "ACME-UAT"), make_pod(app_db, "ACME-PROD")
    store(app_db, ring, first, "secret", "admin")
    app_db.flush()
    assert first.secret is not None
    store(app_db, ring, second, "other", "admin")
    assert second.secret is not None
    second.secret.nonce, second.secret.ciphertext = first.secret.nonce, first.secret.ciphertext
    with pytest.raises(SecretError):
        reveal(ring, second)
