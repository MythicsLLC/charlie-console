"""Workspaces: a pod paired with part of the HDL catalog.

Only administrators create, change or delete them. Analysts list and open the
ones they are members of. Changing the structure detaches rules from any
component that leaves it; cloning copies rule attachments for the components
the clone keeps.

A workspace also takes its own copy of each component's attributes as the
component joins it (a0034) - from the library's template, or, for a clone,
from the workspace it was cloned from, which is what makes a clone another
one of that workspace rather than a fresh one with its rules. The library
stops moving it from there on: `POST .../attributes/sync` moves it, and says
what changed first.

So there are five moments when a workspace takes its structure from the
library, and no others: it is created, a component is added to it, a
component is removed from it, it is cloned (from the workspace it clones,
which took its own from the library), and somebody syncs a component. A
component that is removed lets go of everything this workspace held for it
(`wipe.component_left`), which is what makes adding it again the fresh copy
that list promises rather than the shape it had the last time it was here.
"""

from collections.abc import Collection
from dataclasses import dataclass

from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, IdentityDb, StaffUser
from charlie.models import (
    CatalogComponent,
    ComponentProgress,
    ComponentTemplate,
    Pod,
    Role,
    User,
    Workspace,
    WorkspaceComponent,
    WorkspaceMember,
    WorkspaceRule,
)
from charlie.schemas.core import (
    WorkspaceIn,
    WorkspaceOut,
    WorkspacePatch,
    WorkspaceSaved,
    WorkspaceStorage,
)
from charlie.services import audit, built_ins, registry, staging, transform, wipe
from charlie.services.access import require_workspace, workspaces_query
from charlie.services.queries import count_by

router = APIRouter(prefix="/api/workspaces", tags=["workspaces"])


def _storage(db: Session, workspace: Workspace) -> WorkspaceStorage:
    """What the workspace holds: counted from the link rows, not by asking the
    database for its tables, so listing workspaces stays one query's work."""
    staged = [c for c in workspace.components if c.table_name]
    return WorkspaceStorage(
        schema_name=staging.schema_of(workspace.id),
        tables=len(staged),
        rows=sum(c.staged_rows for c in staged),
    )


def _out(db: Session, workspace: Workspace, *, admin: bool = False) -> WorkspaceOut:
    by_component = count_by(
        db,
        select(WorkspaceRule.component_id, func.count())
        .where(WorkspaceRule.workspace_id == workspace.id)
        .group_by(WorkspaceRule.component_id),
    )
    return WorkspaceOut(
        id=workspace.id,
        name=workspace.name,
        pod_id=workspace.pod_id,
        component_ids=sorted(c.component_id for c in workspace.components),
        member_ids=sorted(m.user_id for m in workspace.members),
        rule_count=sum(by_component.values()),
        rules_by_component=dict(by_component),
        date_format=workspace.date_format,
        created_at=workspace.created_at,
        storage=_storage(db, workspace) if admin else None,
    )


def _snapshot(workspace: Workspace) -> dict[str, object]:
    return {
        "name": workspace.name,
        "podId": workspace.pod_id,
        "components": sorted(c.component_id for c in workspace.components),
        "members": sorted(m.user_id for m in workspace.members),
    }


def _check_pod(db: Session, pod_id: int) -> None:
    if db.get(Pod, pod_id) is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That pod does not exist")


@dataclass(frozen=True)
class Chosen:
    """The components a request asked for, sorted by whether a workspace can
    take them: the ids it takes, and the names of the ones it skipped."""

    taken: list[int]
    skipped: list[str]


def _no_template(names: list[str]) -> str:
    """Why a component was skipped, in the words the HDL Library uses."""
    listed = ", ".join(names)
    has = "has" if len(names) == 1 else "have"
    return (
        f"{listed} {has} no template in the HDL Library. A component's attributes come from its "
        "template, so until the .dat file is in there is nothing for a workspace to load."
    )


def _check_components(db: Session, ids: list[int], *, already: Collection[int] = ()) -> Chosen:
    """The components of this structure, with the ones that are not ready for
    a workspace left out of it.

    A component is ready once its golden template is in the library: the
    template is where its attributes come from, so without one the workspace
    would take a component with no columns, nothing to transform and a
    journey step that cannot be worked. The HDL Library already says as much
    on every component that lacks one; this is the same sentence at the two
    moments a component joins a workspace.

    It is skipped rather than refused, so choosing twelve components and
    forgetting a template for one of them creates the workspace with eleven
    and says which one is missing - the caller is told, and the work is not
    thrown away. Where that leaves nothing at all there is no workspace to
    make, and it is an error.

    `already` is what the workspace carries today, and is always kept: a
    template removed from the library afterwards does not evict a component
    that is already loading here, with rows staged against it. Taking it out
    is a thing somebody does on purpose (`wipe.component_left`).
    """
    wanted = sorted(set(ids))
    if not wanted:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Select at least one HDL component")
    found = {
        c.id: c for c in db.scalars(select(CatalogComponent).where(CatalogComponent.id.in_(wanted)))
    }
    if set(found) != set(wanted):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Some components are not in the catalog")
    ready = set(
        db.scalars(
            select(ComponentTemplate.component_id).where(ComponentTemplate.component_id.in_(wanted))
        )
    ) | set(already)
    taken = [c for c in wanted if c in ready]
    skipped = [found[c].name for c in wanted if c not in ready]
    if not taken:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Nothing could be added. {_no_template(skipped)}",
        )
    return Chosen(taken, skipped)


def _check_members(identity_db: Session, ids: list[int]) -> list[int]:
    """Members must be active analysts. Administrators already reach everything."""
    wanted = sorted(set(ids))
    if not wanted:
        return []
    analysts = set(
        identity_db.scalars(
            select(User.id).where(User.id.in_(wanted), User.role == Role.analyst, User.active)
        )
    )
    if analysts != set(wanted):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Members must be active analyst accounts")
    return wanted


def _check_name(db: Session, name: str, exclude: int | None = None) -> None:
    clash = db.scalar(select(Workspace).where(Workspace.name == name))
    if clash and clash.id != exclude:
        raise HTTPException(status.HTTP_409_CONFLICT, f"A workspace called {name} already exists")


@router.get("")
def list_workspaces(db: Db, user: StaffUser) -> list[WorkspaceOut]:
    admin = user.role == Role.admin
    return [_out(db, w, admin=admin) for w in db.scalars(workspaces_query(user))]


@router.get("/{workspace_id}")
def get_workspace(workspace_id: int, db: Db, user: StaffUser) -> WorkspaceOut:
    return _out(db, require_workspace(db, user, workspace_id), admin=user.role == Role.admin)


@router.post("", status_code=status.HTTP_201_CREATED)
def create_workspace(
    body: WorkspaceIn, db: Db, identity_db: IdentityDb, user: AdminUser, request: Request
) -> WorkspaceSaved:
    _check_name(db, body.name)
    _check_pod(db, body.pod_id)
    chosen = _check_components(db, body.component_ids)
    components = chosen.taken
    members = _check_members(identity_db, body.member_ids)
    source = require_workspace(db, user, body.clone_from) if body.clone_from else None

    workspace = Workspace(name=body.name, pod_id=body.pod_id, created_by=user.id)
    workspace.components = [WorkspaceComponent(component_id=c) for c in components]
    workspace.members = [WorkspaceMember(user_id=m) for m in members]
    db.add(workspace)
    db.flush()

    # Its own copy of what each component loads, taken now: from the
    # workspace it is a clone of where there is one, so an attribute somebody
    # turned off there is off here, and from the library otherwise.
    for component_id in components:
        registry.adopt(db, workspace.id, component_id, clone_of=source.id if source else None)

    copied = 0
    if source is not None:
        kept = set(components)
        for attachment in source.rules:
            if attachment.component_id in kept:
                db.add(
                    WorkspaceRule(
                        workspace_id=workspace.id,
                        rule_id=attachment.rule_id,
                        component_id=attachment.component_id,
                        active=attachment.active,
                        added_by=user.username,
                    )
                )
                copied += 1
        db.flush()

    # And the built-ins each component is validated by
    # (`charlie.services.built_ins`). After the clone, not before it: a
    # clone carries the source's own copy of these, and giving them first
    # would be the same attachment twice - which is the same primary key.
    # Given afterwards it fills what the source had not got, and a clone
    # that had them keeps the state it was cloned in, turned off included.
    for component_id in components:
        built_ins.give(db, workspace.id, component_id, by=user.username)

    audit.record(
        db,
        user,
        "clone" if source else "create",
        "workspace",
        workspace.id,
        after={
            **_snapshot(workspace),
            **({"clonedFrom": source.id} if source else {}),
            # What it was asked for and did not take, so the trail says why a
            # workspace carries eleven of the twelve somebody chose.
            **({"skipped": chosen.skipped} if chosen.skipped else {}),
        },
        request=request,
    )
    db.refresh(workspace)
    return WorkspaceSaved(
        **_out(db, workspace).model_dump(),
        copied_rules=copied,
        skipped_components=chosen.skipped,
    )


@router.patch("/{workspace_id}")
def update_workspace(
    workspace_id: int,
    body: WorkspacePatch,
    db: Db,
    identity_db: IdentityDb,
    user: AdminUser,
    request: Request,
) -> WorkspaceSaved:
    workspace = require_workspace(db, user, workspace_id)
    before = _snapshot(workspace)
    dropped = 0
    # What each component that left took with it, by component: the audit
    # trail says so, and the caller is told how many rows went.
    left: dict[int, wipe.Left] = {}
    # Components the structure asked for and did not get, for the same reason
    # as when a workspace is created: no template in the library.
    skipped: list[str] = []
    if body.name is not None:
        _check_name(db, body.name, exclude=workspace.id)
        workspace.name = body.name
    if body.pod_id is not None:
        _check_pod(db, body.pod_id)
        workspace.pod_id = body.pod_id
    if body.date_format is not None and body.date_format != workspace.date_format:
        if body.date_format and body.date_format not in transform.DATE_PATTERNS:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                f"{body.date_format} is not a date format this console reads.",
            )
        workspace.date_format = body.date_format
        # What was transformed was read the other way round, so it no longer
        # stands: the rows stay where they are and stop counting as a
        # transform, which sends each component back through Transform before
        # it can be validated again. The same promise mapping a flexfield
        # makes, for the same reason - the staged values mean something else
        # now (`routers/journey.set_flexfields`).
        for link in workspace.components:
            staging.unstamp(db, workspace.id, link.component_id)
            progress = db.get(ComponentProgress, (workspace.id, link.component_id))
            if progress is not None:
                progress.transformed_at, progress.transformed_by = None, ""
                progress.validated_at = None
                progress.dat_reviewed_at, progress.dat_reviewed_by = None, ""
    if body.component_ids is not None:
        current = {c.component_id: c for c in workspace.components}
        # What it already carries is kept whatever the library says about it
        # now; a component joining has to be ready, the way it has to be when
        # a workspace is created.
        chosen = _check_components(db, body.component_ids, already=current)
        components, skipped = chosen.taken, chosen.skipped
        keep = set(components)
        # A component that leaves takes everything this workspace held for it
        # with it: its staged rows and the table they are in, its copy of the
        # attributes naming that table's columns, and where it stood in the
        # journey. Done before the link row goes, because the link is what
        # names the table - and it is what makes joining again a fresh copy
        # of the library's template rather than the shape it had before.
        for component_id in current:
            if component_id not in keep:
                gone = wipe.component_left(db, workspace.id, component_id)
                left[component_id] = gone
        workspace.components = [
            current.get(c) or WorkspaceComponent(component_id=c) for c in components
        ]
        db.flush()
        # A component that has just joined takes the library's attributes as
        # they stand today. One that was already here keeps its own, however
        # far the library has moved since.
        for component_id in components:
            if component_id not in current:
                registry.adopt(db, workspace.id, component_id)
                built_ins.give(db, workspace.id, component_id, by=user.username)
        # Rules on a component that left go with it, not left dangling.
        for attachment in list(workspace.rules):
            if attachment.component_id not in keep:
                workspace.rules.remove(attachment)
                dropped += 1
    if body.member_ids is not None:
        members = _check_members(identity_db, body.member_ids)
        current_members = {m.user_id: m for m in workspace.members}
        workspace.members = [current_members.get(m) or WorkspaceMember(user_id=m) for m in members]
    db.flush()
    audit.record(
        db,
        user,
        "update",
        "workspace",
        workspace.id,
        before=before,
        after={
            **_snapshot(workspace),
            # Removing a component destroys what this workspace had for it,
            # so the trail says what, and not only that the structure moved.
            **(
                {"componentsLeft": {str(c): gone.as_json() for c, gone in left.items()}}
                if left
                else {}
            ),
            **({"skipped": skipped} if skipped else {}),
        },
        request=request,
    )
    db.refresh(workspace)
    return WorkspaceSaved(
        **_out(db, workspace).model_dump(),
        dropped_rules=dropped,
        removed_components=len(left),
        dropped_rows=sum(gone.staged_rows for gone in left.values()),
        skipped_components=skipped,
    )


@router.delete("/{workspace_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_workspace(workspace_id: int, db: Db, user: AdminUser, request: Request) -> None:
    workspace = require_workspace(db, user, workspace_id)
    audit.record(
        db, user, "delete", "workspace", workspace.id, before=_snapshot(workspace), request=request
    )
    # Library rules outlive the workspace; only its attachments go. Its
    # staged customer rows do not: the schema holding them goes with it, in
    # the same transaction, and `charlie.maintenance` sweeps any a crash
    # between the two leaves behind.
    staging.drop_schema(db, workspace.id)
    db.delete(workspace)
