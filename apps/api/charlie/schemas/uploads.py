"""Uploads (pushes to a pod) and the calls made to pods (Phase 4.3)."""

from datetime import datetime

from charlie.schemas import ApiModel


class UploadIn(ApiModel):
    workspace_id: int
    business_object_id: int


class PushGate(ApiModel):
    blocked_reason: str | None


class UploadStep(ApiModel):
    key: str
    label: str
    state: str  # done | running | waiting | failed | skipped
    finished_at: str | None = None
    detail: str = ""


class ArchivePart(ApiModel):
    """One of the three files a load keeps (charlie.services.archive)."""

    kind: str  # source | dat | report
    label: str
    file_name: str
    size: int
    sha256: str
    detail: str
    available: bool


class ArchiveOut(ApiModel):
    """What a load left behind, and what it took out of the database."""

    parts: list[ArchivePart]
    wiped_at: datetime | None = None
    wiped_rows: int = 0


class UploadCounts(ApiModel):
    records: int
    imported: int
    loaded: int
    errors: int


class UploadOut(ApiModel):
    id: int
    workspace_id: int
    workspace_name: str
    business_object_id: int
    business_object: str
    module: str
    pod_id: int
    pod_name: str
    file_name: str
    status: str
    phase: str
    steps: list[UploadStep]
    counts: UploadCounts
    content_id: str
    request_id: str
    error: str
    started_by: str
    started_at: datetime
    finished_at: datetime | None
    duration_seconds: float | None
    can_cancel: bool
    # None for an upload queued before the archive existed.
    archive: ArchiveOut | None = None


class LoadMessageOut(ApiModel):
    """One thing Oracle had to say about one line of the file."""

    id: int
    line: int
    dat_file: str
    business_object: str
    process: str
    user_key: str
    source_system_owner: str
    source_system_id: str
    # Oracle's own MessageTypeCode, and what this server made of it.
    kind: str
    severity: str  # error | warning | info
    text: str
    details: str


class LoadMessagesOut(ApiModel):
    """A page of them, with what the whole set amounts to.

    The totals are of every message the load kept, not of the page, so the
    heading does not change as somebody reads down it.
    """

    items: list[LoadMessageOut]
    total: int
    errors: int
    warnings: int
    offset: int
    # True when Oracle had more than the load was willing to fetch
    # (`hdl.MAX_MESSAGES`), so the set is the first of them.
    truncated: bool


class ApiCallOut(ApiModel):
    id: int
    upload_id: int
    method: str
    path: str
    status: int | None
    summary: str
    latency_ms: int
    at: datetime
    file_name: str
    pod_name: str
    business_object: str
    workspace_name: str
