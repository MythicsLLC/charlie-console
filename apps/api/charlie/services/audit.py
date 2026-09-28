"""The append-only audit trail (plan §6): who changed what, and when.

Record inside the same transaction as the change, so an event exists if and
only if the change committed. Never log row contents of customer data.
"""

from typing import Any

from fastapi import Request
from sqlalchemy.orm import Session

from charlie.auth.directory import Account
from charlie.models import AuditEvent


def record(
    db: Session,
    actor: Account | None,
    action: str,
    entity: str,
    entity_id: object = "",
    *,
    before: dict[str, Any] | None = None,
    after: dict[str, Any] | None = None,
    request: Request | None = None,
) -> None:
    db.add(
        AuditEvent(
            actor_id=actor.id if actor else None,
            actor_name=actor.username if actor else "system",
            action=action,
            entity=entity,
            entity_id=str(entity_id),
            before=before,
            after=after,
            ip=(request.client.host if request and request.client else ""),
        )
    )
