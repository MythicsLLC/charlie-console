"""An iterator says what starts it again, instead of it being the person number

a0045 gave a component iterators of its own, each a label, the attribute that
decides it and the values that move it on - and what each count started again
for was never asked. It was the person number, looked for under two names the
code carried (`PersonNumber`, then `PersonId`). So a count of anything a
person does not have one of per career had nowhere to say so: a sheet of one
row per legal employer per person counted across employers, and a tab with no
person column at all counted once down the whole thing with a note about it
rather than an answer.

So the table takes a fourth answer, chosen from the component's own
attributes the same way the third is (`charlie.services.iterators`):

    component_progress.iterators
      [{"label": "Relationship",
        "attribute": "ActionCode",
        "values": ["REHIRE", ...],
        "reset_on": ["PersonNumber"]}]   the attributes whose combination of
                                         values the count belongs to, and on
                                         a change of which it starts at 1

More than one and it is the combination that counts - PersonNumber with
LegalEmployer gives each person a count of their own inside each employer -
and none at all means one count down the whole tab, which the transform says
it did.

Data only: the column is JSON, so there is no shape to change. Every
iterator already stored is given `reset_on: ["PersonNumber"]`, which is what
the code looked for first, so a count anybody has already answered goes on
counting what it counted. Anything already carrying the key is left alone.

The downgrade takes the key back off, because the build before this one does
not read it and the person number is what it counts by regardless.

Revision ID: a0046
Revises: a0045
Create Date: 2026-12-02 12:00:00.000000

"""

import json
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0046"
down_revision: str | None = "a0045"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

# What the code looked for first, and so what an iterator stored before this
# was counting by. PersonId was the fallback; a component that carries it and
# not PersonNumber gets a note saying so, which is the honest answer to a
# column that is not there rather than a second guess written into the row.
WAS = "PersonNumber"

# Read and written through a typed column rather than raw SQL: the value is a
# JSON document, and only the column's own type knows what that is in this
# database - text for SQLite, jsonb for PostgreSQL, where handing it a string
# is an error rather than a document.
progress = sa.table(
    "component_progress",
    sa.column("workspace_id", sa.Integer),
    sa.column("component_id", sa.Integer),
    sa.column("iterators", Json),
)


def _held(value: Any) -> list[dict[str, Any]]:
    """One row's iterators, however the column hands them back, and only the
    rows that are rows: this is a JSON column, and a migration is not the
    place to discover that something else got written into one."""
    held = json.loads(value) if isinstance(value, str) else value
    if not isinstance(held, list):
        return []
    return [dict(row) for row in held if isinstance(row, dict)]


def _rewrite(key_in: bool) -> None:
    conn = op.get_bind()
    # The table is keyed by the pair, not by an id of its own.
    rows = conn.execute(
        sa.select(
            progress.c.workspace_id, progress.c.component_id, progress.c.iterators
        ).where(progress.c.iterators.is_not(None))
    ).all()
    for workspace_id, component_id, stored in rows:
        held = _held(stored)
        if not held:
            continue
        changed = False
        for row in held:
            # Either spelling counts as already answered: the API writes
            # Python's, and nothing should be given two of them.
            answered = "reset_on" in row or "resetOn" in row
            if key_in and not answered:
                row["reset_on"] = [WAS]
                changed = True
            elif not key_in and answered:
                row.pop("reset_on", None)
                row.pop("resetOn", None)
                changed = True
        if changed:
            conn.execute(
                progress.update()
                .where(progress.c.workspace_id == workspace_id)
                .where(progress.c.component_id == component_id)
                .values(iterators=held)
            )


def upgrade() -> None:
    _rewrite(True)


def downgrade() -> None:
    _rewrite(False)
