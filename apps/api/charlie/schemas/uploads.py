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
