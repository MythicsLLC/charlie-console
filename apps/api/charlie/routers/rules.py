"""The rule library.

Anyone on staff may write a rule; it starts as a draft. "Test" checks it and
moves it to configured (awaiting approval); an administrator approves it or
sends it back with a note - a draft included, so a rule can be returned to its
author before anybody has run it. What is never approved is a rule no test has
passed: approving a draft is refused here, and the console tests it against
its component's schema on the way in rather than making an administrator ask
for that test by hand. Changing a rule's SQL resets it to draft, so what was
approved is always what runs. Authors manage their own rules until approval;
administrators manage any. Built-in common rules can't be deleted.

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

A rule is written at one of four levels. For one component, where its SQL
names that component's own table. For a business object, for a module, or for
the whole catalog, where it names `staging` - the component being validated,
whichever one that is. At any level it may write `{component}` instead of
either name: the table holding the rows being validated, filled in when the
rule is checked and again when it runs, so a rule refiled from one component
to another needs no edit to its SQL.

Which components a wider rule reaches is not something it declares: it is
offered to the ones whose columns it names and withheld from the rest, and
the editor says how many that is before anyone approves it.

Changing one of the three does not send the rule back to draft, as changing
the SQL does. What was approved is the logic, and that is untouched; the three
are policy over it, they are checked against that same approved SQL on the way
in, and on an approved rule only an administrator can change them at all.

A rule also declares its **bind variables**: the values it compares against,
named in its SQL in braces beside `{component}` rather than written into it
(`charlie.services.binds`). A rule looking for `'HIRE'` holds one customer's
word for a hire, and the next customer's word is different; naming it means
the logic is written once. Each variable carries a description of what it is
for and the value it is configured with, and that value is filled in - as a
literal, never as SQL - everywhere the query is read: saved, verified, laid
out, tested and run. Which is why a value is policy like the three above and
not logic: changing one does not send the rule back to draft, and a single
test may be run with somebody else's words without the rule becoming a rule
about them.

A variable is configured here and only here. Every workspace the rule runs in
reads the same value, because the rule is one check and what it compares
against is part of what was reviewed: a workspace that needed other codes
would be running something nobody approved. Which customer's words they are
is a question for whoever maintains the rule.

Finally, a rule can leave as a **file** and arrive as one
(`charlie.services.rule_bundle`): the query, what its findings mean, its
variables, and the catalog names saying what it is written for - never an id,
which would land at the other end on whatever happened to be numbered that.
A library of checks is work, and work that exists only inside one console
cannot be reviewed in a pull request, kept in Git, or carried to the next
project. What a file cannot carry is standing: an imported rule is checked
here, against this catalog, and arrives as a draft whatever it was where it
came from.
"""

import json
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, File, HTTPException, Query, Request, Response, UploadFile, status
from pydantic import ValidationError
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.auth.directory import Account
from charlie.models import (
    AuditEvent,
    CatalogBusinessObject,
    CatalogComponent,
    CatalogModule,
    ComponentAttribute,
    Pod,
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
    ImportVerdict,
    ReviewIn,
    RuleBind,
    RuleBulkIn,
    RuleBulkOut,
    RuleBundle,
    RuleCheck,
    RuleEventOut,
    RuleImportIn,
    RuleImportItem,
    RuleImportOut,
    RuleImportPlanOut,
    RuleIn,
    RuleOut,
    RulePatch,
    RulePortable,
    RuleSkipped,
    RuleTestIn,
    RuleUsageOut,
    SqlTrialIn,
    TrialOut,
)
from charlie.schemas.runs import (
    RuleSchemaOut,
    SchemaColumnOut,
    SchemaTableOut,
    SqlIn,
    SqlOut,
    SqlVerdict,
)
from charlie.services import (
    assistant,
    audit,
    files,
    reasons,
    reports,
    rule_bundle,
    rule_schema,
    rule_sheet,
    sandbox,
    sql_check,
    staging,
    validation,
)
from charlie.services import binds as bind_vars
from charlie.services.access import require_workspace, workspaces_query
from charlie.services.queries import count_by
from charlie.services.rule_schema import AttrShape, RuleSchema

router = APIRouter(prefix="/api/rules", tags=["rules"])


def _usage(db: Session) -> Counter[int]:
    return count_by(db, select(WorkspaceRule.rule_id, func.count()).group_by(WorkspaceRule.rule_id))


def _out(rule: Rule, usage: Counter[int]) -> RuleOut:
    out = RuleOut.model_validate(rule)
    out.usage = usage[rule.id]
    return out


# What a tick means when the library has moved under it. Said once, because
# both bulk actions say it and it is the only one they invent.
GONE = "It is not in the library any more. Reload and look again."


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


def _module(db: Session, module_id: int | None) -> CatalogModule:
    module = db.get(CatalogModule, module_id) if module_id is not None else None
    if module is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That module is not in the catalog")
    return module


def _under(module: CatalogModule) -> list[CatalogComponent]:
    """Every component in the module, in catalog order. Both relationships are
    ordered by position, so this is the tree read top to bottom."""
    return [c for bo in module.business_objects for c in bo.components]


@dataclass(frozen=True)
class Reach:
    """What a rule is written for: the level, and the one thing at that level.

    Four ids would otherwise travel together through every function that has
    to know what a rule reads, and three of them are null at any moment.
    """

    scope: RuleScope
    component_id: int | None = None
    business_object_id: int | None = None
    module_id: int | None = None

    @classmethod
    def of(cls, thing: Any) -> "Reach":
        """A rule's own reach, or the one a request names: both say it the
        same way, which is what lets one path verify a saved rule and a
        request that is not a rule yet."""
        return cls(
            thing.scope,
            thing.component_id,
            thing.business_object_id,
            getattr(thing, "module_id", None),
        )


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


def scope_schema(db: Session, reach: Reach) -> RuleSchema:
    """What a rule at this level is written against.

    One component's own table, or - for the levels that reach further - the
    portable `staging`, carrying the columns the components in reach have
    between them.
    """
    if reach.scope is RuleScope.component:
        return catalog_schema(db, _catalog_component(db, reach.component_id))
    if reach.scope is RuleScope.business_object:
        bo = _business_object(db, reach.business_object_id)
        return rule_schema.build_portable(
            f"any component of {bo.name}",
            bo.module.name,
            _shapes(db, list(bo.components), shared=False),
            reports.report_tables(db),
        )
    if reach.scope is RuleScope.module:
        module = _module(db, reach.module_id)
        return rule_schema.build_portable(
            f"any component in {module.name}",
            # The module's own reference tables: its components are the ones
            # that will run this, whichever business object they sit in.
            module.name,
            # Not `shared`: the business objects under a module differ, and an
            # attribute only one of them loads is still a column the rule may
            # name. The components it does not fit withhold it on their own.
            _shapes(db, _under(module), shared=False),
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


def in_reach(db: Session, reach: Reach) -> list[CatalogComponent]:
    """Every component this rule could run against, before its SQL is read."""
    if reach.scope is RuleScope.business_object:
        return list(_business_object(db, reach.business_object_id).components)
    if reach.scope is RuleScope.module:
        return _under(_module(db, reach.module_id))
    return list(db.scalars(select(CatalogComponent).order_by(CatalogComponent.id)))


def fitting(db: Session, sql: str, components: list[CatalogComponent]) -> list[CatalogComponent]:
    """Those of them whose columns the rule actually names."""
    return [c for c in components if rule_schema.fits(sql, catalog_schema(db, c))]


def _binds(declared: list[RuleBind] | None) -> list[bind_vars.Bind]:
    """The bind variables a request declared, checked. A bad one is refused
    by name, because the name is what the author has to go and fix."""
    rows = [b.model_dump(mode="json", by_alias=True) for b in declared or []]
    try:
        return bind_vars.clean(rows)
    except bind_vars.Wrong as err:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(err)) from err


def _for_this_test(
    declared: Sequence[bind_vars.Bind], values: Mapping[str, str]
) -> list[bind_vars.Bind]:
    """The rule's bind variables with the values one test asks for.

    Nothing is saved: a value sent here is used for this run of the query and
    forgotten, which is how a rule is tried against a second customer's codes
    without being edited into a rule about them.
    """
    try:
        return bind_vars.with_values(declared, values)
    except bind_vars.Wrong as err:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(err)) from err


def _filled(sql: str, declared: Sequence[bind_vars.Bind]) -> str:
    """The SQL with every bind variable filled in, or a refusal naming the
    braces that stand for nothing - or the ones written inside quotes.

    Both checked before the parser sees it, because neither is something the
    parser can describe. A misspelt `{HireCode}` is answered with the name
    and the list of names there are; a quoted `'{HireCodes}'` with what the
    quotes do to it. Either way the author is told about the braces they
    typed, rather than about a line and column in a query they never wrote
    (`charlie.services.binds`).
    """
    if inside := bind_vars.quoted(sql or ""):
        found = sorted(set(inside), key=str.lower)
        values = [name for name in found if name.lower() not in bind_vars.RESERVED]
        # Only where a bind is one of them: the wildcard is a table, and
        # there is nothing to join it to.
        joined = (
            f" To use a value inside a longer piece of text, join it on: "
            f"'%' || {{{values[0]}}} || '%'."
            if values
            else ""
        )
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"{_braced(found)} {_is_are(found)} written inside quotes. A brace is filled in with "
            "SQL that is already written - a bind variable as a quoted value, {component} as the "
            "table's own quoted name - so quoting it again leaves text PostgreSQL cannot read. "
            f"Take the quotes off.{joined}",
        )
    held = {b.key for b in declared} | bind_vars.RESERVED
    unknown = sorted(
        {
            match.group(1)
            for match in bind_vars.PLACEHOLDER.finditer(sql or "")
            if match.group(1).lower() not in held
        },
        key=str.lower,
    )
    if unknown:
        names = ", ".join(b.name for b in declared)
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"The SQL names {_braced(unknown)}, which {_is_are(unknown)} not a bind variable of "
            + (f"this rule. It has: {names}." if names else "this rule, which has none."),
        )
    return bind_vars.expand(sql, declared)


def _require_sql(
    db: Session,
    reach: Reach,
    sql: str,
    *,
    declared: Sequence[bind_vars.Bind] = (),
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

    The bind variables are filled in first, with the values they are
    configured with: braces are not SQL, and what is checked has to be the
    query that will run (`charlie.services.binds`). A value is always a
    literal, so this reading holds for every other value the same rule may be
    given later.
    """
    schema = scope_schema(db, reach)
    sql = _filled(sql, declared)
    verdict = rule_schema.verify(sql, schema)
    if not verdict.ok:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, f"SQL rejected: {' '.join(verdict.errors)}"
        )
    # Read against the schema, so `{component}` is the table it stands for
    # here rather than text that will not parse: what the rule returns is
    # what the reason may fill in, wildcard or no wildcard.
    output = rule_schema.output_names(sql, schema)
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
    if reach.scope is not RuleScope.component and not fitting(db, sql, in_reach(db, reach)):
        where = _reach_name(db, reach)
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"No column this rule names is loaded by {where}, so it would never run. "
            "Name columns the components in reach have, or write it for one component.",
        )


def _reach_name(db: Session, reach: Reach) -> str:
    """What a wider rule reaches, as a sentence names it."""
    if reach.scope is RuleScope.business_object:
        return f"any component of {_business_object(db, reach.business_object_id).name}"
    if reach.scope is RuleScope.module:
        return f"any component in {_module(db, reach.module_id).name}"
    return "any component"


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
        "moduleId": rule.module_id,
        "sql": rule.sql,
        "binds": bind_vars.dumped(bind_vars.of(rule.binds)),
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
    declared = _binds(body.binds)
    _require_sql(
        db,
        Reach.of(body),
        body.sql,
        declared=declared,
        reason=body.reason,
        include_in_dat=include_in_dat,
    )
    rule = Rule(
        name=body.name,
        description=body.description,
        scope=body.scope,
        # Only the id its own level uses: a rule moved from one level to
        # another would otherwise keep the id it reached by before.
        component_id=body.component_id if body.scope is RuleScope.component else None,
        business_object_id=(
            body.business_object_id if body.scope is RuleScope.business_object else None
        ),
        module_id=body.module_id if body.scope is RuleScope.module else None,
        sql=body.sql.strip(),
        binds=bind_vars.dumped(declared),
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
    moved = body.scope is not None and Reach.of(body) != Reach.of(rule)
    if moved and body.scope is not None:
        if rule.scope is RuleScope.common:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                f"{rule.name} is built in: it runs against every component as it is.",
            )
        rule.scope = body.scope
        rule.component_id = body.component_id
        rule.business_object_id = body.business_object_id
        rule.module_id = body.module_id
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
    # The bind variables, as a set. Unsent, the ones it has; sent, exactly
    # what was sent - which is how one is taken off a rule. They are policy
    # over the SQL, like the reason beside them: changing what a check
    # compares against is not changing the check, so it does not send the
    # rule back to draft. It is checked against the SQL in force all the
    # same, because a bind the query names and the rule no longer has would
    # leave approved SQL that cannot run.
    held = bind_vars.of(rule.binds)
    declared = held if body.binds is None else _binds(body.binds)
    # A built-in has no written SQL to name one in: its checks are generated
    # per component from that component's own shape (`services.common_rules`),
    # and nothing there fills a brace in. Declaring one would do nothing at
    # all - and then a workspace could set a value against it, which is a
    # validation run reading something other than what somebody chose.
    if body.binds is not None and declared and rule.scope is RuleScope.common:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{rule.name} is built in: it is generated for each component, so there is no SQL "
            "to name a bind variable in.",
        )
    sql_changed = body.sql is not None and body.sql.strip() != rule.sql
    # The settings are checked against whichever SQL will be in force, which
    # is the new one when it is changing in the same request.
    if (
        moved
        or sql_changed
        or (severity, include_in_dat, reason, bind_vars.dumped(declared))
        != (
            rule.severity,
            rule.include_in_dat,
            rule.reason,
            bind_vars.dumped(held),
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
                Reach.of(rule),
                body.sql if sql_changed and body.sql is not None else rule.sql,
                declared=declared,
                reason=reason,
                include_in_dat=include_in_dat,
            )
    rule.severity, rule.include_in_dat, rule.reason = severity, include_in_dat, reason
    rule.binds = bind_vars.dumped(declared)
    if sql_changed and body.sql is not None:
        rule.sql = body.sql.strip()
    if sql_changed or moved:
        # What was tested is gone - a new query, or the same one over other
        # rows - so testing starts again, and the stamp saying when it last
        # passed goes with it: it was about SQL that is no longer here.
        rule.status = RuleStatus.draft
        rule.reviewed_by = ""
        rule.tested_at, rule.tested_by = None, ""
        rule.tested_workspace_id, rule.tested_workspace_name = None, ""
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


# How many component tables one answer carries. A module holds a handful and
# a business object fewer; the whole catalog is what this is for, where
# listing every table says less than the first screenful of them.
MAX_TABLES = 40


def _table_out(
    table: rule_schema.Table,
    component_id: int | None = None,
    *,
    loaded: dict[str, reports.Loaded] | None = None,
) -> SchemaTableOut:
    """One table as the editor shows it: a row per column, saying what it is.

    Each name twice over: as it is spelt, which is what a reason names and
    what the console reads it back by, and as SQL has to write it - quoted,
    because a column named after an HDL attribute is `"PersonNumber"` and an
    unquoted reference to it would reach for `personnumber`.

    `loaded` is what the chosen workspace's pod holds, and is asked of
    reference tables only: a component's own table holds the rows the
    transform wrote, which is a different question answered elsewhere. None
    means no workspace was named, and every table then says nothing rather
    than "not loaded" (`reports.loaded_tables`).
    """
    have = loaded.get(table.name) if loaded is not None and table.reference else None
    return SchemaTableOut(
        name=table.name,
        sql_name=rule_schema.sql_name(table.name),
        component_id=component_id,
        description=table.description,
        reference=table.reference,
        loaded=have.held if have else None,
        loaded_at=have.loaded_at if have else None,
        row_count=have.rows if have else 0,
        report=have.report if have else "",
        columns=[
            SchemaColumnOut(
                name=c.name,
                sql_name=rule_schema.sql_name(c.name),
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


def _component_tables(
    db: Session, reach: Reach, workspace_id: int | None
) -> tuple[list[SchemaTableOut], int]:
    """Every component this reach runs against, each under its own table name.

    A rule written for a module reads `staging`, which is one name over the
    columns its components share - and that is what the SQL names, but it is
    not what the author is looking at when they ask which tables are here. So
    the tables themselves are listed, one per component, by name.

    With a workspace, the columns are that workspace's own: the flexfield
    slots carry the attribute that landed in each, which is the only place
    `flex1` means anything (`charlie.services.registry`).
    """
    components = (
        [_catalog_component(db, reach.component_id)]
        if reach.scope is RuleScope.component
        else in_reach(db, reach)
    )
    kept, more = components[:MAX_TABLES], max(0, len(components) - MAX_TABLES)
    out: list[SchemaTableOut] = []
    for component in kept:
        built = (
            workspace_schema(db, workspace_id, component)
            if workspace_id is not None
            else catalog_schema(db, component)
        )
        out.append(_table_out(built.staging, component.id))
    return out, more


@router.get("/schema")
def schema(
    db: Db,
    user: StaffUser,
    component_id: Annotated[int | None, Query(alias="componentId")] = None,
    business_object_id: Annotated[int | None, Query(alias="businessObjectId")] = None,
    module_id: Annotated[int | None, Query(alias="moduleId")] = None,
    workspace_id: Annotated[int | None, Query(alias="workspaceId")] = None,
    scope: RuleScope = RuleScope.component,
) -> RuleSchemaOut:
    """The tables a rule at this level may read, column by column.

    `tables` is what the SQL may name: for one component its own table;
    wider, `staging` with the columns its reach has between them, each saying
    how much of the reach loads it.

    `componentTables` is what the author is shown when they ask which tables
    are here - one per component the rule reaches, under its own name. With
    `workspaceId` they are that workspace's: the flexfield slots say which
    attribute is in each, which the catalog cannot know.
    """
    reach = Reach(scope, component_id, business_object_id, module_id)
    workspace = None
    if workspace_id is not None:
        workspace = require_workspace(db, user, workspace_id)  # one this account is not in
    built = scope_schema(db, reach)
    tables, more = _component_tables(db, reach, workspace_id)
    # The reference data a lookup rule reads belongs to the pod, not the
    # workspace, so choosing a workspace is how the editor is told which
    # instance's permitted values to answer about.
    pod = db.get(Pod, workspace.pod_id) if workspace else None
    loaded = reports.loaded_tables(db, pod.id if pod else None, built) if pod else None
    return RuleSchemaOut(
        component_id=component_id,
        scope=scope,
        business_object_id=business_object_id,
        module_id=module_id,
        workspace_id=workspace_id,
        pod_id=pod.id if pod else None,
        pod_name=pod.name if pod else "",
        staging_table=built.staging.name,
        staging_table_sql=rule_schema.sql_name(built.staging.name),
        tables=[_table_out(t, loaded=loaded) for t in rule_schema.shown_tables(built)],
        component_tables=tables,
        more_tables=more,
        # The columns as the table has them, which is what the SQL beside the
        # reason names: an author writing {PersonNumber} is reading the same
        # word in both boxes - without the quotes SQL needs, because a reason
        # is a sentence. The bookkeeping columns are left out: a reason is
        # about the record's own values, and the finding names the line.
        attributes=[c.name for c in built.staging.columns if c.attribute],
        # The brief for an assistant this console is not talking to. Built
        # from the same DDL the built-in one is given, so an author who
        # writes rules in their own ChatGPT window is working from the real
        # spelling of the real tables rather than from memory.
        prompt=assistant.for_hand(
            rule_schema.render_ddl(built), rule_schema.sql_name(built.staging.name)
        ),
    )


# What the library shows about a rule besides the rule itself: what has
# happened to it, and where it is used. Both are read out of what the console
# already records - the audit trail and the attachments - rather than kept
# again on the rule.
HISTORY_ACTIONS = ("test", "approve", "send back")
HISTORY_LIMIT = 50


def _said(event: AuditEvent, key: str) -> str:
    """One thing the trail recorded about an event, as text."""
    said = (event.after or {}).get(key)
    return "" if said is None else str(said)


@router.get("/{rule_id}/history")
def rule_history(rule_id: int, db: Db, user: StaffUser) -> list[RuleEventOut]:
    """What has happened to this rule: every test, approval and send-back.

    A rule carries the last test it passed, because that is what its standing
    depends on. Everything before that is history, and history is the audit
    trail's - so this reads it there rather than keeping a second copy that
    could disagree with it.
    """
    _get(db, rule_id)
    found = db.scalars(
        select(AuditEvent)
        .where(
            AuditEvent.entity == "rule",
            AuditEvent.entity_id == str(rule_id),
            AuditEvent.action.in_(HISTORY_ACTIONS),
        )
        .order_by(AuditEvent.at.desc(), AuditEvent.id.desc())
        .limit(HISTORY_LIMIT)
    )
    return [
        RuleEventOut(
            id=e.id,
            at=e.at,
            by=e.actor_name,
            action=e.action,
            workspace=_said(e, "workspace"),
            status=_said(e, "status"),
            note=_said(e, "note"),
        )
        for e in found
    ]


@router.get("/{rule_id}/usage")
def rule_usage(rule_id: int, db: Db, user: StaffUser) -> list[RuleUsageOut]:
    """The workspaces and components this rule is attached to.

    Scoped like every other list: an administrator sees them all, an analyst
    the workspaces they are a member of. So an analyst can see fewer rows than
    the usage count beside them, which is the truth about what they may see
    rather than a smaller number passing itself off as the whole.
    """
    _get(db, rule_id)
    visible = {w.id for w in db.scalars(workspaces_query(user))}
    rows = db.execute(
        select(
            Workspace.id,
            Workspace.name,
            CatalogComponent.id,
            CatalogComponent.name,
            WorkspaceRule.active,
        )
        .join(WorkspaceRule, WorkspaceRule.workspace_id == Workspace.id)
        .join(CatalogComponent, CatalogComponent.id == WorkspaceRule.component_id)
        .where(WorkspaceRule.rule_id == rule_id, Workspace.id.in_(visible or {0}))
        .order_by(Workspace.name, CatalogComponent.name)
    )
    return [
        RuleUsageOut(
            workspace_id=workspace_id,
            workspace_name=workspace_name,
            component_id=component_id,
            component_name=component_name,
            active=active,
        )
        for workspace_id, workspace_name, component_id, component_name, active in rows
    ]


@router.post("/verify")
def verify(body: SqlIn, db: Db, user: StaffUser) -> SqlVerdict:
    """The static checks, without saving: for the editor, as the author types.

    It also answers two things nothing else can. Which of the components in
    reach the rule fits, because that depends on the columns it happens to
    name. And what the query returns, which is what a reason may fill in: a
    rule written for every component cannot be offered a list of columns from
    the catalog, since the component it runs against decides what it has.
    """
    schema = scope_schema(db, Reach.of(body))
    # With the bind variables filled in, as they will be when it runs: a
    # brace is not SQL, and checking the text with the braces still in it
    # would report a parse error for every rule that has one.
    sql = _filled(body.sql, _binds(body.binds))
    verdict = rule_schema.verify(sql, schema)
    out = SqlVerdict(
        ok=verdict.ok,
        errors=verdict.errors,
        warnings=verdict.warnings,
        tables=verdict.tables,
        outputs=sorted(rule_schema.output_names(sql, schema) or ()),
    )
    if body.scope is not RuleScope.component and verdict.ok:
        reached = in_reach(db, Reach.of(body))
        out.reach = len(reached)
        out.fits = [c.name for c in fitting(db, sql, reached)]
    return out


@router.post("/format")
def format_sql(body: SqlIn, db: Db, user: StaffUser) -> SqlOut:
    """The SQL in the box, laid out: for the editor's Format button.

    Done here rather than in the browser because the layout comes from
    sqlglot's parse tree - the same reading of the query that decides whether
    the rule may be saved - so what comes back is the query as the checker
    sees it, and SQL it cannot read is refused rather than rearranged by
    guesswork. The wildcard and the bind variables are carried through
    untouched: the library stores what was written, braces and all.
    """
    stood_in, marks = bind_vars.stand_in(body.sql, _binds(body.binds))
    try:
        return SqlOut(sql=bind_vars.put_back(sql_check.format_sql(stood_in), marks))
    except sql_check.Unreadable as err:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(err)) from err


def _trial_component(
    db: Session, reach: Reach, workspace: Workspace, chosen_id: int | None
) -> CatalogComponent:
    """Which component's rows a trial reads.

    A component rule has one and only one. A rule written wider - a business
    object's, a module's, or the catalog's - runs against each component in
    its reach that has the columns it names, so the trial has to be told which
    of them to read; the caller's dropdown offers only the ones in reach.
    """
    wanted = reach.component_id if reach.scope is RuleScope.component else chosen_id
    if wanted is None:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "This rule reaches more than one component: choose which one's rows to test against",
        )
    component = _component(db, workspace, wanted)
    # Chosen from a dropdown that only offers what is in reach, so this is
    # the request going around it rather than somebody picking wrongly.
    if reach.scope in (RuleScope.business_object, RuleScope.module) and component.id not in {
        c.id for c in in_reach(db, reach)
    }:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{component.name} is not under this rule's {_level(reach.scope)}",
        )
    return component


def _level(scope: RuleScope) -> str:
    return "module" if scope is RuleScope.module else "business object"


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

    The commit is the point. On PostgreSQL the sandbox reads through its own
    connection, as the sandbox role, and a table this request created but has
    not committed does not exist as far as that connection is concerned - the
    view the run builds over `ws_<id>."<Component>"` fails to create, and the
    trial comes back with a missing table instead of an answer. (SQLite never
    showed it: the stand-in copies the rows into a private database and never
    opens a second connection at all.) Committing is also what the trial
    means to do - the rows it transformed are the analyst's, and the second
    trial of the same SQL finds them already staged.
    """
    staged = staging.count(db, workspace.id, component)
    if staged and not staging.completeness(db, workspace.id, component):
        return 0
    rows = run_transform(workspace.id, component.id, db, user, request).rows
    db.commit()
    return rows


def _against_workspace(
    db: Session,
    user: StaffUser,
    request: Request,
    limits: sandbox.Limits,
    *,
    sql: str,
    reach: Reach,
    declared: Sequence[bind_vars.Bind] = (),
    where: RuleTestIn,
) -> tuple[rule_schema.Verification, dict[str, Any]]:
    """The SQL over a workspace's own staged rows, the way a run reads them.

    The same schema, the same view onto `ws_<id>."<Component>"`, the same
    lookups and reference tables, the same sandbox role under the same limits
    - everything a run does except writing a run down. What comes back is what
    the SQL flagged, so "it compiles" and "it finds the right records" stop
    being the same answer.
    """
    workspace = require_workspace(db, user, where.workspace_id or 0)
    component = _trial_component(db, reach, workspace, where.component_id)
    # The bind variables as this one test wants them, which is the whole
    # point of being able to change a value without touching the rule: the
    # same logic, tried against the words another customer uses.
    sql = _filled(sql, _for_this_test(declared, where.binds))
    transformed = _rows_to_try(db, user, request, workspace, component)
    schema = workspace_schema(db, workspace.id, component)
    # Against this component's own table, exactly as a run would read it: a
    # rule written with `{component}` is tried on the table it would meet.
    sql = rule_schema.expand(sql, schema)
    verdict = rule_schema.verify(sql, schema)
    found: dict[str, Any] = {
        "workspace_name": workspace.name,
        "component": component.name,
        "transformed": transformed,
    }
    if not verdict.ok:
        return verdict, found
    _, lookups = _lookups(db, workspace.pod_id, component, schema.staging)
    # Only what this rule reads. `verify` has just worked that out, and
    # testing one rule is no reason to copy every reference table the pod
    # holds into the schema the test runs in.
    references = reports.references_for(db, workspace.pod_id, schema, verdict.references)
    if lookups is not None and lookups.table.name in verdict.references:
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
        reach=Reach.of(body),
        # Declared in the dialog, not on a rule: there is no rule yet.
        declared=_binds(body.declared),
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
            reach=Reach.of(rule),
            declared=bind_vars.of(rule.binds),
            where=body,
        )
    else:
        schema = scope_schema(db, Reach.of(rule))
        declared = _for_this_test(bind_vars.of(rule.binds), body.binds if body else {})
        verdict = validation.test_rule(
            db.get_bind(),  # type: ignore[arg-type]
            _filled(rule.sql, declared),
            schema,
            limits,
        )
    if verdict.ok:
        # When it last passed, and what it read. A rule approved on a test
        # over empty tables has been proved to compile and no more, so the
        # library says which it was rather than only that it was tested.
        tested = db.get(Workspace, body.workspace_id) if body and body.workspace_id else None
        rule.tested_at = datetime.now(UTC)
        rule.tested_by = user.username
        rule.tested_workspace_id = tested.id if tested else None
        rule.tested_workspace_name = tested.name if tested else ""
        if rule.status is RuleStatus.draft:
            rule.status = RuleStatus.configured
        audit.record(
            db,
            user,
            "test",
            "rule",
            rule.id,
            after={
                "status": rule.status.value,
                "workspace": rule.tested_workspace_name or "test rows",
            },
            request=request,
        )
        db.flush()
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


@router.post("/approve")
def approve_rules(body: RuleBulkIn, db: Db, admin: AdminUser, request: Request) -> RuleBulkOut:
    """Approve every one of these that is waiting for it, and say what it left.

    One at a time is the shape of a review: somebody reads the rule, runs the
    test against a pod, approves what passed. This is the other shape - a
    reviewer who has read the twelve rules an import brought in saying yes to
    the eleven that are ready - and it approves nothing the single approval
    would refuse. A draft has never passed a test and no test is run on its
    behalf here, so a draft is skipped and said so; so is a rule somebody
    else approved while this list was on screen.

    Each one is recorded in the audit on its own, because what was approved
    is each rule and not the click.
    """
    wanted = list(dict.fromkeys(body.ids))
    found = {r.id: r for r in db.scalars(select(Rule).where(Rule.id.in_(wanted)))}
    out = RuleBulkOut()
    for rule_id in wanted:
        rule = found.get(rule_id)
        if rule is None:
            out.skipped.append(RuleSkipped(name=f"Rule #{rule_id}", reason=GONE))
            continue
        if rule.status is RuleStatus.approved:
            out.skipped.append(RuleSkipped(name=rule.name, reason="It is already approved."))
            continue
        if rule.status is RuleStatus.draft:
            out.skipped.append(
                RuleSkipped(
                    name=rule.name,
                    reason="It is a draft: it has to pass a test before it can be approved.",
                )
            )
            continue
        rule.status = RuleStatus.approved
        rule.reviewed_by = admin.username
        rule.review_note = body.note
        audit.record(db, admin, "approve", "rule", rule.id, after=_snapshot(rule), request=request)
        out.done.append(rule.name)
    return out


@router.delete("")
def delete_rules(
    db: Db,
    user: StaffUser,
    request: Request,
    ids: Annotated[list[int], Query(min_length=1, max_length=rule_bundle.MAX_RULES)],
) -> RuleBulkOut:
    """Delete every one of these this account may delete, and say what it left.

    Query parameters rather than a body, as the export link takes them: a
    list of ids is a list of ids. What it will not do is refuse the lot over
    one rule that is built in or somebody else's - those are named back
    instead, which is the only way the person can tell which of the twenty
    they ticked is still there.
    """
    wanted = list(dict.fromkeys(ids))
    found = {r.id: r for r in db.scalars(select(Rule).where(Rule.id.in_(wanted)))}
    out = RuleBulkOut()
    for rule_id in wanted:
        rule = found.get(rule_id)
        if rule is None:
            out.skipped.append(RuleSkipped(name=f"Rule #{rule_id}", reason=GONE))
            continue
        if rule.scope is RuleScope.common:
            out.skipped.append(
                RuleSkipped(name=rule.name, reason="It is built in and cannot be deleted.")
            )
            continue
        try:
            # The same sentence the single delete refuses with, said once.
            _require_edit(user, rule)
        except HTTPException as refused:
            out.skipped.append(RuleSkipped(name=rule.name, reason=str(refused.detail)))
            continue
        audit.record(db, user, "delete", "rule", rule.id, before=_snapshot(rule), request=request)
        db.delete(rule)
        out.done.append(rule.name)
    return out


@router.post("/{rule_id}/reject")
def reject_rule(
    rule_id: int, body: ReviewIn, db: Db, admin: AdminUser, request: Request
) -> RuleOut:
    if not body.note:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Say what needs changing.")
    rule = _get(db, rule_id)
    # A draft as readily as a rule awaiting approval: an administrator reading
    # somebody's draft and seeing what is wrong with it should be able to say
    # so there, and the note is the whole point of sending it back. What is
    # refused is sending back what is approved - that is already running, and
    # what takes it out of service is a change to it.
    if rule.status is RuleStatus.approved:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{rule.name} is approved. Change its SQL to send it back to draft.",
        )
    rule.status = RuleStatus.draft
    rule.reviewed_by = admin.username
    rule.review_note = body.note
    audit.record(
        db, admin, "send back", "rule", rule.id, after={"note": body.note}, request=request
    )
    return _out(rule, _usage(db))


# --------------------------------------------------------- rules as a file
# Export and import. A library of checks is work: it is reviewed, it is
# argued over, and - until now - it existed only inside whichever console it
# was typed into. A bundle is that work as a file (`services.rule_bundle`):
# JSON, no ids, no customer rows, diffable in a pull request and readable by
# whoever has to approve it at the other end.
#
# The two directions are not symmetrical, and the asymmetry is the point.
# What goes out is what a rule says. What comes in is checked against this
# catalog and this library exactly as a rule typed into the editor is - the
# same `_require_sql`, the same bind variables, the same reason - and
# arrives as a **draft** whatever the file claims it was. Approval is a
# person here reading it against the components here; a file cannot carry
# that, and a console that let one would be running rules nobody reviewed.


def _names_of(db: Session, rule: Rule) -> tuple[str, str, str]:
    """A rule's reach as the names it travels under: module, business object,
    component - each said only where its level needs it.

    Empty where the catalog no longer holds what the rule points at, which
    is a rule that cannot be exported usefully and is refused below rather
    than written out pointing at nothing.
    """
    if rule.scope is RuleScope.component:
        component = db.get(CatalogComponent, rule.component_id)
        if component is None:
            return "", "", ""
        bo = component.business_object
        return bo.module.name, bo.name, component.name
    if rule.scope is RuleScope.business_object:
        held = db.get(CatalogBusinessObject, rule.business_object_id)
        return (held.module.name, held.name, "") if held else ("", "", "")
    if rule.scope is RuleScope.module:
        module = db.get(CatalogModule, rule.module_id)
        return (module.name, "", "") if module else ("", "", "")
    return "", "", ""


def _portable(db: Session, rule: Rule) -> RulePortable:
    """One rule as the file carries it."""
    module, bo, component = _names_of(db, rule)
    return RulePortable(
        name=rule.name,
        description=rule.description,
        scope=rule.scope,
        module=module,
        business_object=bo,
        component=component,
        sql=rule.sql,
        binds=[RuleBind.model_validate(b) for b in bind_vars.dumped(bind_vars.of(rule.binds))],
        severity=rule.severity,
        include_in_dat=rule.include_in_dat,
        reason=rule.reason,
        generated_by=rule.generated_by if rule.generated_by in ("manual", "claude") else "manual",
        author=rule.author_name,
        status=rule.status.value,
    )


@router.get("/export")
def export_rules(
    db: Db,
    user: StaffUser,
    request: Request,
    ids: Annotated[list[int], Query(min_length=1, max_length=rule_bundle.MAX_RULES)],
) -> Response:
    """The named rules as a file, in the library's own order.

    Named rather than "all of them": the library runs to hundreds, and what
    somebody carries to the next project is the handful they wrote for it.
    An id that is not in the library is refused rather than quietly left out
    - a file missing the rule somebody ticked is worse than no file.

    A link rather than a posted form, so the browser downloads it with the
    session cookie and nothing in the page has to hold a blob.
    """
    wanted = list(dict.fromkeys(ids))
    found = {r.id: r for r in db.scalars(select(Rule).where(Rule.id.in_(wanted)))}
    if missing := [str(i) for i in wanted if i not in found]:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND,
            f"No rule here has id {', '.join(missing)}. Reload the library and try again.",
        )
    rules = [found[i] for i in sorted(found)]
    # A built-in has no written SQL: its checks are generated per component
    # from that component's own shape, so there is nothing of it to carry.
    # The console at the other end builds its own.
    if built_in := [r.name for r in rules if r.scope is RuleScope.common]:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{', '.join(built_in)} {_is_are(built_in)} built in: generated for each component, "
            "so there is no rule text to export. Every console has them already.",
        )
    if orphaned := [
        r.name for r in rules if r.scope is not RuleScope.anywhere and not any(_names_of(db, r))
    ]:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            f"{', '.join(orphaned)} {_is_are(orphaned)} written for something no longer in the "
            "catalog, so there is no reach to carry. Move the rule, or delete it.",
        )
    taken_at = datetime.now(UTC)
    bundle = RuleBundle(
        exported_at=taken_at,
        exported_by=user.username,
        rules=[_portable(db, r) for r in rules],
    )
    # Indented, and in the order the models declare: the file is read by
    # people and diffed in pull requests, and one long line is neither.
    body = json.dumps(bundle.model_dump(mode="json", by_alias=True), indent=2, ensure_ascii=False)
    audit.record(
        db,
        user,
        "export",
        "rule",
        ",".join(str(r.id) for r in rules),
        after={"rules": [r.name for r in rules], "count": len(rules)},
        request=request,
    )
    name = rule_bundle.filename(len(rules), taken_at)
    return Response(
        content=body.encode("utf-8"),
        media_type="application/json",
        # Both spellings of the name. `filename*` is the one that can carry
        # any character and the one a browser prefers, but a proxy or a
        # download scanner between here and the browser may pass on only
        # what it understands - and a browser left with no name at all
        # falls back to the last part of the URL, which is how an export
        # arrives called `export.txt` instead of what it is. The plain
        # `filename` is ASCII by construction (`rule_bundle.filename`), so
        # nothing is lost by saying it twice.
        headers={
            "Content-Disposition": (
                f"attachment; filename=\"{name}\"; filename*=UTF-8''{quote(name)}"
            )
        },
    )


# ------------------------------------------------- the library as a tracker
# The other file a library leaves as. The bundle above is for another
# console; this one is for the person whose job is to work through four
# hundred checks and record which have been tried
# (`charlie.services.rule_sheet`). One sheet, the catalog's own names in the
# first columns so it filters and sorts without a formula, and four empty
# columns at the end that belong to whoever is testing.
#
# Unlike the bundle it takes no ids by default: a tracker is of the whole
# library, which is the thing being tracked. Ids are accepted so the ticked
# rules can be taken on their own, and built-in rules are *not* refused -
# they run against components like any other check and a tracker that left
# them out would be a tracker somebody tested against and found short.


def _placed(db: Session, rule: Rule, usage: Counter[int]) -> rule_sheet.Placed:
    """One rule with the catalog names it is filed under, for the sheet.

    The names are empty above the level the rule is written at - a module
    rule has no business object - which is what the "Applies to" column is
    there to explain. A rule pointing at something the catalog no longer
    holds is placed under nothing rather than refused: a tracker's job is to
    list every rule there is, and a row with blank names and a name somebody
    recognises is more use than a download that failed.
    """
    module = business_object = component = ""
    if rule.scope is RuleScope.component:
        held = db.get(CatalogComponent, rule.component_id)
        if held is not None:
            component = held.name
            business_object = held.business_object.name
            module = held.business_object.module.name
    elif rule.scope is RuleScope.business_object:
        bo = db.get(CatalogBusinessObject, rule.business_object_id)
        if bo is not None:
            business_object = bo.name
            module = bo.module.name
    elif rule.scope is RuleScope.module:
        found = db.get(CatalogModule, rule.module_id)
        if found is not None:
            module = found.name
    return rule_sheet.Placed(
        rule=rule,
        module=module,
        business_object=business_object,
        component=component,
        usage=usage[rule.id],
    )


@router.get("/export.xlsx")
def export_rules_xlsx(
    db: Db,
    user: StaffUser,
    request: Request,
    ids: Annotated[list[int] | None, Query(max_length=rule_bundle.MAX_RULES)] = None,
) -> Response:
    """The library as a spreadsheet: every rule, or the ones named.

    A link rather than a posted form, as the bundle is, so the browser
    downloads it with the session cookie and nothing in the page holds a
    blob.
    """
    wanted = list(dict.fromkeys(ids or []))
    if wanted:
        found = {r.id: r for r in db.scalars(select(Rule).where(Rule.id.in_(wanted)))}
        if missing := [str(i) for i in wanted if i not in found]:
            raise HTTPException(
                status.HTTP_404_NOT_FOUND,
                f"No rule here has id {', '.join(missing)}. Reload the library and try again.",
            )
        rules = [found[i] for i in wanted]
    else:
        rules = list(db.scalars(select(Rule).order_by(Rule.id)))
    usage = _usage(db)
    taken_at = datetime.now(UTC)
    body = rule_sheet.build(
        rule_sheet.ordered([_placed(db, rule, usage) for rule in rules]),
        taken_at=taken_at,
        taken_by=user.username,
    )
    audit.record(
        db,
        user,
        "export",
        "rule",
        ",".join(str(r.id) for r in rules) if wanted else "all",
        after={"count": len(rules), "format": "xlsx"},
        request=request,
    )
    name = rule_sheet.filename(len(rules), taken_at)
    return Response(
        content=body,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        # Both spellings, for the same reason the bundle says both: a proxy
        # that understands only one must not leave the browser falling back
        # to the last part of the URL.
        headers={
            "Content-Disposition": (
                f"attachment; filename=\"{name}\"; filename*=UTF-8''{quote(name)}"
            )
        },
    )


def _reach_text(portable: RulePortable) -> str:
    """What a rule in a file is written for, as a line in the dialog."""
    if portable.scope is RuleScope.component:
        return f"{portable.module} / {portable.business_object} / {portable.component}"
    if portable.scope is RuleScope.business_object:
        return f"{portable.module} / all components of {portable.business_object}"
    if portable.scope is RuleScope.module:
        return f"all components in {portable.module}"
    return "all components"


def _resolve(db: Session, portable: RulePortable) -> tuple[Reach | None, str]:
    """Where a rule in a file is written for, here: its reach, or what this
    catalog is missing.

    Names, not ids, and exactly the names: a catalog that calls the component
    something else holds a different component, and a rule silently refiled
    onto it would read the wrong table under a name somebody approved.
    """
    if portable.scope is RuleScope.anywhere:
        return Reach(RuleScope.anywhere), ""
    module = db.scalar(select(CatalogModule).where(CatalogModule.name == portable.module))
    if module is None:
        return None, f"This catalog has no module called {portable.module or '(unnamed)'}."
    if portable.scope is RuleScope.module:
        return Reach(RuleScope.module, module_id=module.id), ""
    bo = db.scalar(
        select(CatalogBusinessObject).where(
            CatalogBusinessObject.module_id == module.id,
            CatalogBusinessObject.name == portable.business_object,
        )
    )
    if bo is None:
        return None, (
            f"{module.name} has no business object called "
            f"{portable.business_object or '(unnamed)'} here."
        )
    if portable.scope is RuleScope.business_object:
        return Reach(RuleScope.business_object, business_object_id=bo.id), ""
    component = db.scalar(
        select(CatalogComponent).where(
            CatalogComponent.business_object_id == bo.id,
            CatalogComponent.name == portable.component,
        )
    )
    if component is None:
        return None, f"{bo.name} has no component called {portable.component or '(unnamed)'} here."
    return Reach(RuleScope.component, component_id=component.id), ""


def _already(db: Session, portable: RulePortable, reach: Reach) -> Rule | None:
    """The rule this one already is, where the library holds it.

    Everything about it the same - name, query, reach, what its findings
    mean, the reason and the variables - which is the file coming back
    unchanged from the console it was taken from. Importing that again should
    do nothing at all, and does.

    Anything less than all of it is a different rule that happens to share a
    name, and it comes in marked (`rule_bundle.free_name`) rather than
    swallowed: an import creates rules, it does not edit them, and a reason
    somebody changed in the file is not permission to rewrite the reason on
    an approved rule here.
    """
    include_in_dat = _loads_anyway(portable.severity, portable.include_in_dat)
    carried = (
        portable.sql.strip(),
        portable.severity,
        include_in_dat,
        portable.reason,
        bind_vars.dumped(bind_vars.of([b.model_dump(by_alias=True) for b in portable.binds])),
    )
    for rule in db.scalars(select(Rule).where(Rule.name == portable.name)):
        held = (
            rule.sql.strip(),
            rule.severity,
            rule.include_in_dat,
            rule.reason,
            bind_vars.dumped(bind_vars.of(rule.binds)),
        )
        if held == carried and Reach.of(rule) == reach:
            return rule
    return None


@dataclass
class Planned:
    """What importing one rule would do: the line the dialog reads, and the
    reach it resolved to - `None` for a rule that cannot be imported, which
    is the one fact the import itself needs beyond the verdict."""

    item: RuleImportItem
    reach: Reach | None


def _plan(db: Session, portable: RulePortable, index: int, taken: set[str]) -> Planned:
    """One rule in the file, read against this catalog and this library.

    Everything an import can refuse is decided here, so the preview and the
    import cannot drift apart: it is one function, called once to show what
    would happen and once to do it.
    """

    def said(verdict: ImportVerdict, note: str, name: str = "", reach: str = "") -> RuleImportItem:
        return RuleImportItem(
            index=index,
            rule=portable,
            verdict=verdict,
            name=name or portable.name,
            note=note,
            reach=reach,
        )

    reach, missing = _resolve(db, portable)
    if reach is None:
        return Planned(said("unknown", missing), None)
    where = _reach_text(portable)
    if held := _already(db, portable, reach):
        return Planned(
            said(
                "duplicate",
                f"{held.name} is already in the library, exactly as this file has it.",
                reach=where,
            ),
            None,
        )
    include_in_dat = _loads_anyway(portable.severity, portable.include_in_dat)
    try:
        _require_sql(
            db,
            reach,
            portable.sql,
            declared=_binds(portable.binds),
            reason=portable.reason,
            include_in_dat=include_in_dat,
        )
    except HTTPException as err:
        return Planned(said("invalid", str(err.detail), reach=where), None)
    name = rule_bundle.free_name(portable.name, taken)
    if name == portable.name:
        return Planned(said("new", "", reach=where), reach)
    return Planned(
        said(
            "renamed",
            f"The library already has a rule called {portable.name}, so this one comes in as "
            f"{name}.",
            name=name,
            reach=where,
        ),
        reach,
    )


def _plans(db: Session, rules: Sequence[RulePortable]) -> list[Planned]:
    """Every rule in the file, in its order, each read against the library as
    it will be once the ones before it have landed: two rules of one file
    sharing a name are two rules, and the second is marked as readily as it
    would be against a name that was already here."""
    taken = {name.casefold() for name in db.scalars(select(Rule.name))}
    planned: list[Planned] = []
    for index, portable in enumerate(rules):
        step = _plan(db, portable, index, taken)
        if step.reach is not None:
            taken.add(step.item.name.casefold())
        planned.append(step)
    return planned


@router.post("/import/preview")
def preview_import(
    db: Db, user: StaffUser, file: Annotated[UploadFile, File()]
) -> RuleImportPlanOut:
    """What this file would do, rule by rule, before anything is created.

    The preview is why an import is never a surprise: a rule written for a
    component this catalog does not have, a query this schema refuses, a
    name the library already uses - all of it is said here, beside the rule
    it is about, with the ones that can be imported offered and the rest
    explained.
    """
    data = files.read_upload(file, rule_bundle.MAX_BYTES)
    try:
        parsed = rule_bundle.decode(data)
    except rule_bundle.Wrong as err:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(err)) from err
    try:
        bundle = RuleBundle.model_validate(parsed)
    except ValidationError as err:
        first = err.errors()[0]
        where = ".".join(str(part) for part in first.get("loc", ()) if part != "body")
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"That file holds something a rule cannot be - {where}: {first.get('msg', '')}",
        ) from err
    return RuleImportPlanOut(
        file_name=files.safe_name(file.filename, "rules.json"),
        exported_at=bundle.exported_at,
        exported_by=bundle.exported_by,
        rules=[step.item for step in _plans(db, bundle.rules)],
    )


@router.post("/import")
def import_rules(body: RuleImportIn, db: Db, user: StaffUser, request: Request) -> RuleImportOut:
    """Create the rules that were chosen, as drafts, authored by whoever
    imported them.

    Each one is read again rather than taken on the preview's word: the
    catalog and the library can both have moved in between, and a preview is
    advice. What could not be created is reported beside what was, because
    refusing eleven good rules over the twelfth is not a kindness.
    """
    created: list[RuleOut] = []
    skipped: list[RuleSkipped] = []
    for planned in _plans(db, body.rules):
        item, portable = planned.item, planned.item.rule
        if planned.reach is None:
            skipped.append(
                RuleSkipped(name=portable.name, reason=item.note or "It cannot be imported here.")
            )
            continue
        rule = Rule(
            name=item.name,
            description=portable.description,
            scope=portable.scope,
            component_id=planned.reach.component_id,
            business_object_id=planned.reach.business_object_id,
            module_id=planned.reach.module_id,
            sql=portable.sql.strip(),
            binds=bind_vars.dumped(_binds(portable.binds)),
            generated_by=portable.generated_by,
            # Whatever the file said it was. Being tested and being approved
            # are things that happened in a console, against a catalog, in
            # front of a person - none of which is in the file.
            status=RuleStatus.draft,
            severity=portable.severity,
            include_in_dat=_loads_anyway(portable.severity, portable.include_in_dat),
            reason=portable.reason,
            author_id=user.id,
            author_name=user.username,
        )
        db.add(rule)
        db.flush()
        audit.record(
            db,
            user,
            "import",
            "rule",
            rule.id,
            after={**_snapshot(rule), "cameInAs": item.verdict, "wasCalled": portable.name},
            request=request,
        )
        created.append(_out(rule, Counter()))
    return RuleImportOut(created=created, skipped=skipped)
