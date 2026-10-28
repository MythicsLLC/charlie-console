"""The rule library.

Anyone on staff may write a rule; it starts as a draft. "Test" checks it and
moves it to configured (awaiting approval); an administrator approves it or
sends it back with a note. Changing a rule's SQL resets it to draft, so what
was approved is always what runs. Authors manage their own rules until
approval; administrators manage any. Built-in common rules can't be deleted.

A component rule's SQL is verified against its component's schema when it is
saved (unknown tables and anything that writes are refused), and "Test" runs
it in the sandbox against empty copies of every table it may read, so a
wrong column or type fails there rather than in someone's validation run.

Besides the SQL, a rule says what its findings mean: whether they are an
error or a warning, whether the records it flags still go into the .dat, and
the reason to show for each one - free text in which `{AttributeName}` stands
for that column's value in the flagged record. The last two are checked
against the component's schema here, so a reason that names a column the
component does not have, or a rule that excludes records without returning
the line numbers to exclude, is refused at the library rather than discovered
in a run.

A built-in common rule fits many components and has no one schema to check a
reason against, so its reason is not checked here: a name no component has
renders as `?` in the run, where it is seen at once.

A rule is written at one of three levels. For one component, where its SQL
names that component's own table. For a business object, or for the whole
catalog, where it names `staging` - the component being validated, whichever
one that is. Which components a wider rule reaches is not something it
declares: it is offered to the ones whose columns it names and withheld from
the rest, and the editor says how many that is before anyone approves it.

Changing one of the three does not send the rule back to draft, as changing
the SQL does. What was approved is the logic, and that is untouched; the three
are policy over it, they are checked against that same approved SQL on the way
in, and on an approved rule only an administrator can change them at all.
"""

from collections import Counter
from typing import Annotated, Any

from fastapi import APIRouter, HTTPException, Query, Request, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.auth.directory import Account
from charlie.models import (
    CatalogBusinessObject,
    CatalogComponent,
    ComponentAttribute,
    Role,
    Rule,
    RuleScope,
    RuleSeverity,
    RuleStatus,
    Workspace,
    WorkspaceRule,
)
from charlie.routers.journey import _component, run_transform
from charlie.routers.runs import (
    SandboxLimits,
    _lookups,
    _staging,
    catalog_schema,
    workspace_schema,
)
from charlie.schemas.core import (
    ReviewIn,
    RuleCheck,
    RuleIn,
    RuleOut,
    RulePatch,
    RuleTestIn,
    SqlTrialIn,
    TrialOut,
)
from charlie.schemas.runs import (
    RuleSchemaOut,
    SchemaColumnOut,
    SchemaTableOut,
    SqlIn,
    SqlVerdict,
)
from charlie.services import audit, reasons, reports, rule_schema, sandbox, staging, validation
from charlie.services.access import require_workspace
from charlie.services.queries import count_by
from charlie.services.rule_schema import AttrShape, RuleSchema

router = APIRouter(prefix="/api/rules", tags=["rules"])


def _usage(db: Session) -> Counter[int]:
    return count_by(db, select(WorkspaceRule.rule_id, func.count()).group_by(WorkspaceRule.rule_id))


def _out(rule: Rule, usage: Counter[int]) -> RuleOut:
    out = RuleOut.model_validate(rule)
    out.usage = usage[rule.id]
    return out


def _get(db: Session, rule_id: int) -> Rule:
    rule = db.get(Rule, rule_id)
    if rule is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Rule not found")
    return rule


def _require_edit(user: Account, rule: Rule) -> None:
    if user.role is Role.admin:
        return
    if rule.status is RuleStatus.approved:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            f"{rule.name} is approved; only an administrator can change it.",
        )
    if rule.author_id != user.id:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN,
            f"Only {rule.author_name or 'its author'} or an administrator can change that rule.",
        )


def _catalog_component(db: Session, component_id: int | None) -> CatalogComponent:
    component = db.get(CatalogComponent, component_id) if component_id is not None else None
    if component is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That component is not in the catalog")
    return component


def _business_object(db: Session, bo_id: int | None) -> CatalogBusinessObject:
    bo = db.get(CatalogBusinessObject, bo_id) if bo_id is not None else None
    if bo is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "That business object is not in the catalog"
        )
    return bo


def _shapes(db: Session, components: list[CatalogComponent], shared: bool) -> list[AttrShape]:
    """The attributes these components have between them, each said once.

    A wider rule is written against the vocabulary its reach shares, so the
    column carries how many components have it: `person_number` on all five
    of a business object's components is a different proposition from one
    that only two of them load.

    `shared` keeps only what more than one component has, which is what the
    whole catalog's union is worth reading: an attribute that exists in a
    single component is a component rule waiting to be written, not something
    to check everywhere. It is a warning either way, never a refusal, so a
    rule that names one still saves.
    """
    ids = [c.id for c in components]
    if not ids:
        return []
    rows = [
        a
        for a in db.scalars(
            select(ComponentAttribute)
            .where(ComponentAttribute.component_id.in_(ids))
            .order_by(ComponentAttribute.position, ComponentAttribute.id)
        )
        if a.included
    ]
    held: Counter[str] = Counter(a.name for a in rows)
    out: list[AttrShape] = []
    taken: set[str] = set()
    for a in rows:
        if a.name in taken or (shared and held[a.name] < 2):
            continue
        taken.add(a.name)
        same = [r for r in rows if r.name == a.name]
        out.append(
            AttrShape(
                a.name,
                a.data_type,
                # Said only where it always holds: an attribute required by
                # one component and optional in another is neither, here.
                all(r.required for r in same),
                all(r.key for r in same),
                note=f"in {held[a.name]} of {len(components)} components",
            )
        )
    return out


def scope_schema(
    db: Session, scope: RuleScope, component_id: int | None, business_object_id: int | None
) -> RuleSchema:
    """What a rule at this level is written against.

    One component's own table, or - for the levels that reach further - the
    portable `staging`, carrying the columns the components in reach have
    between them.
    """
    if scope is RuleScope.component:
        return catalog_schema(db, _catalog_component(db, component_id))
    if scope is RuleScope.business_object:
        bo = _business_object(db, business_object_id)
        return rule_schema.build_portable(
            f"any component of {bo.name}",
            bo.module.name,
            _shapes(db, list(bo.components), shared=False),
            reports.report_tables(db),
        )
    components = list(db.scalars(select(CatalogComponent)))
    return rule_schema.build_portable(
        "any component",
        # No one module, so only the reference tables every module shares.
        "",
        _shapes(db, components, shared=True),
        reports.report_tables(db),
    )


def in_reach(
    db: Session, scope: RuleScope, business_object_id: int | None
) -> list[CatalogComponent]:
    """Every component this rule could run against, before its SQL is read."""
    if scope is RuleScope.business_object:
        return list(_business_object(db, business_object_id).components)
    return list(db.scalars(select(CatalogComponent).order_by(CatalogComponent.id)))


def fitting(db: Session, sql: str, components: list[CatalogComponent]) -> list[CatalogComponent]:
    """Those of them whose columns the rule actually names."""
    return [c for c in components if rule_schema.fits(sql, catalog_schema(db, c))]


def _require_sql(
    db: Session,
    scope: RuleScope,
    component_id: int | None,
    business_object_id: int | None,
    sql: str,
    *,
    reason: str = "",
    include_in_dat: bool = True,
) -> None:
    """The SQL against the schema of whatever it is written for, and the
    settings against the SQL.

    They go together: a reason can only name attributes in reach, and can only
    fill in the ones the query returns, and a rule that keeps its records out
    of the .dat has to return the `line_number` of each one. All of that is
    knowable here, so none of it has to wait for a run.

    A rule that reaches further has one more thing to answer: whether it fits
    anything at all. One that fits no component would only ever be an error in
    somebody's run, so it is refused here.
    """
    schema = scope_schema(db, scope, component_id, business_object_id)
    verdict = rule_schema.verify(sql, schema)
    if not verdict.ok:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"SQL rejected: {' '.join(verdict.errors)}"
        )
    output = rule_schema.output_names(sql)
    if unknown := reasons.unknown(reason, schema.staging):
        columns = sorted(
            f"{schema.staging.name}.{c.name}" for c in schema.staging.columns if c.attribute
        )
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"The reason names {_braced(unknown)}, which {_is_are(unknown)} not a column of "
            f"{schema.staging.name}. Available: {', '.join(columns)}.",
        )
    if absent := reasons.absent(reason, schema.staging, output):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"The reason names {_braced(absent)}, which the SQL does not return. "
            "Add it to the SELECT, or take it out of the reason.",
        )
    # None means the query does not say what it returns (a `SELECT *`, which
    # does return line_number): no opinion, and the run settles it.
    if not include_in_dat and output is not None and sandbox.LINE not in output:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"This rule rejects the records it flags, so it has to be able to name them: "
            f"return {sandbox.LINE}. Add it to the SELECT, or make the rule a warning.",
        )
    if scope is not RuleScope.component and not fitting(
        db, sql, in_reach(db, scope, business_object_id)
    ):
        where = (
            f"any component of {_business_object(db, business_object_id).name}"
            if scope is RuleScope.business_object
            else "any component"
        )
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"No column this rule names is loaded by {where}, so it would never run. "
            "Name columns the components in reach have, or write it for one component.",
        )


def _braced(names: list[str]) -> str:
    return ", ".join(f"{{{name}}}" for name in names)


def _is_are(names: list[str]) -> str:
    return "is" if len(names) == 1 else "are"


def _snapshot(rule: Rule) -> dict[str, object]:
    return {
        "name": rule.name,
        "status": rule.status.value,
        "scope": rule.scope.value,
        "componentId": rule.component_id,
        "businessObjectId": rule.business_object_id,
        "sql": rule.sql,
        "severity": rule.severity.value,
        "includeInDat": rule.include_in_dat,
        "reason": rule.reason,
    }


@router.get("")
def list_rules(db: Db, user: StaffUser) -> list[RuleOut]:
    usage = _usage(db)
    return [_out(r, usage) for r in db.scalars(select(Rule).order_by(Rule.id))]


def _loads_anyway(severity: RuleSeverity, asked: bool | None) -> bool:
    """Whether the records this rule flags still go into the .dat.

    Unsaid, the severity decides: an error rejects its records, a warning
    keeps them. That is the whole of what severity means to the file, so
    writing a rule is choosing one thing and not two.
    """
    return (severity is not RuleSeverity.error) if asked is None else asked


@router.post("", status_code=status.HTTP_201_CREATED)
def create_rule(body: RuleIn, db: Db, user: StaffUser, request: Request) -> RuleOut:
    include_in_dat = _loads_anyway(body.severity, body.include_in_dat)
    _require_sql(
        db,
        body.scope,
        body.component_id,
        body.business_object_id,
        body.sql,
        reason=body.reason,
        include_in_dat=include_in_dat,
    )
    rule = Rule(
        name=body.name,
        description=body.description,
        scope=body.scope,
        component_id=body.component_id if body.scope is RuleScope.component else None,
        business_object_id=(
            body.business_object_id if body.scope is RuleScope.business_object else None
        ),
        sql=body.sql.strip(),
        generated_by=body.generated_by,
        status=RuleStatus.draft,
        severity=body.severity,
        include_in_dat=include_in_dat,
        reason=body.reason,
        author_id=user.id,
        author_name=user.username,
    )
    db.add(rule)
    db.flush()
    audit.record(db, user, "create", "rule", rule.id, after=_snapshot(rule), request=request)
    return _out(rule, Counter())


@router.patch("/{rule_id}")
def update_rule(
    rule_id: int, body: RulePatch, db: Db, user: StaffUser, request: Request
) -> RuleOut:
    rule = _get(db, rule_id)
    _require_edit(user, rule)
    before = _snapshot(rule)
    if body.name is not None:
        rule.name = body.name
    if body.description is not None:
        rule.description = body.description
    # Where it is written for. A rule can be filed against the wrong thing as
    # easily as it can be written wrong, and the only way to fix that was to
    # delete it and write it again. Moving it is as material as changing the
    # SQL - what it reads changes under it - so it is verified against the new
    # reach and sent back to draft, below, for the same reason.
    moved = body.scope is not None and (
        body.scope != rule.scope
        or body.component_id != rule.component_id
        or body.business_object_id != rule.business_object_id
    )
    if moved and body.scope is not None:
        if rule.scope is RuleScope.common:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"{rule.name} is built in: it runs against every component as it is.",
            )
        rule.scope = body.scope
        rule.component_id = body.component_id
        rule.business_object_id = body.business_object_id
    severity = rule.severity if body.severity is None else body.severity
    # Unsent, the flag is unchanged - except when the severity itself is
    # changing, where keeping it would quietly make the new severity mean
    # something it does not: an error that loads its failures. Changing the
    # severity and the flag together still says exactly what was sent.
    include_in_dat = (
        _loads_anyway(severity, body.include_in_dat)
        if severity is not rule.severity
        else (rule.include_in_dat if body.include_in_dat is None else body.include_in_dat)
    )
    reason = rule.reason if body.reason is None else body.reason
    sql_changed = body.sql is not None and body.sql.strip() != rule.sql
    # The settings are checked against whichever SQL will be in force, which
    # is the new one when it is changing in the same request.
    if (
        moved
        or sql_changed
        or (severity, include_in_dat, reason)
        != (
            rule.severity,
            rule.include_in_dat,
            rule.reason,
        )
    ):
        if rule.scope is RuleScope.common and sql_changed:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Built-in rules are edited through their conditions (Phase 3).",
            )
        if rule.scope is not RuleScope.common:
            _require_sql(
                db,
                rule.scope,
                rule.component_id,
                rule.business_object_id,
                body.sql if sql_changed and body.sql is not None else rule.sql,
                reason=reason,
                include_in_dat=include_in_dat,
            )
    rule.severity, rule.include_in_dat, rule.reason = severity, include_in_dat, reason
    if sql_changed and body.sql is not None:
        rule.sql = body.sql.strip()
    if sql_changed or moved:
        # What was tested is gone - a new query, or the same one over other
        # rows - so testing starts again.
        rule.status = RuleStatus.draft
        rule.reviewed_by = ""
    db.flush()
    audit.record(
        db, user, "update", "rule", rule.id, before=before, after=_snapshot(rule), request=request
    )
    return _out(rule, _usage(db))


@router.delete("/{rule_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_rule(rule_id: int, db: Db, user: StaffUser, request: Request) -> None:
    rule = _get(db, rule_id)
    _require_edit(user, rule)
    if rule.scope is RuleScope.common:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"{rule.name} is built in and cannot be deleted."
        )
    audit.record(db, user, "delete", "rule", rule.id, before=_snapshot(rule), request=request)
    db.delete(rule)


def _table_out(table: rule_schema.Table) -> SchemaTableOut:
    """One table as the editor shows it: a row per column, saying what it is."""
    return SchemaTableOut(
        name=table.name,
        description=table.description,
        reference=table.reference,
        columns=[
            SchemaColumnOut(
                name=c.name,
                type=c.type,
                note=c.note,
                kind=rule_schema.column_kind(table, c),
                attribute=c.attribute,
                required=c.required,
                key=c.key,
            )
            for c in table.columns
        ],
    )


@router.get("/schema")
def schema(
    db: Db,
    user: StaffUser,
    component_id: Annotated[int | None, Query(alias="componentId")] = None,
    business_object_id: Annotated[int | None, Query(alias="businessObjectId")] = None,
    scope: RuleScope = RuleScope.component,
) -> RuleSchemaOut:
    """The tables a rule at this level may read, column by column.

    For one component that is its own table; wider, it is `staging` with the
    columns its reach has between them, each saying how much of the reach
    loads it.
    """
    built = scope_schema(db, scope, component_id, business_object_id)
    return RuleSchemaOut(
        component_id=component_id,
        scope=scope,
        business_object_id=business_object_id,
        staging_table=built.staging.name,
        tables=[_table_out(t) for t in rule_schema.shown_tables(built)],
        # The columns as the table has them, which is what the SQL beside the
        # reason names: an author writing {person_number} is reading the same
        # word in both boxes. The bookkeeping columns are left out - a reason
        # is about the record's own values, and the finding names the line.
        attributes=[c.name for c in built.staging.columns if c.attribute],
    )


@router.post("/verify")
def verify(body: SqlIn, db: Db, user: StaffUser) -> SqlVerdict:
    """The static checks, without saving: for the editor, as the author types.

    It also answers two things nothing else can. Which of the components in
    reach the rule fits, because that depends on the columns it happens to
    name. And what the query returns, which is what a reason may fill in: a
    rule written for every component cannot be offered a list of columns from
    the catalog, since the component it runs against decides what it has.
    """
    schema = scope_schema(db, body.scope, body.component_id, body.business_object_id)
    verdict = rule_schema.verify(body.sql, schema)
    out = SqlVerdict(
        ok=verdict.ok,
        errors=verdict.errors,
        warnings=verdict.warnings,
        tables=verdict.tables,
        outputs=sorted(rule_schema.output_names(body.sql) or ()),
    )
    if body.scope is not RuleScope.component and verdict.ok:
        reach = in_reach(db, body.scope, body.business_object_id)
        fits = fitting(db, body.sql, reach)
        out.reach = len(reach)
        out.fits = [c.name for c in fits]
    return out


def _trial_component(
    db: Session,
    scope: RuleScope,
    own_component_id: int | None,
    business_object_id: int | None,
    workspace: Workspace,
    chosen_id: int | None,
) -> CatalogComponent:
    """Which component's rows a trial reads.

    A component rule has one and only one. A rule written wider - a business
    object's, or the catalog's - runs against each component in its reach that
    has the columns it names, so the trial has to be told which of them to
    read; the caller's dropdown offers only the ones in reach.
    """
    wanted = own_component_id if scope is RuleScope.component else chosen_id
    if wanted is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "This rule reaches more than one component: choose which one's rows to test against",
        )
    component = _component(db, workspace, wanted)
    if scope is RuleScope.business_object and component.business_object_id != business_object_id:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"{component.name} is not under this rule's business object"
        )
    return component


def _rows_to_try(
    db: Session,
    user: StaffUser,
    request: Request,
    workspace: Workspace,
    component: CatalogComponent,
) -> int:
    """Make sure there are rows to try the SQL on, and say how many were made.

    A rule is tried against what a workspace has staged, and a component
    nobody has transformed has nothing staged at all: the table is not there,
    and SQL that fails on a missing table says nothing about the rule. So the
    trial transforms it first, exactly as the analyst would have, and reports
    how many rows that was.

    Only when there is nothing usable to read. A component already staged
    whole is left alone: transforming again clears what was validated and
    what was reviewed, and trying a rule is no reason to undo either.
    """
    staged = staging.count(db, workspace.id, component)
    if staged and not staging.completeness(db, workspace.id, component):
        return 0
    return run_transform(workspace.id, component.id, db, user, request).rows


def _against_workspace(
    db: Session,
    user: StaffUser,
    request: Request,
    limits: sandbox.Limits,
    *,
    sql: str,
    scope: RuleScope,
    own_component_id: int | None,
    business_object_id: int | None,
    where: RuleTestIn,
) -> tuple[rule_schema.Verification, dict[str, Any]]:
    """The SQL over a workspace's own staged rows, the way a run reads them.

    The same schema, the same view onto `ws_<id>.stg_<component>`, the same
    lookups and reference tables, the same sandbox role under the same limits
    - everything a run does except writing a run down. What comes back is what
    the SQL flagged, so "it compiles" and "it finds the right records" stop
    being the same answer.
    """
    workspace = require_workspace(db, user, where.workspace_id or 0)
    component = _trial_component(
        db, scope, own_component_id, business_object_id, workspace, where.component_id
    )
    transformed = _rows_to_try(db, user, request, workspace, component)
    schema = workspace_schema(db, workspace.id, component)
    verdict = rule_schema.verify(sql, schema)
    found: dict[str, Any] = {
        "workspace_name": workspace.name,
        "component": component.name,
        "transformed": transformed,
    }
    if not verdict.ok:
        return verdict, found
    _, lookups = _lookups(db, workspace.pod_id, component, schema.staging)
    references = reports.references_for(db, workspace.pod_id, schema)
    if lookups is not None:
        references.append(lookups)
    staged = _staging(db, workspace.id, component, schema)
    result = sandbox.run(
        db.get_bind(),  # type: ignore[arg-type]
        [*staged.staged, *references],
        {"rule": sql},
        limits,
    )["rule"]
    if not result.ok:
        verdict.ok = False
        verdict.errors.append(f"It doesn't run: {result.error}")
        return verdict, found
    return verdict, {
        **found,
        "records": staged.records,
        "flagged": result.total,
        "columns": result.columns,
        "sample": result.sample,
        "capped": len(result.sample) < result.total,
    }


@router.post("/trial")
def trial(
    body: SqlTrialIn, db: Db, user: StaffUser, request: Request, limits: SandboxLimits
) -> TrialOut:
    """SQL that is not a rule yet, over a workspace's rows.

    The create dialog tries what has been typed before anybody saves it, so a
    rule can be written against the records it is meant to catch rather than
    written, saved, tested and then written again.
    """
    if body.workspace_id is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Choose a workspace to try this SQL against"
        )
    verdict, found = _against_workspace(
        db,
        user,
        request,
        limits,
        sql=body.sql,
        scope=body.scope,
        own_component_id=body.component_id,
        business_object_id=body.business_object_id,
        where=body,
    )
    return TrialOut(
        ok=verdict.ok,
        errors=verdict.errors,
        warnings=verdict.warnings,
        tables=verdict.tables,
        **found,
    )


@router.post("/{rule_id}/test")
def test_rule(
    rule_id: int,
    db: Db,
    user: StaffUser,
    request: Request,
    limits: SandboxLimits,
    body: RuleTestIn | None = None,
) -> RuleCheck:
    rule = _get(db, rule_id)
    found: dict[str, Any] = {}
    if rule.scope is RuleScope.common:
        # Generated per component when it runs, from that component's schema.
        verdict = rule_schema.Verification(True)
    elif body is not None and body.workspace_id is not None:
        verdict, found = _against_workspace(
            db,
            user,
            request,
            limits,
            sql=rule.sql,
            scope=rule.scope,
            own_component_id=rule.component_id,
            business_object_id=rule.business_object_id,
            where=body,
        )
    else:
        schema = scope_schema(db, rule.scope, rule.component_id, rule.business_object_id)
        verdict = validation.test_rule(
            db.get_bind(),  # type: ignore[arg-type]
            rule.sql,
            schema,
            limits,
        )
    if verdict.ok and rule.status is RuleStatus.draft:
        rule.status = RuleStatus.configured
        audit.record(
            db, user, "test", "rule", rule.id, after={"status": rule.status.value}, request=request
        )
    return RuleCheck(
        ok=verdict.ok,
        errors=verdict.errors,
        warnings=verdict.warnings,
        tables=verdict.tables,
        status=rule.status,
        **found,
    )


@router.post("/{rule_id}/approve")
def approve_rule(
    rule_id: int, body: ReviewIn, db: Db, admin: AdminUser, request: Request
) -> RuleOut:
    rule = _get(db, rule_id)
    if rule.status is RuleStatus.draft:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{rule.name} has not been tested yet.")
    if rule.status is RuleStatus.approved:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{rule.name} is already approved.")
    rule.status = RuleStatus.approved
    rule.reviewed_by = admin.username
    rule.review_note = body.note
    audit.record(db, admin, "approve", "rule", rule.id, after=_snapshot(rule), request=request)
    return _out(rule, _usage(db))


@router.post("/{rule_id}/reject")
def reject_rule(
    rule_id: int, body: ReviewIn, db: Db, admin: AdminUser, request: Request
) -> RuleOut:
    if not body.note:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Say what needs changing.")
    rule = _get(db, rule_id)
    if rule.status is not RuleStatus.configured:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "Only a rule awaiting approval can be sent back."
        )
    rule.status = RuleStatus.draft
    rule.reviewed_by = admin.username
    rule.review_note = body.note
    audit.record(
        db, admin, "send back", "rule", rule.id, after={"note": body.note}, request=request
    )
    return _out(rule, _usage(db))
