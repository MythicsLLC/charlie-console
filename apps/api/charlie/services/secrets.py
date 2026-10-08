"""Pod passwords at rest (ADR 0007).

Each password is sealed with AES-256-GCM under the first key of a keyring,
POD_SECRET_KEYS="v2:<base64 32 bytes>,v1:<base64 32 bytes>", with a fresh
96-bit nonce and the associated data "pod:<id>", so ciphertext copied onto
another pod's row does not open. Any key in the ring decrypts, which is what
makes rotation possible: put the new key first, re-encrypt, drop the old one.

This module must not import charlie.config: the settings validate the
keyring with it.
"""

import base64
import binascii
import os
from dataclasses import dataclass
from typing import TYPE_CHECKING

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from sqlalchemy.orm import Session

from charlie.models import AiModelSecret, PodSecret
from charlie.models.base import utcnow

if TYPE_CHECKING:
    from charlie.config import Settings
    from charlie.models import AiModel, Pod

# Public, fixed, for ENV=local and test only; every other ENV refuses it.
DEV_KEYRING = "dev:" + base64.b64encode(b"mythics-hdl-console-local-dev-k!").decode()

KEY_BYTES = 32
NONCE_BYTES = 12


class SecretError(Exception):
    """A keyring that cannot be used, or a secret that cannot be opened."""


@dataclass(frozen=True)
class Sealed:
    key_version: str
    nonce: bytes
    ciphertext: bytes


@dataclass(frozen=True)
class Keyring:
    keys: dict[str, bytes]
    current: str
    spec: str  # the text it was parsed from

    @classmethod
    def parse(cls, text: str) -> "Keyring":
        keys: dict[str, bytes] = {}
        order: list[str] = []
        for part in (p.strip() for p in text.split(",")):
            version, sep, encoded = part.partition(":")
            if not sep or not version or not encoded:
                raise SecretError("POD_SECRET_KEYS entries look like v1:<base64 32-byte key>")
            if version in keys:
                raise SecretError(f"POD_SECRET_KEYS lists key {version} twice")
            try:
                raw = base64.b64decode(encoded, validate=True)
            except binascii.Error as err:
                raise SecretError(f"POD_SECRET_KEYS key {version} is not base64") from err
            if len(raw) != KEY_BYTES:
                raise SecretError(f"POD_SECRET_KEYS key {version} must be {KEY_BYTES} bytes")
            keys[version] = raw
            order.append(version)
        return cls(keys, order[0], text)

    def encrypt(self, plaintext: str, aad: str) -> Sealed:
        nonce = os.urandom(NONCE_BYTES)
        sealed = AESGCM(self.keys[self.current]).encrypt(
            nonce, plaintext.encode("utf-8"), aad.encode()
        )
        return Sealed(self.current, nonce, sealed)

    def decrypt(self, sealed: Sealed, aad: str) -> str:
        key = self.keys.get(sealed.key_version)
        if key is None:
            raise SecretError(f"key {sealed.key_version} is not in POD_SECRET_KEYS")
        try:
            plain = AESGCM(key).decrypt(sealed.nonce, sealed.ciphertext, aad.encode())
        except InvalidTag as err:
            raise SecretError("the stored password could not be decrypted") from err
        return plain.decode("utf-8")


def get_keyring(settings: "Settings") -> Keyring:
    return Keyring.parse(settings.pod_secret_keys)


# ------------------------------------------------------ stored on the pod
def _aad(pod: "Pod") -> str:
    return f"pod:{pod.id}"


def store(db: Session, keyring: Keyring, pod: "Pod", password: str, by: str) -> None:
    """Seals `password` for `pod`, replacing any stored one."""
    sealed = keyring.encrypt(password, _aad(pod))
    row = pod.secret
    if row is None:
        row = PodSecret(pod_id=pod.id)
        db.add(row)
        pod.secret = row
    row.key_version, row.nonce, row.ciphertext = sealed.key_version, sealed.nonce, sealed.ciphertext
    row.set_by, row.set_at = by, utcnow()


def reveal(keyring: Keyring, pod: "Pod") -> str | None:
    """The pod's password, or None if none is stored. Raises SecretError if
    it cannot be opened (a key missing from the ring, or a damaged row)."""
    row = pod.secret
    if row is None:
        return None
    return keyring.decrypt(Sealed(row.key_version, row.nonce, row.ciphertext), _aad(pod))


def clear(pod: "Pod") -> bool:
    """Removes the stored password. False if there was none."""
    if pod.secret is None:
        return False
    pod.secret = None  # delete-orphan removes the row, flushed or not
    return True


# -------------------------------------------------- stored on an AI model
def _model_aad(model: "AiModel") -> str:
    return f"model:{model.id}"


def store_model_key(db: Session, keyring: Keyring, model: "AiModel", key: str, by: str) -> None:
    """Seals `key` for `model`, replacing any stored one."""
    sealed = keyring.encrypt(key, _model_aad(model))
    row = model.secret
    if row is None:
        row = AiModelSecret(model_id=model.id)
        db.add(row)
        model.secret = row
    row.key_version, row.nonce, row.ciphertext = sealed.key_version, sealed.nonce, sealed.ciphertext
    row.set_by, row.set_at = by, utcnow()


def reveal_model_key(keyring: Keyring, model: "AiModel") -> str | None:
    """The model's key, or None if none is stored. Raises SecretError if it
    cannot be opened (a key missing from the ring, or a damaged row)."""
    row = model.secret
    if row is None:
        return None
    return keyring.decrypt(Sealed(row.key_version, row.nonce, row.ciphertext), _model_aad(model))


def clear_model_key(model: "AiModel") -> bool:
    """Removes the stored key. False if there was none."""
    if model.secret is None:
        return False
    model.secret = None  # delete-orphan removes the row, flushed or not
    return True
