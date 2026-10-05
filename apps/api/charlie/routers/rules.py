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
"""

from collections import Counter
from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.auth.directory import Account
from charlie.models import CatalogComponent, Role, Rule, RuleScope, RuleStatus, WorkspaceRule
from charlie.routers.runs import SandboxLimits, catalog_schema
from charlie.schemas.core import ReviewIn, RuleCheck, RuleIn, RuleOut, RulePatch
from charlie.schemas.runs import RuleSchemaOut, SqlIn, SqlVerdict
from charlie.services import audit, rule_schema, validation
from charlie.services.queries import count_by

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


def _require_sql(db: Session, component_id: int | None, sql: str) -> None:
    schema = catalog_schema(db, _catalog_component(db, component_id))
    verdict = rule_schema.verify(sql, schema)
    if not verdict.ok:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"SQL rejected: {' '.join(verdict.errors)}"
        )


def _snapshot(rule: Rule) -> dict[str, object]:
    return {"name": rule.name, "status": rule.status.value, "sql": rule.sql}


@router.get("")
def list_rules(db: Db, user: StaffUser) -> list[RuleOut]:
    usage = _usage(db)
    return [_out(r, usage) for r in db.scalars(select(Rule).order_by(Rule.id))]


@router.post("", status_code=status.HTTP_201_CREATED)
def create_rule(body: RuleIn, db: Db, user: StaffUser, request: Request) -> RuleOut:
    _require_sql(db, body.component_id, body.sql)
    rule = Rule(
        name=body.name,
        description=body.description,
        scope=RuleScope.component,
        component_id=body.component_id,
        sql=body.sql.strip(),
        generated_by=body.generated_by,
        status=RuleStatus.draft,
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
    if body.sql is not None and body.sql.strip() != rule.sql:
        if rule.scope is RuleScope.common:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                "Built-in rules are edited through their conditions (Phase 3).",
            )
        _require_sql(db, rule.component_id, body.sql)
        rule.sql = body.sql.strip()
        # The tested version is gone, so testing starts again.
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


@router.get("/schema")
def schema(
    component_id: Annotated[int, Query(alias="componentId")], db: Db, user: StaffUser
) -> RuleSchemaOut:
    """The tables a rule for this component may read, as DDL."""
    built = catalog_schema(db, _catalog_component(db, component_id))
    return RuleSchemaOut(
        component_id=component_id,
        staging_table=built.staging.name,
        ddl=rule_schema.render_ddl(built),
    )


@router.post("/verify")
def verify(body: SqlIn, db: Db, user: StaffUser) -> SqlVerdict:
    """The static checks, without saving: for the editor, as the author types."""
    verdict = rule_schema.verify(
        body.sql, catalog_schema(db, _catalog_component(db, body.component_id))
    )
    return SqlVerdict(
        ok=verdict.ok, errors=verdict.errors, warnings=verdict.warnings, tables=verdict.tables
    )


@router.post("/{rule_id}/test")
def test_rule(
    rule_id: int, db: Db, user: StaffUser, request: Request, limits: SandboxLimits
) -> RuleCheck:
    rule = _get(db, rule_id)
    if rule.scope is RuleScope.component:
        schema = catalog_schema(db, _catalog_component(db, rule.component_id))
        verdict = validation.test_rule(
            db.get_bind(),  # type: ignore[arg-type]
            rule.sql,
            schema,
            limits,
        )
    else:
        # Generated per component when it runs, from that component's schema.
        verdict = rule_schema.Verification(True)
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
