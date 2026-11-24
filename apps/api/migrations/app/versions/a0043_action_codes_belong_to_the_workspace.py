"""The customer's words belong to the workspace; the columns to the component

a0042 put the four action codes on each component, and typing HIRE on Worker,
again on Work Relationship, again on Work Terms and again on Assignment is
four chances to type it differently - for one extract, written by one legacy
system, where a hire is the same word on every tab of it. So the words move
up:

    workspaces.action_codes
      {"hire": [...], "rehire": [...], "global_transfer": [...],
       "assignment_change": [...]}   the customer's own codes, as typed

Where those words are *read* is each component's own business, and that is
what could not be shared: Worker carries ActionCode and PersonNumber,
Assignment counts per AssignmentNumber, and a customer's tab can call either
column something else. So the component keeps an answer of its own:

    component_progress.action_columns
      {"action": <column>, "count_by": <column>}   "" for the usual names

What a0042 stored is carried up rather than dropped: each workspace takes the
codes its components held, merged per event in the order they were met, so a
workspace set up under a0042 counts tomorrow exactly as it counted today.
`downgrade` writes the workspace's codes back onto every component of it,
which is the same answer read the other way round.

Additive otherwise (plan §9): an empty object on either is what every
workspace and component means today - nobody has said, so `{Iterator}` is
the row's position in the sheet and the usual column names are looked for.

Revision ID: a0043
Revises: a0042
Create Date: 2026-11-24 14:00:00.000000

"""

import json
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0043"
down_revision: str | None = "a0042"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

EVENTS = ("hire", "rehire", "global_transfer", "assignment_change")

# Read and written through typed columns rather than raw SQL: the value is a
# JSON object, and only the column's own type knows what that is in this
# database - text for SQLite, jsonb for PostgreSQL, where handing it a string
# is an error rather than a document.
workspaces = sa.table("workspaces", sa.column("id", sa.Integer), sa.column("action_codes", Json))
progress = sa.table(
    "component_progress",
    sa.column("workspace_id", sa.Integer),
    sa.column("action_codes", Json),
)


def _held(value: Any) -> dict[str, list[str]]:
    """One row's codes, however the column hands them back."""
    held = json.loads(value) if isinstance(value, str) else value
    if not isinstance(held, dict):
        return {}
    return {
        event: [str(code) for code in held.get(event) or [] if str(code).strip()]
        for event in EVENTS
    }


def upgrade() -> None:
    op.add_column(
        "workspaces", sa.Column("action_codes", Json, nullable=False, server_default="{}")
    )
    op.add_column(
        "component_progress",
        sa.Column("action_columns", Json, nullable=False, server_default="{}"),
    )
    conn = op.get_bind()
    # The components' codes, merged per workspace: the same word twice is one
    # word, and the order the components were read in is kept.
    merged: dict[int, dict[str, list[str]]] = {}
    rows = conn.execute(
        sa.select(progress.c.workspace_id, progress.c.action_codes).where(
            progress.c.action_codes.is_not(None)
        )
    ).all()
    for workspace_id, stored in rows:
        held = _held(stored)
        if not any(held.values()):
            continue
        into = merged.setdefault(workspace_id, {event: [] for event in EVENTS})
        for event in EVENTS:
            for code in held[event]:
                if code.casefold() not in {c.casefold() for c in into[event]}:
                    into[event].append(code)
    for workspace_id, codes in merged.items():
        conn.execute(
            workspaces.update().where(workspaces.c.id == workspace_id).values(action_codes=codes)
        )
    op.drop_column("component_progress", "action_codes")


def downgrade() -> None:
    op.add_column(
        "component_progress",
        sa.Column("action_codes", Json, nullable=False, server_default="{}"),
    )
    conn = op.get_bind()
    for workspace_id, stored in conn.execute(
        sa.select(workspaces.c.id, workspaces.c.action_codes).where(
            workspaces.c.action_codes.is_not(None)
        )
    ).all():
        held = _held(stored)
        if not any(held.values()):
            continue
        conn.execute(
            progress.update()
            .where(progress.c.workspace_id == workspace_id)
            .values(action_codes=held)
        )
    op.drop_column("component_progress", "action_columns")
    op.drop_column("workspaces", "action_codes")
