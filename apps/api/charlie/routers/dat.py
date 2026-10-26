"""The business-object .dat (Phase 4.2): generate one from the validated
components, keep it, and serve exactly those bytes. Anyone who can work in
the workspace may generate; a push (4.3) sends a stored file, never a rebuilt
one, so what was reviewed is what loads.

A record its validation rejected is left out of the file
(`charlie.services.dat_files.excluded_lines`) and the rest of the component
loads without it; each component's entry records how many it left out. A
component with nothing left is left out of the file itself rather than
written as a METADATA line with no records under it.
"""

from fastapi import APIRouter, HTTPException, Request, Response, status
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
from charlie.services import audit, dat_files, files, staging
from charlie.services import dat as builder
from charlie.services import transform as tx
from charlie.services.access import require_workspace

router = APIRouter(
    prefix="/api/workspaces/{workspace_id}/business-objects/{bo_id}/dat", tags=["dat"]
)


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


def _taking_part(
    workspace: Workspace, components: list[CatalogComponent]
) -> tuple[list[CatalogComponent], list[CatalogComponent]]:
    """The components chosen for this business object's output, and the ones
    left out of it at the business object."""
    chosen = {c.component_id: c for c in workspace.components}
    taking = [c for c in components if chosen[c.id].included]
    return taking, [c for c in components if not chosen[c.id].included]


def _ready(progress: ComponentProgress | None) -> bool:
    return bool(progress and progress.validated_at and progress.transformed_key)


def _out(db: Session, row: DatFile) -> DatFileOut:
    out = DatFileOut.model_validate(row)
    out.stale_components = dat_files.stale_components(db, row)
    out.out_of_date = bool(out.stale_components)
    return out


@router.post("", status_code=status.HTTP_201_CREATED)
def generate(
    workspace_id: int, bo_id: int, db: Db, user: StaffUser, request: Request
) -> DatFileOut:
    workspace = require_workspace(db, user, workspace_id)
    bo, all_components = _business_object(db, workspace, bo_id)
    # Only what was chosen for this file. A component left out is not waiting
    # on anything, so it is not asked about below and is recorded as left out
    # rather than as unvalidated.
    components, left_at_bo = _taking_part(workspace, all_components)
    if not components:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"No component of {bo.name} is included in this file. Choose at least one.",
        )
    progress = dat_files.progress_of(db, workspace.id, [c.id for c in components])

    missing = [c.name for c in components if c.mandatory and not _ready(progress.get(c.id))]
    if missing:
        # The second sentence is the way out people miss. Mandatory is the
        # catalog's word about the object, not about this load, and a
        # component left out at the business object is not asked about above.
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Validate the mandatory components first: {', '.join(missing)}. "
            "A component this load does not carry can be left out of the file instead.",
        )
    included = [c for c in components if _ready(progress.get(c.id))]
    if not included:
        raise HTTPException(status.HTTP_409_CONFLICT, f"Validate a component of {bo.name} first")

    parts = []
    left_out: dict[int, int] = {}
    emptied: list[CatalogComponent] = []
    for c in included:
        # The rows that were validated, from the workspace's own table, so the
        # file the pod is given holds the records the console checked - less
        # the ones its validation rejected.
        skip = dat_files.excluded_lines(db, workspace.id, c.id)
        left_out[c.id] = len(skip)
        headers, rows = staging.read(db, workspace.id, c, skip=skip)
        if not rows:
            # Every record was rejected. A METADATA line with nothing under
            # it is not a load, and HDL would be given a component to do
            # nothing about; the file says it was left out and why instead.
            emptied.append(c)
            continue
        shape = tx.dat_shape(c.name, list(progress[c.id].source_keys))
        parts.append(builder.Part(c.id, c.name, c.parent_id, c.position, headers, rows, shape))
    if not parts:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"Every record of {bo.name} was rejected by its validation, so there is nothing "
            "to load. Open a component's Validate step to see what flagged them.",
        )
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
            {
                "id": p.component_id,
                "name": p.name,
                "rows": len(p.rows),
                "excluded": left_out.get(p.component_id, 0),
            }
            for p in built.order
        ],
        skipped=[
            *(
                {"id": c.id, "name": c.name, "reason": "not validated"}
                for c in components
                if c not in included
            ),
            *({"id": c.id, "name": c.name, "reason": "every record was rejected"} for c in emptied),
            *({"id": c.id, "name": c.name, "reason": "left out of this file"} for c in left_at_bo),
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
            "excluded": sum(left_out.values()),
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
    row = dat_files.latest(db, workspace.id, bo_id)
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
