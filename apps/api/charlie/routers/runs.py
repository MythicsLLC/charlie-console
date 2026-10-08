"""Validate a component, run its rules, and read run history.

Validate and Run rules are for anyone working in the workspace; a run is
recorded either way, with every check's outcome and up to the row cap of
flagged records as evidence. Run history shows administrators every run and
analysts the runs in their workspaces.
"""

from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth.deps import Db, StaffUser
from charlie.config import Settings, get_settings
from charlie.models import (
    CatalogComponent,
    ComponentAttribute,
    ComponentProgress,
    Rule,
    RuleScope,
    RuleStatus,
    Run,
    RunKind,
    RunResult,
    RunStatus,
    Workspace,
    WorkspaceRule,
)
from charlie.routers.journey import _component, _transformed, effective_attributes
from charlie.schemas.runs import CheckOut, RunOut, RunSummary
from charlie.services import (
    audit,
    common_rules,
    customer_data,
    reports,
    rule_schema,
    sandbox,
    validation,
)
from charlie.services import transform as tx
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
    """The schema as this workspace loads the component (its overrides applied)."""
    attrs = [
        rule_schema.AttrShape(a.name, a.data_type, a.required, a.key)
        for a in effective_attributes(db, workspace_id, component.id)
        if a.included
    ]
    return rule_schema.build(component.name, module_of(component), attrs, reports.report_tables(db))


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
    db: Session, workspace_id: int, component_id: int, staging: rule_schema.Table
) -> list[validation.RuleToRun]:
    rules = db.scalars(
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
    return [
        validation.RuleToRun(r.id, r.name, r.sql)
        if r.scope is RuleScope.component
        else validation.RuleToRun(r.id, r.name, common_rules.sql_for(r.kind, staging), r.kind)
        for r in rules
    ]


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
    return RunOut(**summary.model_dump(), results=[CheckOut.model_validate(r) for r in run.results])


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
    headers, rows = customer_data.mapped_rows(db, workspace.id, component.id)
    progress = db.get(ComponentProgress, (workspace.id, component.id))
    expected = progress.transformed_rows if progress else 0
    # Empty: nothing landed yet, or a build before a0017 transformed this
    # component. Short of what the transform wrote: the mapped set is not the
    # whole of it, and staging it would report a run over fewer records than
    # the analyst transformed — which is what a0017's update-in-place write
    # did until `customer_data.write_mapped` replaced the set instead. Either
    # way the transformed file is still there and is the whole of it.
    if not rows or (expected and len(rows) != expected):
        headers, rows = tx.rows_from_xlsx(_transformed(db, workspace, component))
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
    staging = validation.stage(schema, headers, rows, f"run-{run.id}")
    outcome = validation.execute(
        db.get_bind(),  # type: ignore[arg-type]
        schema,
        staging,
        _rules(db, workspace.id, component.id, schema.staging),
        limits,
        built_in=kind is RunKind.validate,
        references=reports.references_for(db, workspace.pod_id, schema),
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
