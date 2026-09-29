"""The business-object .dat (Phase 4.2): generate one from the validated
components, keep it, and serve exactly those bytes. Anyone who can work in
the workspace may generate; a push (4.3) sends a stored file, never a rebuilt
one, so what was reviewed is what loads.
"""

from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Request, Response, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth.deps import Db, StaffUser
from charlie.models import (
    CatalogBusinessObject,
    CatalogComponent,
    ComponentProgress,
    DatFile,
    Workspace,
)
from charlie.schemas.journey import DatFileOut
from charlie.services import audit, files
from charlie.services import dat as builder
from charlie.services import transform as tx
from charlie.services.access import require_workspace

router = APIRouter(
    prefix="/api/workspaces/{workspace_id}/business-objects/{bo_id}/dat", tags=["dat"]
)


def _aware(moment: datetime | None) -> datetime | None:
    """SQLite hands timestamps back without their zone; they were stored in UTC."""
    if moment is None or moment.tzinfo is not None:
        return moment
    return moment.replace(tzinfo=UTC)


def _business_object(
    db: Session, workspace: Workspace, bo_id: int
) -> tuple[CatalogBusinessObject, list[CatalogComponent]]:
    in_workspace = {c.component_id for c in workspace.components}
    bo = db.get(CatalogBusinessObject, bo_id)
    components = [c for c in (bo.components if bo else []) if c.id in in_workspace]
    if bo is None or not components:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "That business object is not in this workspace"
        )
    return bo, components


def _progress(db: Session, workspace_id: int, ids: list[int]) -> dict[int, ComponentProgress]:
    rows = db.scalars(
        select(ComponentProgress).where(
            ComponentProgress.workspace_id == workspace_id,
            ComponentProgress.component_id.in_(ids),
        )
    )
    return {p.component_id: p for p in rows}


def _ready(progress: ComponentProgress | None) -> bool:
    return bool(progress and progress.validated_at and progress.transformed_key)


def _out(db: Session, row: DatFile) -> DatFileOut:
    out = DatFileOut.model_validate(row)
    built_at = _aware(row.created_at) or datetime.now(UTC)
    progress = _progress(db, row.workspace_id, [c["id"] for c in row.components])
    stale = []
    for component in row.components:
        p = progress.get(component["id"])
        validated, transformed = (
            _aware(p.validated_at if p else None),
            _aware(p.transformed_at if p else None),
        )
        if validated is None or validated > built_at or (transformed and transformed > built_at):
            stale.append(component["name"])
    out.out_of_date, out.stale_components = bool(stale), stale
    return out


def _latest(db: Session, workspace_id: int, bo_id: int) -> DatFile | None:
    return db.scalar(
        select(DatFile)
        .where(DatFile.workspace_id == workspace_id, DatFile.business_object_id == bo_id)
        .order_by(DatFile.created_at.desc(), DatFile.id.desc())
        .limit(1)
    )


@router.post("", status_code=status.HTTP_201_CREATED)
def generate(
    workspace_id: int, bo_id: int, db: Db, user: StaffUser, request: Request
) -> DatFileOut:
    workspace = require_workspace(db, user, workspace_id)
    bo, components = _business_object(db, workspace, bo_id)
    progress = _progress(db, workspace.id, [c.id for c in components])

    missing = [c.name for c in components if c.mandatory and not _ready(progress.get(c.id))]
    if missing:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Validate the mandatory components first: {', '.join(missing)}",
        )
    included = [c for c in components if _ready(progress.get(c.id))]
    if not included:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Validate a component of {bo.name} first")

    parts = []
    for c in included:
        headers, rows = tx.rows_from_xlsx(
            files.path_of(progress[c.id].transformed_key).read_bytes()
        )
        parts.append(builder.Part(c.id, c.name, c.parent_id, c.position, headers, rows))
    built = builder.build(parts)
    stored = files.save_bytes(built.data, f"workspaces/{workspace.id}/dat", ".dat")

    row = DatFile(
        workspace_id=workspace.id,
        business_object_id=bo.id,
        file_name=f"{bo.name.replace(' ', '')}.dat",
        file_key=stored.key,
        size=stored.size,
        sha256=built.sha256,
        records=built.records,
        components=[
            {"id": p.component_id, "name": p.name, "rows": len(p.rows)} for p in built.order
        ],
        skipped=[
            {"id": c.id, "name": c.name, "reason": "not validated"}
            for c in components
            if c not in included
        ],
        created_by=user.username,
    )
    db.add(row)
    db.flush()
    audit.record(
        db,
        user,
        "generate dat",
        "business object",
        f"{workspace.id}/{bo.id}",
        after={
            "file": row.file_name,
            "records": row.records,
            "sha256": row.sha256,
            "components": [c["name"] for c in row.components],
        },
        request=request,
    )
    return _out(db, row)


@router.get("")
def latest(workspace_id: int, bo_id: int, db: Db, user: StaffUser) -> DatFileOut | None:
    """The newest file, or null before the first Generate (a normal state that
    every business-object screen asks about, so not a 404)."""
    workspace = require_workspace(db, user, workspace_id)
    _business_object(db, workspace, bo_id)
    row = _latest(db, workspace.id, bo_id)
    return _out(db, row) if row else None


@router.get("/{file_id}/download")
def download(workspace_id: int, bo_id: int, file_id: int, db: Db, user: StaffUser) -> Response:
    workspace = require_workspace(db, user, workspace_id)
    row = db.get(DatFile, file_id)
    if row is None or row.workspace_id != workspace.id or row.business_object_id != bo_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No such .dat file")
    return Response(
        content=files.path_of(row.file_key).read_bytes(),
        media_type="text/plain; charset=utf-8",
        headers={
            "Content-Disposition": (
                f"attachment; filename=\"{row.file_name}\"; filename*=UTF-8''{row.file_name}"
            ),
            "ETag": f'"{row.sha256}"',
        },
    )
