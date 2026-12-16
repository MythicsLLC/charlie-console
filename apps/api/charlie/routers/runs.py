"""Validate a component, run its rules, and read run history.

Validate and Run rules are for anyone working in the workspace; a run is
recorded either way, with every check's outcome and up to the row cap of
flagged records as evidence. Run history shows administrators every run and
analysts the runs in their workspaces.
"""

from collections.abc import Collection
from datetime import UTC, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth.deps import Db, StaffUser
from charlie.config import Settings, get_settings
from charlie.models import (
    CatalogComponent,
    CheckStatus,
    ComponentAttribute,
    ComponentProgress,
    PodAttributeLookup,
    Rule,
    RuleScope,
    RuleStatus,
    Run,
    RunKind,
    RunResult,
    RunStatus,
    Workspace,
    WorkspaceComponent,
    WorkspaceRule,
)
from charlie.routers.journey import _component, workspace_shapes
from charlie.schemas.runs import CheckOut, RunOut, RunSummary
from charlie.services import (
    audit,
    binds,
    common_rules,
    pod_attributes,
    reports,
    rule_schema,
    sandbox,
    staging,
    validation,
)
from charlie.services.access import require_workspace, workspaces_query

router = APIRouter(prefix="/api", tags=["runs"])

HISTORY_LIMIT = 200


def get_limits(settings: Annotated[Settings, Depends(get_settings)]) -> sandbox.Limits:
    return sandbox.Limits(
        settings.sandbox_password, settings.sandbox_timeout_ms, settings.sandbox_row_cap
    )


SandboxLimits = Annotated[sandbox.Limits, Depends(get_limits)]


def module_of(component: CatalogComponent) -> str:
    return component.business_object.module.name


def workspace_schema(
    db: Session, workspace_id: int, component: CatalogComponent
) -> rule_schema.RuleSchema:
    """The schema as this workspace loads the component: its overrides
    applied, its pod's extra segments included, and every column named as the
    registry named it in the table itself (`journey.workspace_shapes`)."""
    return rule_schema.build(
        component.name,
        module_of(component),
        workspace_shapes(db, workspace_id, component.id),
        reports.report_tables(db),
    )


def catalog_schema(db: Session, component: CatalogComponent) -> rule_schema.RuleSchema:
    """The schema from the catalog's defaults, for work outside a workspace."""
    attrs = [
        rule_schema.AttrShape(a.name, a.data_type, a.required, a.key)
        for a in db.scalars(
            select(ComponentAttribute)
            .where(ComponentAttribute.component_id == component.id)
            .order_by(ComponentAttribute.position, ComponentAttribute.id)
        )
        if a.included
    ]
    return rule_schema.build(component.name, module_of(component), attrs, reports.report_tables(db))


def _rules(
    db: Session,
    workspace_id: int,
    component_id: int,
    staging: rule_schema.Table,
    lookups: Collection[str] = (),
) -> list[validation.RuleToRun]:
    attached = db.scalars(
        select(Rule)
        .join(WorkspaceRule, WorkspaceRule.rule_id == Rule.id)
        .where(
            WorkspaceRule.workspace_id == workspace_id,
            WorkspaceRule.component_id == component_id,
            WorkspaceRule.active,
            Rule.status == RuleStatus.approved,
        )
        .order_by(Rule.id)
    )
    out: list[validation.RuleToRun] = []
    for r in attached:
        if r.scope is not RuleScope.common:
            # Written SQL, and the reason its author wrote with it. The bind
            # variables are filled in here, with the values the library
            # configured them with: the run, the sandbox and the SQL written
            # down against the result are then the one text, and no later
            # reader has to know a brace was ever in it
            # (`charlie.services.binds`).
            out.append(
                validation.RuleToRun(
                    r.id,
                    r.name,
                    binds.expand(r.sql, binds.of(r.binds)),
                    severity=r.severity,
                    include_in_dat=r.include_in_dat,
                    reason=r.reason,
                )
            )
            continue
        # A built-in, generated for this component from its own shape. It
        # becomes one check per column it is about, each reporting under the
        # rule's name and giving its own reason; a kind with nothing to check
        # here still has to be reported, as the skipped rule it is.
        parts = common_rules.parts_for(r.kind, staging, lookups)
        if not parts:
            out.append(validation.RuleToRun(r.id, r.name, None, r.kind))
            continue
        out.extend(
            validation.RuleToRun(
                r.id,
                r.name,
                part.sql,
                r.kind,
                part.subject,
                r.severity,
                r.include_in_dat,
                # The author's own reason wins: a rule edited to say something
                # better than the generated sentence should say it.
                r.reason or part.reason,
            )
            for part in parts
        )
    return out


def _names(db: Session, runs: list[Run]) -> tuple[dict[int, str], dict[int, str]]:
    workspaces = {
        w.id: w.name
        for w in db.scalars(
            select(Workspace).where(Workspace.id.in_({r.workspace_id for r in runs}))
        )
    }
    components = {
        c.id: c.name
        for c in db.scalars(
            select(CatalogComponent).where(CatalogComponent.id.in_({r.component_id for r in runs}))
        )
    }
    return workspaces, components


def _summary(run: Run, workspaces: dict[int, str], components: dict[int, str]) -> RunSummary:
    out = RunSummary.model_validate(run)
    out.workspace_name = workspaces.get(run.workspace_id, "")
    out.component_name = components.get(run.component_id, "")
    return out


def run_out(db: Session, run: Run) -> RunOut:
    workspaces, components = _names(db, [run])
    summary = _summary(run, workspaces, components)
    # `CheckOut.excluded` counts the lines rather than listing them: the
    # browser shows how many records the file leaves out, and the .dat is
    # built from the run itself, not from the page.
    results = [CheckOut.model_validate(r) for r in run.results]
    return RunOut(
        **summary.model_dump(),
        results=results,
        warnings=sum(r.findings for r in run.results if r.status is CheckStatus.warned),
        excluded=len(
            {int(line) for r in run.results if not r.include_in_dat for line in r.excluded or []}
        ),
    )


def _staging(
    db: Session, workspace_id: int, component: CatalogComponent, schema: rule_schema.RuleSchema
) -> validation.Staging:
    """What the run has to know about the staged rows.

    PostgreSQL reads them where they are, through a view the run owns, so
    nothing is copied and no grant on the workspace's schema is needed.
    SQLite has neither, and the sandbox holds a copy there, as
    `services/sandbox` says it does: a stand-in for the tests.
    """
    link = db.get(WorkspaceComponent, (workspace_id, component.id))
    if link is None:  # `_component` has already required it of the workspace
        raise HTTPException(status.HTTP_409_CONFLICT, f"{component.name} is not in this workspace")
    found = validation.Staging(
        records=link.staged_rows,
        unreadable_count=link.staged_unreadable,
        unreadable=[[str(cell) for cell in row] for row in link.staged_unreadable_sample or []],
    )
    if db.get_bind().dialect.name == "postgresql":
        source = staging.source_of(db, workspace_id, component)
        found.customer = sandbox.Staged(schema.staging, source=source)
        if schema.portable:
            # The same table, named again. A rule written for a business
            # object reads `staging` and gets these rows, and the SQL that
            # was approved is the SQL that runs.
            found.portable = sandbox.Staged(schema.portable, source=source)
        return found
    rows = staging.sandbox_rows(db, workspace_id, component, schema.staging)
    found.customer = sandbox.Staged(schema.staging, rows)
    if schema.portable:
        found.portable = sandbox.Staged(schema.portable, rows)
    return found


def _lookups(
    db: Session,
    pod_id: int | None,
    component: CatalogComponent,
    staging_table: rule_schema.Table,
) -> tuple[list[str], sandbox.Staged | None]:
    """The attributes this component binds to a lookup, and the permitted
    values behind them staged for the run.

    The pod answers per attribute, so the values are gathered under the
    attribute's name rather than the lookup's: an attribute bound to two
    lookups takes both their values, which is what the workspace's own popup
    shows for it.

    An attribute the pod has no values for is left out of both halves. The
    check is generated from the first, so nothing is checked for it - the
    alternative, an empty permitted set, would call every value it holds
    wrong on the strength of a report nobody has run.

    Every column of `rule_schema.ATTRIBUTE_LOOKUPS` is staged, not only the
    two the generated check reads: an authored rule may name this table, and
    what it is shown in the schema has to be what it can read. The row is the
    pod's own (`code_name`, `meaning`, `enabled_flag`, and `table_name` for
    which report it came from), under the attribute whose lookup brought it -
    so an attribute bound to two lookups takes a row from each, and a lookup
    serving two attributes answers under both names.
    """
    names = [c.attribute for c in staging_table.columns if c.attribute]
    resolved = pod_attributes.resolve(
        db, pod_id, component.business_object.name, component.name, names
    )
    codes = {name: r.lookups for name, r in resolved.items() if r.lookups}
    if not codes:
        return [], None
    # `attribute_name` is left out: it is the pod's own view of which
    # attribute a row belongs to, and this table is keyed by the attribute
    # whose *binding* brought the row in, which `codes` already says.
    carried = tuple(
        c.name for c in common_rules.LOOKUPS.columns if c.name != rule_schema.LOOKUP_ATTRIBUTE
    )
    rows = db.execute(
        select(*(getattr(PodAttributeLookup, name) for name in carried))
        .where(
            PodAttributeLookup.pod_id == pod_id,
            PodAttributeLookup.code_name.in_({c for cs in codes.values() for c in cs}),
            PodAttributeLookup.value != "",
        )
        .distinct()
    )
    # Keyed by the lookup, so one pass over the pod's rows serves however many
    # attributes bind to it, and a value the report returned twice is staged
    # once (`.distinct()` above covers the whole row, this the key).
    by_code: dict[str, dict[str, dict[str, Any]]] = {}
    for row in rows:
        carries = dict(zip(carried, row, strict=True))
        by_code.setdefault(carries["code_name"], {}).setdefault(carries["value"], carries)

    staged: list[dict[str, Any]] = []
    checked: list[str] = []
    for name, wanted in codes.items():
        found = [row for code in wanted for row in by_code.get(code, {}).values()]
        if not found:
            continue
        checked.append(name)
        staged.extend(
            {rule_schema.LOOKUP_ATTRIBUTE: name, **row}
            for row in sorted(found, key=lambda r: (r["code_name"], r["value"]))
        )
    if not checked:
        return [], None
    return checked, sandbox.Staged(common_rules.LOOKUPS, staged)


def _execute(
    workspace_id: int,
    component_id: int,
    kind: RunKind,
    db: Session,
    user: StaffUser,
    request: Request,
    limits: sandbox.Limits,
) -> RunOut:
    workspace = require_workspace(db, user, workspace_id)
    component = _component(db, workspace, component_id)
    # The rows are the workspace's own table, written whole by the transform.
    # A set that is not whole stops the run: reporting a run over fewer
    # records than the analyst transformed is worse than not running, and is
    # what the row-count fallback this replaced did when it guessed wrong.
    refusal = staging.completeness(db, workspace.id, component)
    if refusal:
        raise HTTPException(status.HTTP_409_CONFLICT, refusal)
    schema = workspace_schema(db, workspace.id, component)
    started = datetime.now(UTC)
    run = Run(
        workspace_id=workspace.id,
        component_id=component.id,
        kind=kind,
        status=RunStatus.failed,
        executed_by_id=user.id,
        executed_by=user.username,
        started_at=started,
    )
    db.add(run)
    db.flush()  # the run's id names this load
    # The pod's permitted lookup values, staged beside the reference tables:
    # Validate checks every value against the lookup its attribute is bound
    # to, and an attached copy of the lookup rule reads the same data.
    checked, staged_lookups = _lookups(db, workspace.pod_id, component, schema.staging)
    # What the pod has, by name, and how to stage the few of them the checks
    # turn out to read. The rows are fetched after the rules are verified,
    # because that is when it is known which tables anything looks at
    # (`validation.Reference`).
    available = reports.reference_names(db, workspace.pod_id, schema)
    if staged_lookups is not None:
        available.add(staged_lookups.table.name)

    def stage(wanted: Collection[str]) -> list[sandbox.Staged]:
        out = reports.references_for(db, workspace.pod_id, schema, wanted)
        if staged_lookups is not None and staged_lookups.table.name in wanted:
            out = [s for s in out if s.table.name != staged_lookups.table.name]
            out.append(staged_lookups)
        return out

    outcome = validation.execute(
        db.get_bind(),  # type: ignore[arg-type]
        schema,
        _staging(db, workspace.id, component, schema),
        _rules(db, workspace.id, component.id, schema.staging, checked),
        limits,
        built_in=kind is RunKind.validate,
        references=validation.Reference(frozenset(available), stage),
        lookups=checked,
    )
    run.status, run.records, run.findings = outcome.status, outcome.records, outcome.findings
    run.finished_at = datetime.now(UTC)
    run.results = [
        RunResult(
            position=i,
            rule_id=c.rule_id,
            name=c.name,
            status=c.status,
            findings=c.findings,
            message=c.message,
            sql=c.sql,
            columns=c.columns,
            sample=c.sample,
            # What the rule said at the moment it ran. The .dat is built from
            # this, so a rule edited afterwards does not change what a run
            # already decided about these records.
            severity=c.severity.value,
            include_in_dat=c.include_in_dat,
            reasons=c.reasons,
            reason=c.reason,
            flagged=c.flagged,
            excluded=c.excluded,
        )
        for i, c in enumerate(outcome.checks)
    ]
    if kind is RunKind.validate:
        progress = db.get(ComponentProgress, (workspace.id, component.id))
        if progress is not None:
            progress.validated_at = run.finished_at if outcome.status is RunStatus.passed else None
    audit.record(
        db,
        user,
        "validate" if kind is RunKind.validate else "run rules",
        "component",
        f"{workspace.id}/{component.id}",
        # Counts only: findings hold customer data, and live in run_results.
        after={
            "run": run.id,
            "status": outcome.status.value,
            "records": outcome.records,
            "findings": outcome.findings,
            "warnings": outcome.warnings,
            "excluded": len(outcome.excluded),
        },
        request=request,
    )
    db.flush()
    return run_out(db, run)


@router.post(
    "/workspaces/{workspace_id}/components/{component_id}/validate",
    status_code=status.HTTP_201_CREATED,
)
def validate(
    workspace_id: int,
    component_id: int,
    db: Db,
    user: StaffUser,
    request: Request,
    limits: SandboxLimits,
) -> RunOut:
    return _execute(workspace_id, component_id, RunKind.validate, db, user, request, limits)


@router.post(
    "/workspaces/{workspace_id}/components/{component_id}/run-rules",
    status_code=status.HTTP_201_CREATED,
)
def run_rules(
    workspace_id: int,
    component_id: int,
    db: Db,
    user: StaffUser,
    request: Request,
    limits: SandboxLimits,
) -> RunOut:
    return _execute(workspace_id, component_id, RunKind.rules, db, user, request, limits)


def _history(db: Session, user: StaffUser) -> list[Run]:
    visible = workspaces_query(user).with_only_columns(Workspace.id).order_by(None)
    return list(
        db.scalars(
            select(Run)
            .where(Run.workspace_id.in_(visible))
            .order_by(Run.started_at.desc(), Run.id.desc())
            .limit(HISTORY_LIMIT)
        )
    )


@router.get("/workspaces/{workspace_id}/components/{component_id}/runs")
def component_runs(
    workspace_id: int, component_id: int, db: Db, user: StaffUser
) -> list[RunSummary]:
    workspace = require_workspace(db, user, workspace_id)
    _component(db, workspace, component_id)
    runs = list(
        db.scalars(
            select(Run)
            .where(Run.workspace_id == workspace.id, Run.component_id == component_id)
            .order_by(Run.started_at.desc(), Run.id.desc())
            .limit(HISTORY_LIMIT)
        )
    )
    workspaces, components = _names(db, runs)
    return [_summary(r, workspaces, components) for r in runs]


@router.get("/runs")
def runs(db: Db, user: StaffUser) -> list[RunSummary]:
    history = _history(db, user)
    workspaces, components = _names(db, history)
    return [_summary(r, workspaces, components) for r in history]


@router.get("/runs/{run_id}")
def run_detail(run_id: int, db: Db, user: StaffUser) -> RunOut:
    run = db.get(Run, run_id)
    # The same answer whether it doesn't exist or isn't yours.
    if (
        run is None
        or db.scalar(workspaces_query(user).where(Workspace.id == run.workspace_id)) is None
    ):
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Run not found")
    return run_out(db, run)
