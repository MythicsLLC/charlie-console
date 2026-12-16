"""The built-in rules a component is given when it joins a workspace.

A built-in common rule is a row in the library whose SQL is generated from
the component's own shape (`charlie.services.common_rules`). Validate used to
run some of them of its own accord, attached or not, which made them checks
nobody could see in the Rules step, set to warn, or turn off: a validation
happening outside the library.

Lookup Validation is the first to stop. It runs now only because it is
attached, like every other rule. For that to mean what it meant before, a
component that joins a workspace is given it, so the check somebody was
relying on is still made - and is now a row they can read, re-rate or
detach. Migration a0054 does the same for the components that joined before
this existed.

It is given whatever the component's attributes look like on the day. Whether
any of them is bound to a lookup is a question about pod data that may not be
loaded yet, so a gate here would withhold the rule from a component that
takes a lookup next week; the generated SQL already makes no checks where
there is nothing of its kind to check, which is exactly what the built-in did
when it ran of its own accord.
"""

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import Rule, RuleScope, RuleStatus, WorkspaceRule
from charlie.services import common_rules

# The built-in kinds that are attached rather than run automatically. One for
# now: Required Values and the user keys are still Validate's own
# (`charlie.services.validation.BUILT_IN`).
ATTACHED_KINDS: tuple[str, ...] = (common_rules.LOOKUP_KIND,)


def give(db: Session, workspace_id: int, component_id: int, by: str = "") -> int:
    """Attach the built-ins to a component that has just joined a workspace.

    Idempotent, and quiet where the library has not got one of them: a
    database whose rules were seeded before a kind existed is missing a row,
    not broken, and the next migration to add it is what fixes that.
    """
    rules = db.scalars(
        select(Rule).where(
            Rule.scope == RuleScope.common,
            Rule.status == RuleStatus.approved,
            Rule.kind.in_(ATTACHED_KINDS),
        )
    ).all()
    held = set(
        db.scalars(
            select(WorkspaceRule.rule_id).where(
                WorkspaceRule.workspace_id == workspace_id,
                WorkspaceRule.component_id == component_id,
            )
        )
    )
    given = 0
    for rule in rules:
        if rule.id in held:
            continue
        db.add(
            WorkspaceRule(
                workspace_id=workspace_id,
                rule_id=rule.id,
                component_id=component_id,
                active=True,
                added_by=by,
            )
        )
        given += 1
    return given
