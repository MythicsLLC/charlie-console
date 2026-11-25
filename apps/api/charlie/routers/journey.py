"""The journey inside a workspace: Customer Data, attributes, source keys,
transform, rules and the .dat review. Everything here is scoped to a
workspace the caller can open; changing attributes or attaching rules is for
administrators, the rest is for anyone working in the workspace.
"""

from datetime import UTC, datetime
from typing import Annotated, Any
from urllib.parse import quote
from uuid import uuid4

from fastapi import APIRouter, File, HTTPException, Query, Request, Response, UploadFile, status
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.models import (
    CatalogBusinessObject,
    CatalogComponent,
    ComponentAttribute,
    ComponentProgress,
    CustomerWorkbook,
    Pod,
    PodTransformationFile,
    Rule,
    RuleScope,
    RuleStatus,
    Workspace,
    WorkspaceRule,
)
from charlie.models.base import utcnow
from charlie.schemas.journey import (
    ActionCodes,
    ActionColumns,
    AttachedRule,
    AttachRules,
    AttributeDriftOut,
    AttributeOut,
    AttributePatch,
    AttributeSyncOut,
    ComponentState,
    DatPreview,
    FlexfieldOut,
    FlexfieldsIn,
    FlexfieldsOut,
    IncludedIn,
    JourneyOut,
    LookupValue,
    LookupValuesOut,
    ProgressPatch,
    RuleToggle,
    SheetOut,
    SheetPreview,
    SourceKey,
    TransformationFileOut,
    TransformOut,
    WorkbookOut,
    WorkbookPreviewOut,
)
from charlie.services import (
    actions,
    audit,
    binds,
    customer_data,
    dat_files,
    failures,
    files,
    pod_attributes,
    registry,
    reports,
    rule_schema,
    staging,
    value_maps,
    wipe,
    workbook,
)
from charlie.services import transform as tx
from charlie.services.access import require_workspace

router = APIRouter(prefix="/api/workspaces/{workspace_id}", tags=["journey"])

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
PREVIEW_ROWS = 5
DAT_PREVIEW_LINES = 25


# ------------------------------------------------------------------ helpers
def _component(db: Session, workspace: Workspace, component_id: int) -> CatalogComponent:
    if component_id not in {c.component_id for c in workspace.components}:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That component is not in this workspace")
    component = db.get(CatalogComponent, component_id)
    if component is None:  # only if deleted mid-request; the FK normally guards it
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Component not found")
    return component


def _progress(db: Session, workspace_id: int, component_id: int) -> ComponentProgress:
    """One definition, shared with the worker: the two create the same row and
    used to race each other into a duplicate key (`customer_data`)."""
    return customer_data.ensure_progress(db, workspace_id, component_id)


def _current_workbook(db: Session, workspace_id: int, bo_id: int) -> CustomerWorkbook | None:
    return db.scalar(
        select(CustomerWorkbook).where(
            CustomerWorkbook.workspace_id == workspace_id,
            CustomerWorkbook.business_object_id == bo_id,
            CustomerWorkbook.current,
        )
    )


def _pick(own: bool | None, base: bool) -> bool:
    """A workspace override when there is one, else the catalog default."""
    return base if own is None else own


def _pod_facts(
    db: Session, workspace_id: int, component_id: int, names: list[str]
) -> dict[str, pod_attributes.Resolved]:
    """What the workspace's pod says about these attributes, or nothing.

    The pod is reached through the workspace, and the business object through
    the component, because that is how the two reports name an attribute:
    business object, component, attribute.
    """
    workspace = db.get(Workspace, workspace_id)
    component = db.get(CatalogComponent, component_id)
    if workspace is None or component is None:
        return {}
    bo = db.get(CatalogBusinessObject, component.business_object_id)
    return pod_attributes.resolve(
        db, workspace.pod_id, bo.name if bo else "", component.name, names
    )


def effective_attributes(db: Session, workspace_id: int, component_id: int) -> list[AttributeOut]:
    """How this workspace loads the component, and what its pod says about it.

    The workspace's own copy of the attributes (a0034), not the library's: a
    template replaced in the library does not move a workspace already loading
    against the old one. `registry.sync` moves it, when somebody asks for it.

    The pod's view never moves `data_type`, `required`, `key` or `included`:
    those are what a validation run stages (`routers/runs.py` builds its
    shapes from them), and a report must not quietly change how a load
    behaves. It fills the lookup and the transformation, which nothing but the
    grid reads, and is reported separately where it disagrees.
    """
    rows = registry.adopt(db, workspace_id, component_id)
    catalog = {
        a.id: a
        for a in db.scalars(
            select(ComponentAttribute).where(ComponentAttribute.component_id == component_id)
        )
    }
    facts = _pod_facts(db, workspace_id, component_id, [row.name for row in rows])
    out: list[AttributeOut] = []
    for row in rows:
        # The library's row, for the two things the workspace holds no copy
        # of: the lookup to show, and the id the grid addresses it by. None
        # for an attribute the library has dropped, which the row outlives.
        a = catalog.get(row.attribute_id or 0)
        pod = facts.get(row.name)
        # The pod's lookups where it has any, else the catalog's one value.
        lookups = pod.lookups if pod and pod.lookups else ([a.lookup] if a and a.lookup else [])
        source = pod.source if pod and pod.lookups else "catalog"
        out.append(
            AttributeOut(
                id=a.id if a else -row.id,
                name=row.name,
                # The row's own type, which for a flexfield is the slot's:
                # text, for every workspace. What this workspace reads into
                # it travels as `declared_type`, and only the transform acts
                # on it - put here, it would reach `registry.ensure` through
                # the wanted-list below and cost the flexfield its slot.
                data_type=row.data_type,
                required=row.required,
                key=row.key,
                # A removed attribute is not loaded whatever the row says: the
                # template it came from no longer lists it.
                included=row.included and row.removed_at is None,
                lookup=lookups[0] if lookups else "",
                lookups=lookups,
                lookup_source=source,
                # Generated from the type the loader will actually use, which
                # is this attribute's own: `services/transform` formats by the
                # data_type carried here (`transform.transform`, via
                # `run_transform` below), and the pod's view is reported
                # beside it rather than moving it. Generated and not stored,
                # so the cell cannot claim a transformation that never runs -
                # the catalog's text claims trimming that nothing does.
                transformation=tx.describe(row.data_type),
                instance_data_type=pod.data_type if pod else "",
                instance_data_types=pod.data_types if pod else [],
                data_type_ambiguous=pod.data_type_ambiguous if pod else False,
                instance_required=pod.required if pod else None,
                user_key_names=pod.user_key_names if pod else [],
                helper_text=pod.helper_text if pod else "",
                instance_loaded_at=pod.loaded_at if pod else None,
                # The workspace holds its own answer now, so this says what it
                # always meant: it differs from the one the library starts a
                # workspace at.
                overridden=a is not None
                and (row.required, row.key, row.included) != (a.required, a.key, a.included),
                column=row.column_name,
                flexfield=row.source != registry.CATALOG,
                source_column=row.source_column,
                declared_type=row.declared_type,
                removed=row.removed_at is not None,
            )
        )
    return out


def workspace_shapes(
    db: Session, workspace_id: int, component_id: int, attrs: list[AttributeOut] | None = None
) -> list[rule_schema.AttrShape]:
    """Every attribute this workspace loads, under the column it is really in.

    The column matters as much as the name. A flexfield is carried in one of
    the reserved slots - `flex1`, not a column named after it - and that is
    what a rule's SQL names, because that is what the table has. A schema
    built from names alone invents a column for the flexfield and leaves the
    slot anonymous, so nothing joins `flex1` to the name the customer calls
    it: a reason that names `{flex1}` has nothing to fill it from, and the
    workbook that goes back to the customer renders it as `?`.

    One function because this was three, each building the same schema from
    the same attributes: the validation run passed the registry's columns,
    the rule list and the failed-records workbook did not, and only the run
    was right.
    """
    rows = attrs if attrs is not None else effective_attributes(db, workspace_id, component_id)
    shapes = [
        rule_schema.AttrShape(a.name, a.data_type, a.required, a.key, a.column)
        for a in rows
        if a.included
    ]
    staged = {shape.name for shape in shapes}
    # A pod's own segment, with no catalog attribute behind it to be included
    # by: nothing in the template says to load it, and it is a column of the
    # table all the same, so a rule can read it.
    shapes += [
        rule_schema.AttrShape(row.name, row.data_type, False, False, row.column_name)
        for row in registry.live(db, workspace_id, component_id)
        if row.source == registry.POD and row.name not in staged
    ]
    return shapes


def _flexfield_counts(
    db: Session,
    workspace_id: int,
    components: dict[int, CatalogComponent],
    books: dict[int, CustomerWorkbook],
) -> dict[int, int]:
    """How many columns each component's sheet has that its template has not.

    This is what the Customer Data dialog offers a mapping for, so it has to
    be known for every component of a business object before anybody opens
    one. Counted from the sheet and the workspace's own copy of the template,
    which are both already in hand here.
    """
    out: dict[int, int] = {}
    for cid, component in components.items():
        book = books.get(component.business_object_id)
        sheet = workbook.match_sheet(component.name, book.sheets) if book else None
        if sheet:
            out[cid] = _extra_count(db, workspace_id, component, sheet)
    return out


def _extra_count(
    db: Session, workspace_id: int, component: CatalogComponent, sheet: dict[str, Any]
) -> int:
    """How many of a sheet's columns this component's template does not
    carry - the ones a flexfield mapping would be about."""
    carried = _carried(db, workspace_id, component)
    return sum(
        1
        for header in sheet.get("columns", [])
        if str(header) and workbook.exact(str(header)) not in carried
    )


def _active_rules(db: Session, workspace_id: int) -> dict[int, int]:
    rows = db.execute(
        select(WorkspaceRule.component_id)
        .join(Rule, Rule.id == WorkspaceRule.rule_id)
        .where(
            WorkspaceRule.workspace_id == workspace_id,
            WorkspaceRule.active,
            Rule.status == RuleStatus.approved,
        )
    )
    counts: dict[int, int] = {}
    for (component_id,) in rows:
        counts[component_id] = counts.get(component_id, 0) + 1
    return counts


def _sheet_for(book: CustomerWorkbook | None, component: CatalogComponent) -> SheetOut | None:
    if book is None:
        return None
    sheet = workbook.match_sheet(component.name, book.sheets)
    return SheetOut.model_validate(sheet) if sheet else None


def _workbook_out(book: CustomerWorkbook) -> WorkbookOut:
    return WorkbookOut(
        business_object_id=book.business_object_id,
        file_name=book.file_name,
        size=book.size,
        sheets=[SheetOut.model_validate(s) for s in book.sheets],
        uploaded_by=book.uploaded_by,
        uploaded_at=book.created_at,
        status=book.status,
    )


def _download(data: bytes, name: str, media_type: str) -> Response:
    return Response(
        content=data,
        media_type=media_type,
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )


# ------------------------------------------------------------- the journey
@router.get("/journey")
def journey(workspace_id: int, db: Db, user: StaffUser) -> JourneyOut:
    workspace = require_workspace(db, user, workspace_id)
    component_ids = [c.component_id for c in workspace.components]
    components = {
        c.id: c
        for c in db.scalars(select(CatalogComponent).where(CatalogComponent.id.in_(component_ids)))
    }
    books = {
        b.business_object_id: b
        for b in db.scalars(
            select(CustomerWorkbook).where(
                CustomerWorkbook.workspace_id == workspace.id, CustomerWorkbook.current
            )
        )
    }
    progress = {
        p.component_id: p
        for p in db.scalars(
            select(ComponentProgress).where(ComponentProgress.workspace_id == workspace.id)
        )
    }
    active = _active_rules(db, workspace.id)
    flexfields = _flexfield_counts(db, workspace.id, components, books)
    chosen = {c.component_id: c for c in workspace.components}
    states: list[ComponentState] = []
    for cid in sorted(component_ids):
        component = components[cid]
        p = progress.get(cid)
        states.append(
            ComponentState(
                component_id=cid,
                included=chosen[cid].included,
                sheet=_sheet_for(books.get(component.business_object_id), component),
                flexfields=flexfields.get(cid, 0),
                attributes_reviewed_by=p.attributes_reviewed_by if p else "",
                attributes_reviewed_at=p.attributes_reviewed_at if p else None,
                source_keys=[SourceKey.model_validate(k) for k in (p.source_keys if p else [])],
                action_columns=ActionColumns.model_validate(
                    actions.columns_dumped(actions.columns_of(p.action_columns if p else None))
                ),
                transformed_at=p.transformed_at if p else None,
                transformed_by=p.transformed_by if p else "",
                transformed_rows=p.transformed_rows if p else 0,
                transform_notes=list(p.transform_notes) if p else [],
                landed_rows=p.landed_rows if p else 0,
                landed_at=p.landed_at if p else None,
                land_notes=[str(n) for n in (p.land_notes if p else [])],
                oracle_fetched_at=p.oracle_fetched_at if p else None,
                validated_at=p.validated_at if p else None,
                dat_reviewed_by=p.dat_reviewed_by if p else "",
                dat_reviewed_at=p.dat_reviewed_at if p else None,
                active_rules=active.get(cid, 0),
            )
        )
    return JourneyOut(
        workspace_id=workspace.id,
        action_codes=ActionCodes.model_validate(actions.of(workspace.action_codes)),
        workbooks=[_workbook_out(b) for b in books.values()],
        components=states,
    )


@router.patch("/components/{component_id}/progress")
def update_progress(
    workspace_id: int,
    component_id: int,
    body: ProgressPatch,
    db: Db,
    user: StaffUser,
    request: Request,
) -> JourneyOut:
    workspace = require_workspace(db, user, workspace_id)
    _component(db, workspace, component_id)
    row = _progress(db, workspace.id, component_id)
    now = datetime.now(UTC)
    if body.attributes_reviewed is not None:
        row.attributes_reviewed_at = now if body.attributes_reviewed else None
        row.attributes_reviewed_by = user.username if body.attributes_reviewed else ""
    if body.dat_reviewed is not None:
        row.dat_reviewed_at = now if body.dat_reviewed else None
        row.dat_reviewed_by = user.username if body.dat_reviewed else ""
    if body.source_keys is not None:
        row.source_keys = [k.model_dump() for k in body.source_keys]
        # The transformed file was built from the old keys.
        _clear_transform(db, row)
    if body.action_columns is not None:
        chosen = actions.columns_dumped(actions.columns_of(body.action_columns.model_dump()))
        # Unchanged is nothing done: the dialog sends both halves of its
        # answer whenever either is touched, and clearing a transform the
        # column choice did not move is work for nothing.
        if chosen != actions.columns_dumped(actions.columns_of(row.action_columns)):
            row.action_columns = chosen
            # What {Iterator} counted in the transformed file was read from
            # the old column.
            if _counts(row):
                _clear_transform(db, row)
    audit.record(
        db,
        user,
        "progress",
        "component",
        f"{workspace.id}/{component_id}",
        after=body.model_dump(exclude_none=True, by_alias=True),
        request=request,
    )
    db.flush()
    return journey(workspace.id, db, user)


def _clear_transform(db: Session, row: ComponentProgress) -> None:
    """The transform no longer stands for the data, but the data stands.

    The source keys changed, so the rows have to be built again from the ones
    that landed. They are not the customer's problem and the customer has
    sent nothing new, so they stay in the table, unstamped: neither
    validatable nor shippable, because both ask whether a transform stamped
    them, and both get no for an answer.

    Taking rows out of the database happens on two events and no others
    (`charlie.services.wipe`); this is not one of them.
    """
    wipe.forget_transform(db, row)
    staging.unstamp(db, row.workspace_id, row.component_id)


def _counts(row: ComponentProgress) -> bool:
    """Whether any source key of this component is built from {Iterator}.

    What the action codes change is what {Iterator} fills, so a component
    whose keys never name it transforms to exactly the same rows either way,
    and sending it back through Transform would be a chore nobody asked for.
    """
    return any("{Iterator}" in str(k.get("value", "")) for k in row.source_keys)


@router.put("/action-codes")
def set_action_codes(
    workspace_id: int, body: ActionCodes, db: Db, user: StaffUser, request: Request
) -> JourneyOut:
    """What this customer calls a rehire, a global transfer and a change of
    legal employer - and a hire or an assignment change, for a workspace
    that answered those while they were still asked for.

    The workspace's, because one extract is written by one legacy system: a
    hire is the same word on the Worker tab and on the Assignment tab, and
    typing it once per component is four chances to type it differently.
    Where each component reads them is its own answer, kept beside its
    source keys (`ProgressPatch.action_columns`).

    Sent whole: the five events are one answer, and every box emptied is
    "this customer has none of them".
    """
    workspace = require_workspace(db, user, workspace_id)
    # Cleaned the same way wherever codes arrive from: trimmed, blanks
    # dropped, one of a code named twice (`services/actions.codes`).
    codes = actions.of(body.model_dump())
    if codes != actions.of(workspace.action_codes):
        workspace.action_codes = codes
        # Every component that counts by them was transformed under the old
        # answer; one whose keys never name {Iterator} fills exactly as
        # before and is left alone.
        for link in workspace.components:
            row = db.get(ComponentProgress, (workspace.id, link.component_id))
            if row is not None and _counts(row):
                _clear_transform(db, row)
        audit.record(
            db,
            user,
            "action-codes",
            "workspace",
            str(workspace.id),
            after=codes,
            request=request,
        )
    db.flush()
    return journey(workspace.id, db, user)


# ------------------------------------------------------------- attributes
@router.get("/components/{component_id}/attributes")
def attributes(workspace_id: int, component_id: int, db: Db, user: StaffUser) -> list[AttributeOut]:
    """How this workspace loads the component, attribute by attribute, each
    with the column of its staging table that holds it."""
    workspace = require_workspace(db, user, workspace_id)
    _component(db, workspace, component_id)
    return effective_attributes(db, workspace.id, component_id)


@router.get("/components/{component_id}/attributes/drift")
def attribute_drift(
    workspace_id: int, component_id: int, db: Db, user: StaffUser
) -> AttributeDriftOut:
    """What syncing with the library's template would change here.

    Asked by the Attributes step every time it opens, so an analyst learns
    that the template moved from the console rather than from a load that
    came back wrong.
    """
    workspace = require_workspace(db, user, workspace_id)
    _component(db, workspace, component_id)
    registry.adopt(db, workspace.id, component_id)
    found = registry.drift(db, workspace.id, component_id)
    return AttributeDriftOut(added=found.added, removed=found.removed, retyped=found.retyped)


@router.post("/components/{component_id}/attributes/sync")
def sync_attributes(
    workspace_id: int, component_id: int, db: Db, admin: AdminUser, request: Request
) -> AttributeSyncOut:
    """Bring this workspace's attributes up to the library's template.

    What the template adds is added; what it no longer lists stops being
    loaded and keeps its column, because the staged rows still hold values in
    it. Every decision this workspace made about an attribute both of them
    carry is kept - that is what the copy is for.

    The shape has changed, so what was transformed under the old one no
    longer stands: the rows stay where they are and stop counting as a
    transform (`staging.unstamp`), which sends the component back through
    Transform before it can be validated again.
    """
    workspace = require_workspace(db, admin, workspace_id)
    component = _component(db, workspace, component_id)
    registry.adopt(db, workspace.id, component_id)
    found = registry.sync(db, workspace.id, component_id)
    staged = 0
    if found.any:
        staged = staging.count(db, workspace.id, component) or 0
        staging.unstamp(db, workspace.id, component_id)
        progress = db.get(ComponentProgress, (workspace.id, component_id))
        if progress is not None:
            progress.transformed_at, progress.transformed_by = None, ""
            progress.validated_at = None
            progress.dat_reviewed_at, progress.dat_reviewed_by = None, ""
        audit.record(
            db,
            admin,
            "sync attributes",
            "component",
            f"{workspace.id}/{component_id}",
            after={
                "added": found.added,
                "removed": found.removed,
                "retyped": found.retyped,
                "stale": staged,
            },
            request=request,
        )
    db.flush()
    return AttributeSyncOut(
        added=found.added,
        removed=found.removed,
        retyped=found.retyped,
        stale_rows=staged,
        attributes=effective_attributes(db, workspace.id, component_id),
    )


@router.get("/components/{component_id}/attributes/{attribute_id}/lookup-values")
def lookup_values(
    workspace_id: int,
    component_id: int,
    attribute_id: int,
    db: Db,
    user: StaffUser,
    code_name: Annotated[str, Query(alias="codeName", max_length=120)] = "",
    q: Annotated[str, Query(max_length=120)] = "",
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(alias="pageSize", ge=1, le=200)] = 50,
) -> LookupValuesOut:
    """The values behind an attribute's lookup, for the grid's popup.

    Reached through the workspace rather than the pod: the workspace knows
    which pod it loads, and an analyst who may open it should not also need
    permission on the pod to read a lookup.
    """
    workspace = require_workspace(db, user, workspace_id)
    _component(db, workspace, component_id)
    attribute = db.get(ComponentAttribute, attribute_id)
    if attribute is None or attribute.component_id != component_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That attribute is not in this component")
    found = pod_attributes.values(
        db, workspace.pod_id, attribute.name, code_name, q, page, page_size
    )
    facts = _pod_facts(db, workspace_id, component_id, [attribute.name]).get(attribute.name)
    pod = db.get(Pod, workspace.pod_id)
    return LookupValuesOut(
        values=[LookupValue(**row) for row in found.rows],
        total=found.total,
        page=page,
        page_size=page_size,
        lookups=facts.lookups if facts else ([attribute.lookup] if attribute.lookup else []),
        pod_name=pod.name if pod else "",
        loaded_at=found.loaded_at,
    )


@router.patch("/components/{component_id}/attributes/{attribute_id}")
def set_attribute(
    workspace_id: int,
    component_id: int,
    attribute_id: int,
    body: AttributePatch,
    db: Db,
    admin: AdminUser,
    request: Request,
) -> list[AttributeOut]:
    """How this workspace loads one attribute.

    Written on the workspace's own row (a0034), not as an override of the
    library's: the library sets where a workspace starts and this is where it
    stands. The id is the library's where it still carries the attribute, and
    the row's own, negated, where it does not - which is what the grid was
    given to address a column with no catalog attribute behind it.
    """
    workspace = require_workspace(db, admin, workspace_id)
    _component(db, workspace, component_id)
    rows = registry.adopt(db, workspace.id, component_id)
    row = next(
        (r for r in rows if (r.attribute_id == attribute_id or -r.id == attribute_id)),
        None,
    )
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Attribute not found")
    if row.removed_at is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{row.name} is no longer in the library's template for this component, "
            "so it is not loaded. Its column is kept for the rows already staged in it.",
        )
    setattr(row, body.field, body.value)
    audit.record(
        db,
        admin,
        "set attribute",
        "workspace",
        workspace.id,
        after={"attribute": row.name, body.field: body.value},
        request=request,
    )
    db.flush()
    return effective_attributes(db, workspace.id, component_id)


# ------------------------------------------------------------- flexfields
# A flexfield is a column the customer's workbook has that the golden
# template does not. The template is the HDL shape - its METADATA line is
# every attribute HDL will take - so a column outside it has nowhere to go in
# the file, and nowhere to go in this workspace's staging table either. That
# is what the fifteen reserved slots are for: a column somebody wants carried
# is put in one, and from there it is an attribute like any other.
#
# They are found rather than configured: the sheet says what it holds, the
# workspace says what it loads, and the difference is the list.


def _carried(db: Session, workspace_id: int, component: CatalogComponent) -> set[str]:
    """Every name this component already loads, loosely, as a sheet header
    would be matched to it: the workspace's own copy of the template, the
    library's where it has no copy yet, and the two names that address the
    HDL block rather than fill anything (`services/transform`)."""
    names = {
        row.name
        for row in registry.live(db, workspace_id, component.id)
        if row.source == registry.CATALOG and row.removed_at is None
    }
    names |= {
        a.name
        for a in db.scalars(
            select(ComponentAttribute).where(ComponentAttribute.component_id == component.id)
        )
        if a.included
    }
    return {workbook.exact(name) for name in names} | {
        "metadata",
        workbook.exact(component.name),
    }


def _flexfields(db: Session, workspace: Workspace, component: CatalogComponent) -> FlexfieldsOut:
    """The columns this component's sheet has that its template does not, and
    what this workspace does with each."""
    book = db.scalar(
        select(CustomerWorkbook).where(
            CustomerWorkbook.workspace_id == workspace.id,
            CustomerWorkbook.business_object_id == component.business_object_id,
            CustomerWorkbook.current,
        )
    )
    sheet = workbook.match_sheet(component.name, book.sheets) if book else None
    carried = _carried(db, workspace.id, component)
    rows = registry.live(db, workspace.id, component.id)
    slots = {
        slot: next(
            (r.name for r in rows if r.column_name == slot and r.removed_at is None),
            "",
        )
        for slot in rule_schema.FLEX_NAMES
    }
    columns: list[FlexfieldOut] = []
    for header in sheet.get("columns", []) if sheet else []:
        name = str(header)
        if not name or workbook.exact(name) in carried:
            continue
        row = registry.flex_row(rows, name)
        columns.append(
            FlexfieldOut(
                column=name,
                slot=row.column_name if row else "",
                declared_type=row.declared_type if row else "",
            )
        )
    return FlexfieldsOut(
        sheet=str(sheet.get("name", "")) if sheet else "",
        columns=columns,
        slots=slots,
    )


@router.get("/components/{component_id}/flexfields")
def flexfields(workspace_id: int, component_id: int, db: Db, user: StaffUser) -> FlexfieldsOut:
    """What this component's sheet holds that its template does not."""
    workspace = require_workspace(db, user, workspace_id)
    component = _component(db, workspace, component_id)
    return _flexfields(db, workspace, component)


@router.put("/components/{component_id}/flexfields")
def set_flexfields(
    workspace_id: int,
    component_id: int,
    body: FlexfieldsIn,
    db: Db,
    admin: AdminUser,
    request: Request,
) -> FlexfieldsOut:
    """Carry these extra columns in flexfield slots, or stop carrying them.

    Saved whole, because a slot carries one column and which column is in
    which slot can only be read as a set. A column pointed at no slot stops
    being loaded and gives its slot back.
    """
    workspace = require_workspace(db, admin, workspace_id)
    component = _component(db, workspace, component_id)
    before = _flexfields(db, workspace, component)
    known = {workbook.exact(c.column) for c in before.columns}
    for item in body.columns:
        if workbook.exact(item.column) not in known:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST,
                f"{item.column} is not a column this sheet has that the template does not.",
            )
    try:
        registry.map_workbook_columns(
            db,
            workspace.id,
            component_id,
            [registry.FlexMap(item.column, item.slot, item.declared_type) for item in body.columns],
        )
    except registry.SlotTaken as err:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(err)) from err

    after = _flexfields(db, workspace, component)
    if before != after:
        # What was transformed was built without these columns, or with them
        # somewhere else, so it no longer stands: the rows stay where they
        # are and stop counting as a transform (`sync_attributes`).
        staging.unstamp(db, workspace.id, component_id)
        progress = db.get(ComponentProgress, (workspace.id, component_id))
        if progress is not None:
            progress.transformed_at, progress.transformed_by = None, ""
            progress.validated_at = None
            progress.dat_reviewed_at, progress.dat_reviewed_by = None, ""
        audit.record(
            db,
            admin,
            "map flexfields",
            "component",
            f"{workspace.id}/{component_id}",
            before={c.column: c.slot for c in before.columns},
            after={c.column: c.slot for c in after.columns},
            request=request,
        )
    db.flush()
    return after


# ------------------------------------------------------- Customer Data upload
def _business_object(
    db: Session, workspace: Workspace, bo_id: int
) -> tuple[CatalogBusinessObject, set[int]]:
    """The business object being loaded, and which of its components this
    workspace carries."""
    bo = db.get(CatalogBusinessObject, bo_id)
    in_workspace = {c.component_id for c in workspace.components}
    if bo is None or not any(c.id in in_workspace for c in bo.components):
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "That business object is not in this workspace"
        )
    return bo, in_workspace


def _read_workbook(
    db: Session, bo: CatalogBusinessObject, file: UploadFile
) -> tuple[bytes, str, list[workbook.Sheet]]:
    """A chosen file's bytes, its name, and the shape of every sheet in it.

    One reader for the upload and for the preview beside it, so what the
    dialog shows before anybody commits is what the upload would land - the
    same header row found the same way, the same rows counted, and the same
    refusal for a file that cannot be read.
    """
    name = files.safe_name(file.filename, f"{bo.name}.xlsx")
    if not name.lower().endswith((".xlsx", ".xlsm")):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Upload an .xlsx workbook")
    data = files.read_upload(file, workbook.MAX_UPLOAD_BYTES)
    # What each component is called and what it holds, so the reader can find
    # the row of each sheet that carries the attribute names rather than
    # assuming it is the first one.
    sheets = workbook.read_shapes(
        data,
        {workbook.exact(c.name): customer_data.attribute_names(db, c.id) for c in bo.components},
    )
    return data, name, sheets


@router.post("/business-objects/{bo_id}/workbook/preview")
def preview_workbook(
    workspace_id: int,
    bo_id: int,
    db: Db,
    user: StaffUser,
    file: Annotated[UploadFile, File()],
) -> WorkbookPreviewOut:
    """What this file holds, without uploading it.

    The dialog's table is about the workbook a component's rows come from,
    and until this existed it could only be about the one already uploaded:
    choose a new file and every row count on the screen still described the
    old one, right up until Replace workbook was pressed. The numbers that
    decide whether to press it were the numbers it would replace.

    So the file is read here first, by the same reader, and nothing is kept:
    no file is stored, no rows are landed, nothing is wiped, and nothing
    already loaded moves. A file that cannot be read is refused here exactly
    as it would be on upload, which is a better place to learn it.
    """
    workspace = require_workspace(db, user, workspace_id)
    bo, in_workspace = _business_object(db, workspace, bo_id)
    data, name, sheets = _read_workbook(db, bo, file)
    shapes = [s.as_json() for s in sheets]
    components: list[SheetPreview] = []
    for component in bo.components:
        if component.id not in in_workspace:
            continue
        sheet = workbook.match_sheet(component.name, shapes)
        components.append(
            SheetPreview(
                component_id=component.id,
                sheet=SheetOut.model_validate(sheet) if sheet else None,
                flexfields=_extra_count(db, workspace.id, component, sheet) if sheet else 0,
            )
        )
    named = {workbook.exact(c.name) for c in bo.components}
    return WorkbookPreviewOut(
        file_name=name,
        size=len(data),
        components=components,
        unmatched=[
            str(s.get("name", "")) for s in shapes if workbook.exact(s.get("name", "")) not in named
        ],
    )


@router.post("/business-objects/{bo_id}/workbook", status_code=status.HTTP_201_CREATED)
def upload_workbook(
    workspace_id: int,
    bo_id: int,
    db: Db,
    user: StaffUser,
    request: Request,
    file: Annotated[UploadFile, File()],
) -> JourneyOut:
    workspace = require_workspace(db, user, workspace_id)
    bo, in_workspace = _business_object(db, workspace, bo_id)
    data, name, sheets = _read_workbook(db, bo, file)
    stored = files.save_bytes(data, f"workbooks/{workspace.id}/{bo.id}", ".xlsx")

    db.execute(
        update(CustomerWorkbook)
        .where(
            CustomerWorkbook.workspace_id == workspace.id,
            CustomerWorkbook.business_object_id == bo.id,
        )
        .values(current=False)
    )
    book = CustomerWorkbook(
        workspace_id=workspace.id,
        business_object_id=bo.id,
        file_name=name,
        file_key=stored.key,
        size=stored.size,
        sha256=stored.sha256,
        sheets=[s.as_json() for s in sheets],
        uploaded_by=user.username,
    )
    customer_data.enqueue(book, utcnow())
    db.add(book)
    db.flush()  # the progress rows exist before their records are taken out
    # The first of the two events that take the customer's records out of the
    # database: what the last workbook landed, what was transformed from it
    # and what a validation quoted of it are all about a file that has just
    # been superseded. Every attribute decision and every flexfield column
    # this workspace has stands, which is the whole point of the one function
    # doing it (`charlie.services.wipe`).
    wiped = wipe.records(db, workspace.id, [c.id for c in bo.components if c.id in in_workspace])
    audit.record(
        db,
        user,
        "upload workbook",
        "workspace",
        workspace.id,
        after={
            "businessObject": bo.name,
            "file": name,
            "size": stored.size,
            "sha256": stored.sha256,
            "wiped": wiped.as_json(),
        },
        request=request,
    )
    db.flush()
    return journey(workspace.id, db, user)


@router.get("/business-objects/{bo_id}/workbook")
def download_workbook(workspace_id: int, bo_id: int, db: Db, user: StaffUser) -> Response:
    workspace = require_workspace(db, user, workspace_id)
    book = _current_workbook(db, workspace.id, bo_id)
    if book is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No workbook uploaded yet")
    return _download(files.path_of(book.file_key).read_bytes(), book.file_name, XLSX)


# ------------------------------------------------------------------ transform
def loaded_shape(
    db: Session, workspace_id: int, component: CatalogComponent
) -> list[registry.Wanted]:
    """Every attribute this workspace stages for the component: the ones the
    template carries and this workspace loads, and nothing else.

    The pod's report used to add to this - every attribute it named that the
    template did not carry, on the reading that such a name could only be a
    flexfield of that instance. Oracle reports the entity's whole attribute
    list, so what that actually added was GUID, PersonId and their like:
    columns no template asks for and nothing ever fills.
    """
    attrs = [a for a in effective_attributes(db, workspace_id, component.id) if a.included]
    return [registry.Wanted(a.name, a.data_type, a.id, registry.CATALOG) for a in attrs]


def _loaded(attrs: list[AttributeOut]) -> list[tx.Attr]:
    """What the transform fills, and from where. A flexfield carries the
    column it was mapped to; everything else is filled from the column that
    shares its name, which is what an empty `source_column` means."""
    return [
        # What this workspace reads into a flexfield, where it has said:
        # the slot is text, and `declared_type` is what the values mean.
        tx.Attr(a.name, a.declared_type or a.data_type, a.required, a.source_column)
        for a in attrs
        if a.included
    ]


@router.post("/components/{component_id}/transform")
def run_transform(
    workspace_id: int, component_id: int, db: Db, user: StaffUser, request: Request
) -> TransformOut:
    workspace = require_workspace(db, user, workspace_id)
    component = _component(db, workspace, component_id)
    book = _current_workbook(db, workspace.id, component.business_object_id)
    if book is None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Upload the Customer Data workbook first")
    sheet = workbook.match_sheet(component.name, book.sheets)
    if sheet is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{book.file_name} has no sheet named {component.name}. Add one and upload it again.",
        )
    attrs = _loaded(effective_attributes(db, workspace.id, component.id))
    if not attrs:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{component.name} has no attributes to load")
    row = _progress(db, workspace.id, component.id)
    # The landed raw rows. A second transform, run after the first overwrote
    # them with mapped values, falls back to the stored workbook.
    content = customer_data.raw_sheet(db, workspace.id, component)
    if content is None:
        content = workbook.read_sheet(
            files.path_of(book.file_key).read_bytes(),
            sheet["name"],
            customer_data.attribute_names(db, component.id),
        )
    # What the pod's transformation file says these values become, applied to
    # each raw cell before it is formatted for its type (`services/value_maps`).
    maps = value_maps.lookup(db, workspace.pod_id, component.name)
    result = tx.transform(
        component.name,
        attrs,
        content,
        list(row.source_keys),
        maps,
        workspace.date_format,
        workspace.action_codes,
        row.action_columns,
    )
    # The rows into this workspace's own table, whole: its columns are the
    # attributes above, plus the segments the pod reports and the golden
    # template does not carry. Nothing partial survives the call, so a run
    # never has to guess whether the set it reads is all of it.
    wanted = loaded_shape(db, workspace.id, component)
    # Hand back the slots nothing is using any more: the ones re-slotted by
    # the type comparison 0873a64 fixed, and the ones the pod took for
    # attributes no template carries. Empty ones only, and before a column is
    # asked for, so a component carrying a dozen of them is not refused a
    # slot it has had room for all along.
    staging.reclaim_slots(db, workspace.id, component, {w.name for w in wanted})
    # NoFlexSlot already carries the sentence to read, and `charlie.main`
    # turns it into the 409 it has always meant, wherever it is raised.
    columns = registry.ensure(db, workspace.id, component.id, wanted)
    by_name = {w.name for w in wanted}
    staging.write(
        db,
        workspace.id,
        component,
        [c for c in columns if c.name in by_name],
        result,
        f"tx-{uuid4().hex[:8]}",
    )

    files.delete(row.transformed_key)
    stored = files.save_bytes(
        tx.to_xlsx(component.name, result), f"transformed/{workspace.id}/{component.id}", ".xlsx"
    )
    row.transformed_key, row.transformed_rows = stored.key, len(result.rows)
    row.transformed_by, row.transformed_at = user.username, datetime.now(UTC)
    row.transform_notes = result.notes
    row.validated_at = None  # validated rows were the old ones
    row.dat_reviewed_at, row.dat_reviewed_by = None, ""
    audit.record(
        db,
        user,
        "transform",
        "component",
        f"{workspace.id}/{component.id}",
        after={"rows": len(result.rows), "notes": len(result.notes)},
        request=request,
    )
    return TransformOut(
        rows=len(result.rows),
        headers=result.headers,
        preview=result.rows[:PREVIEW_ROWS],
        notes=result.notes,
    )


def _shape(db: Session, workspace: Workspace, component: CatalogComponent) -> tx.DatShape:
    """The entity and action this workspace chose for the component's block."""
    row = db.get(ComponentProgress, (workspace.id, component.id))
    return tx.dat_shape(component.name, list(row.source_keys) if row else [])


def _transformed(db: Session, workspace: Workspace, component: CatalogComponent) -> bytes:
    row = db.get(ComponentProgress, (workspace.id, component.id))
    if row is None or not row.transformed_key:
        raise HTTPException(status.HTTP_409_CONFLICT, "Transform the customer Excel first")
    return files.path_of(row.transformed_key).read_bytes()


@router.get("/components/{component_id}/transformation-template")
def transformation_template(
    workspace_id: int, component_id: int, db: Db, user: StaffUser
) -> Response:
    """Step 4's first sub-step: a row per attribute, for the analyst to fill.

    The names are filled in because an uploaded file is matched by them. The
    values are not, so this needs nothing but the catalog and can be taken
    before the Customer Data workbook is uploaded.
    """
    workspace = require_workspace(db, user, workspace_id)
    component = _component(db, workspace, component_id)
    bo = db.get(CatalogBusinessObject, component.business_object_id)
    attrs = _loaded(effective_attributes(db, workspace.id, component.id))
    data = value_maps.template(bo.name if bo else "", component.name, [a.name for a in attrs])
    return _download(data, f"transformations_{component.name}.xlsx", XLSX)


@router.put("/components/{component_id}/transformation-file")
def upload_transformation_file(
    workspace_id: int,
    component_id: int,
    db: Db,
    user: StaffUser,
    request: Request,
    file: Annotated[UploadFile, File()],
) -> TransformationFileOut:
    """Step 4's second sub-step: the filled template.

    Kept on the pod, which is what `PodTransformationFile` always claimed, and
    replacing the mappings of every component the file names and no others, so
    each component's step 4 stands alone without one master spreadsheet.
    """
    workspace = require_workspace(db, user, workspace_id)
    component = _component(db, workspace, component_id)
    name = files.safe_name(file.filename, f"transformations_{component.name}.xlsx")
    if not name.lower().endswith((".xlsx", ".xlsm")):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Upload an .xlsx workbook")
    data = files.read_upload(file, workbook.MAX_UPLOAD_BYTES)
    sheets = workbook.read_shapes(data)
    pick = workbook.match_sheet(value_maps.SHEET, [s.as_json() for s in sheets])
    chosen = str(pick["name"]) if pick else (sheets[0].name if sheets else "")
    if not chosen:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That workbook has no sheets")
    try:
        parsed = value_maps.parse(workbook.read_sheet(data, chosen))
    except value_maps.FileError as err:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(err)) from err

    if workspace.pod_id is None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "This workspace has no pod to keep the mappings on"
        )
    value_maps.store(db, workspace.pod_id, parsed, user.username)
    stored = files.save_bytes(data, f"transformations/{workspace.pod_id}", ".xlsx")
    pod = db.get(Pod, workspace.pod_id)
    current = pod.transformation_file if pod else None
    if current is None and pod is not None:
        current = PodTransformationFile(pod_id=pod.id)
        pod.transformation_file = current
    if current is not None:
        files.delete(current.file_key)
        current.file_name, current.file_key, current.size = name, stored.key, stored.size
        current.uploaded_by, current.uploaded_at = user.username, utcnow()
    audit.record(
        db,
        user,
        "upload transformation file",
        "component",
        f"{workspace.id}/{component.id}",
        after={"file": name, "components": parsed.components, "mappings": parsed.stored},
        request=request,
    )
    db.flush()
    return TransformationFileOut(
        file_name=name,
        components=parsed.components,
        stored=parsed.stored,
        skipped=parsed.skipped,
        duplicates=parsed.duplicates,
        mappings=value_maps.mapped_values(db, workspace.pod_id, component.name),
    )


@router.get("/components/{component_id}/transformed")
def download_transformed(workspace_id: int, component_id: int, db: Db, user: StaffUser) -> Response:
    workspace = require_workspace(db, user, workspace_id)
    component = _component(db, workspace, component_id)
    return _download(
        _transformed(db, workspace, component), f"transformed_{component.name}.xlsx", XLSX
    )


def _staged_rows(
    db: Session, workspace: Workspace, component: CatalogComponent
) -> tuple[list[str], list[list[str]], int]:
    """The rows the .dat is built from: the ones that were validated.

    They come from the workspace's staging table, which is what a rule run
    reads, so the file pushed to the pod holds the records the console
    checked. The transformed .xlsx is the analyst's download, not a source of
    data.

    Records a rule rejected and keeps out of the file are left out here too,
    and how many is the third value: the preview an analyst reads has to be
    the file that loads, down to the record count.
    """
    skip = dat_files.excluded_lines(db, workspace.id, component.id)
    headers, rows = staging.read(db, workspace.id, component, skip=skip)
    if not headers:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{component.name} has not been transformed yet. Run the transform first.",
        )
    return headers, rows, len(skip)


@router.get("/components/{component_id}/dat")
def dat_preview(workspace_id: int, component_id: int, db: Db, user: StaffUser) -> DatPreview:
    workspace = require_workspace(db, user, workspace_id)
    component = _component(db, workspace, component_id)
    headers, rows, excluded = _staged_rows(db, workspace, component)
    lines = tx.dat_lines(component.name, headers, rows, _shape(db, workspace, component))
    return DatPreview(
        lines=lines[: DAT_PREVIEW_LINES + 1],
        total_records=len(rows),
        excluded=excluded,
        file_name=f"{component.name}.dat",
    )


def _failure_sheet(
    db: Session, workspace: Workspace, component: CatalogComponent
) -> failures.Sheet:
    """One component's flagged records, with the schema its reasons name.

    This workspace's own schema, not the catalog's: the sheet names each
    column by what the customer calls it, and only the registry knows which
    slot holds which of those. Built from the catalog's names, a reason that
    named a flexfield rendered as `?`.
    """
    table = rule_schema.staging_table(
        component.name, workspace_shapes(db, workspace.id, component.id)
    )
    return failures.sheet_for(db, workspace.id, component, table)


@router.get("/components/{component_id}/failures")
def component_failures(workspace_id: int, component_id: int, db: Db, user: StaffUser) -> Response:
    """The records this component's last validation flagged, as a workbook.

    The record as the customer sent it, with the rule and the reason appended
    to it, which is the thing an analyst sends back for fixing.
    """
    workspace = require_workspace(db, user, workspace_id)
    component = _component(db, workspace, component_id)
    sheet = _failure_sheet(db, workspace, component)
    return _download(failures.book([sheet]), f"{component.name}_failed_records.xlsx", XLSX)


@router.get("/business-objects/{bo_id}/failures")
def business_object_failures(workspace_id: int, bo_id: int, db: Db, user: StaffUser) -> Response:
    """Every component of the business object, a tab each.

    The same tabs in the same order as the Customer Data workbook, so the file
    that goes back is laid out like the file that came in - including the
    components that flagged nothing, which say so rather than being missing
    and leaving someone to wonder whether they ran.
    """
    workspace = require_workspace(db, user, workspace_id)
    chosen = {c.component_id: c for c in workspace.components}
    bo = db.get(CatalogBusinessObject, bo_id)
    components = [c for c in (bo.components if bo else []) if c.id in chosen]
    if bo is None or not components:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "That business object is not in this workspace"
        )
    # Only the ones taking part in this load. A component left out has no tab:
    # an empty tab reads as a component that was checked and found clean.
    sheets = [_failure_sheet(db, workspace, c) for c in components if chosen[c.id].included]
    return _download(failures.book(sheets), f"{bo.name}_failed_records.xlsx", XLSX)


@router.put("/business-objects/{bo_id}/components")
def set_included(
    workspace_id: int, bo_id: int, body: IncludedIn, db: Db, user: StaffUser, request: Request
) -> JourneyOut:
    """Which of this business object's components take part in its output.

    One call for the whole business object, holding the components that are
    in: anything of its own that is not named is out. A component left out
    keeps everything it has - its rows, its runs, its rules - and simply does
    not go into the .dat or the error report. It is a decision about this
    load, so it is taken here rather than by removing the component from the
    workspace, which would throw the work away.
    """
    workspace = require_workspace(db, user, workspace_id)
    chosen = {c.component_id: c for c in workspace.components}
    bo = db.get(CatalogBusinessObject, bo_id)
    mine = [c for c in (bo.components if bo else []) if c.id in chosen]
    if bo is None or not mine:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, "That business object is not in this workspace"
        )
    wanted = set(body.component_ids)
    stranger = wanted - {c.id for c in mine}
    if stranger:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"{len(stranger)} of those components are not in {bo.name} in this workspace.",
        )
    before = sorted(c.name for c in mine if chosen[c.id].included)
    for component in mine:
        chosen[component.id].included = component.id in wanted
    db.flush()
    audit.record(
        db,
        user,
        "choose components",
        "business object",
        f"{workspace.id}/{bo.id}",
        before={"included": before},
        after={"included": sorted(c.name for c in mine if c.id in wanted)},
        request=request,
    )
    return journey(workspace_id, db, user)


@router.get("/components/{component_id}/dat/download")
def dat_download(workspace_id: int, component_id: int, db: Db, user: StaffUser) -> Response:
    workspace = require_workspace(db, user, workspace_id)
    component = _component(db, workspace, component_id)
    headers, rows, _ = _staged_rows(db, workspace, component)
    shape = _shape(db, workspace, component)
    text = "\n".join(tx.dat_lines(component.name, headers, rows, shape)) + "\n"
    return _download(text.encode("utf-8"), f"{component.name}.dat", "text/plain; charset=utf-8")


# ---------------------------------------------------------------------- rules
def _component_schema(
    db: Session, workspace_id: int, component: CatalogComponent, attrs: list[AttributeOut]
) -> rule_schema.RuleSchema:
    """What a rule would see if it ran here: this workspace's own attributes,
    in the columns it really holds them in, under the component's table name
    and the portable one alike."""
    return rule_schema.build(
        component.name,
        component.business_object.module.name,
        workspace_shapes(db, workspace_id, component.id, attrs),
        reports.report_tables(db),
    )


def _reaches(
    db: Session,
    rule: Rule,
    component: CatalogComponent,
    attrs: list[AttributeOut],
    schema: rule_schema.RuleSchema,
) -> bool:
    """Whether this rule belongs on this component.

    A component rule was written for it. A wider one has to be in reach - the
    business object, the module, or anything at all - and then has to fit:
    every column it names has to be one this component loads, or it could only
    ever error here. A built-in has to have something of its kind to check.
    """
    if rule.scope is RuleScope.component:
        return rule.component_id == component.id
    if rule.scope is RuleScope.common:
        return _fits(rule, attrs)
    if rule.scope is RuleScope.business_object and (
        rule.business_object_id != component.business_object_id
    ):
        return False
    if rule.scope is RuleScope.module and (rule.module_id != component.business_object.module_id):
        return False
    # With its bind variables filled in: what the rule names is a question
    # about its SQL, and braces do not parse (`charlie.services.binds`).
    return rule_schema.fits(binds.expand(rule.sql, binds.of(rule.binds)), schema)


def _fits(rule: Rule, attrs: list[AttributeOut]) -> bool:
    """Whether a built-in common rule has anything to check on this component."""
    loaded = [a for a in attrs if a.included]
    return {
        "required_populated": any(a.required for a in loaded),
        "keys_unique": any(a.key for a in loaded),
        "no_surrounding_whitespace": any(a.data_type == "VARCHAR" for a in loaded),
        "dates_not_future": any(a.data_type == "DATE" for a in loaded),
    }.get(rule.kind, False)


@router.get("/components/{component_id}/rules")
def attached_rules(
    workspace_id: int, component_id: int, db: Db, user: StaffUser
) -> list[AttachedRule]:
    workspace = require_workspace(db, user, workspace_id)
    _component(db, workspace, component_id)
    rows = db.scalars(
        select(WorkspaceRule).where(
            WorkspaceRule.workspace_id == workspace.id, WorkspaceRule.component_id == component_id
        )
    )
    return [AttachedRule(rule_id=r.rule_id, active=r.active, added_by=r.added_by) for r in rows]


@router.get("/components/{component_id}/rules/available")
def available_rules(workspace_id: int, component_id: int, db: Db, user: StaffUser) -> list[int]:
    """Approved rules that fit this component and aren't attached yet."""
    workspace = require_workspace(db, user, workspace_id)
    component = _component(db, workspace, component_id)
    attached = {r.rule_id for r in attached_rules(workspace.id, component_id, db, user)}
    attrs = effective_attributes(db, workspace.id, component_id)
    schema = _component_schema(db, workspace.id, component, attrs)
    rules = db.scalars(select(Rule).where(Rule.status == RuleStatus.approved).order_by(Rule.id))
    return [
        r.id for r in rules if r.id not in attached and _reaches(db, r, component, attrs, schema)
    ]


@router.post("/components/{component_id}/rules", status_code=status.HTTP_201_CREATED)
def attach_rules(
    workspace_id: int,
    component_id: int,
    body: AttachRules,
    db: Db,
    admin: AdminUser,
    request: Request,
) -> list[AttachedRule]:
    workspace = require_workspace(db, admin, workspace_id)
    _component(db, workspace, component_id)
    allowed = set(available_rules(workspace.id, component_id, db, admin))
    refused = [r for r in body.rule_ids if r not in allowed]
    if refused:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "Only approved rules that fit this component, and aren't attached yet, can be added",
        )
    for rule_id in dict.fromkeys(body.rule_ids):
        db.add(
            WorkspaceRule(
                workspace_id=workspace.id,
                rule_id=rule_id,
                component_id=component_id,
                active=True,
                added_by=admin.username,
            )
        )
    audit.record(
        db,
        admin,
        "attach rules",
        "workspace",
        workspace.id,
        after={"component": component_id, "rules": body.rule_ids},
        request=request,
    )
    db.flush()
    return attached_rules(workspace.id, component_id, db, admin)


def _attachment(db: Session, workspace_id: int, component_id: int, rule_id: int) -> WorkspaceRule:
    row = db.get(WorkspaceRule, (workspace_id, rule_id, component_id))
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That rule is not attached here")
    return row


@router.patch("/components/{component_id}/rules/{rule_id}")
def toggle_rule(
    workspace_id: int,
    component_id: int,
    rule_id: int,
    body: RuleToggle,
    db: Db,
    admin: AdminUser,
    request: Request,
) -> list[AttachedRule]:
    """Whether this rule runs here.

    Whether, and nothing else. What the rule compares against - its bind
    variables - is configured on the rule in the library, where the check
    itself is written, reviewed and approved: one value, read by every
    workspace the rule runs in (`charlie.services.binds`). An attachment
    says that this component is checked, not what the check is about.
    """
    workspace = require_workspace(db, admin, workspace_id)
    row = _attachment(db, workspace.id, component_id, rule_id)
    if body.active is not None:
        row.active = body.active
    audit.record(
        db,
        admin,
        "toggle rule",
        "workspace",
        workspace.id,
        after={"component": component_id, "rule": rule_id, "active": row.active},
        request=request,
    )
    db.flush()
    return attached_rules(workspace.id, component_id, db, admin)


@router.delete("/components/{component_id}/rules/{rule_id}", status_code=status.HTTP_204_NO_CONTENT)
def detach_rule(
    workspace_id: int,
    component_id: int,
    rule_id: int,
    db: Db,
    admin: AdminUser,
    request: Request,
) -> None:
    workspace = require_workspace(db, admin, workspace_id)
    db.delete(_attachment(db, workspace.id, component_id, rule_id))
    audit.record(
        db,
        admin,
        "detach rule",
        "workspace",
        workspace.id,
        after={"component": component_id, "rule": rule_id},
        request=request,
    )
