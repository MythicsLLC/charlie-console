"""Uploads (pushes to a pod) and the calls made to pods (Phase 4.3)."""

from datetime import datetime
from typing import Literal

from charlie.schemas import ApiModel

# What a push asks Oracle to do with the file, in HDL's own spelling
# (`charlie.models.UploadAction`). Import only stops at the pod's staging
# tables; loading it afterwards is POST /api/uploads/{id}/load.
FileAction = Literal["IMPORT_AND_LOAD", "IMPORT_ONLY"]


class UploadIn(ApiModel):
    workspace_id: int
    business_object_id: int
    # Absent means load it, which is what every push did before the console
    # offered the choice: an older client keeps working.
    file_action: FileAction = "IMPORT_AND_LOAD"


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
    # What Oracle was asked to do with the file, and whether the console may
    # offer to load a data set that was only imported.
    file_action: FileAction
    can_load: bool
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
    """One row of the Logs page. The answer's size and type travel with the
    row; the answer itself is asked for a row at a time (`ApiCallBodyOut`),
    because a thousand rows holding a quarter of a megabyte each is not a
    page anybody wants to load."""

    id: int
    upload_id: int
    method: str
    path: str
    status: int | None
    summary: str
    response_bytes: int
    content_type: str
    has_response: bool
    latency_ms: int
    at: datetime
    file_name: str
    pod_name: str
    business_object: str
    workspace_name: str


class ApiCallBodyOut(ApiModel):
    """What one call's answer was, whole as it was kept.

    `cut` is an answer longer than `hdl.RESPONSE_LIMIT`: `text` is its first
    characters and `size` is how many there were. `wiped` is an answer that
    was kept and has since been taken out with the customer's records, which
    is a different thing from a call that never had one.
    """

    id: int
    text: str
    size: int
    content_type: str
    cut: bool
    wiped: bool
