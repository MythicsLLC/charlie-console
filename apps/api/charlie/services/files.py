"""Uploaded and generated files, on the server's own disk (ADR 0006).

Files are stored under FILES_DIR with names the server generates, never the
uploader's, so a file name can't escape the folder or clobber another file.
Callers keep the returned key in the database; the original file name is
kept separately, for display and downloads only.
"""

import hashlib
import secrets
from dataclasses import dataclass
from pathlib import Path

from fastapi import HTTPException, UploadFile, status

from charlie.config import get_settings

CHUNK = 1024 * 1024


@dataclass(frozen=True)
class Stored:
    key: str
    size: int
    sha256: str


def root() -> Path:
    path = Path(get_settings().files_dir).resolve()
    path.mkdir(parents=True, exist_ok=True)
    return path


def path_of(key: str) -> Path:
    """The file for a key, refusing anything that would land outside the root."""
    base = root()
    target = (base / key).resolve()
    if base not in target.parents:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Invalid file reference")
    return target


def save_bytes(data: bytes, folder: str, suffix: str) -> Stored:
    key = f"{folder}/{secrets.token_hex(16)}{suffix}"
    target = path_of(key)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(data)
    return Stored(key=key, size=len(data), sha256=hashlib.sha256(data).hexdigest())


def read_upload(upload: UploadFile, max_bytes: int) -> bytes:
    """The upload's bytes, refusing anything larger than `max_bytes` without
    reading more than that into memory.

    Synchronous on purpose: upload endpoints are plain `def`, so FastAPI runs
    them on a worker thread. An `async def` endpoint that then made blocking
    database calls would stall the event loop, and with it every other
    request's commit (it deadlocked under concurrent uploads)."""
    chunks: list[bytes] = []
    total = 0
    while chunk := upload.file.read(CHUNK):
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status.HTTP_413_CONTENT_TOO_LARGE,
                f"The file is larger than {max_bytes // (1024 * 1024)} MB",
            )
        chunks.append(chunk)
    if not total:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "The file is empty")
    return b"".join(chunks)


def delete(key: str) -> None:
    if key:
        path_of(key).unlink(missing_ok=True)


def safe_name(name: str | None, fallback: str) -> str:
    """A display/download name: the uploader's base name, printable, bounded."""
    base = Path(name or "").name.strip() or fallback
    cleaned = "".join(ch for ch in base if ch.isprintable() and ch not in '"\\/')
    return cleaned[:200] or fallback
