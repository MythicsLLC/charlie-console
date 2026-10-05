"""The customer dashboard and the activity trail (Phase 5)."""

from datetime import datetime
from typing import Any

from charlie.models import PodEnv
from charlie.schemas import ApiModel
from charlie.schemas.uploads import UploadOut


class DashboardPod(ApiModel):
    """A pod as a customer may see it: no URL, account or credentials."""

    id: int
    name: str
    customer: str
    env: PodEnv
    pushes: int
    succeeded: int
    with_errors: int
    failed: int
    running: int
    last_push_at: datetime | None


class DashboardOut(ApiModel):
    pods: list[DashboardPod]
    uploads: list[UploadOut]


class AuditEventOut(ApiModel):
    id: int
    at: datetime
    actor_name: str
    action: str
    entity: str
    entity_id: str
    before: dict[str, Any] | None
    after: dict[str, Any] | None
    ip: str
