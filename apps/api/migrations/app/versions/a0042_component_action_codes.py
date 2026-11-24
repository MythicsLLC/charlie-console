"""A component is told what this customer calls a hire, and {Iterator} counts
work relationships instead of rows

A person's rows are not each a thing of their own. A hire opens a work
relationship, an assignment change happens inside the one it is already in,
and a global transfer opens the next one. `{Iterator}` in a source key was
the row's position in the sheet and nothing else, so `{PersonNumber}_{Iterator}`
gave one worker's four rows four relationships with one row in each - keys
that identify nothing in Fusion.

What a hire is *called* is the customer's business: HIRE, NEW HIRE, HIRE_EMP,
or two codes for it because employees and contingent workers were added by
different programs. So the component is told, in the Source Keys step, and
the count follows from the answer (`charlie.services.actions`):

    component_progress.action_codes
      {"hire": [...], "rehire": [...], "global_transfer": [...],
       "assignment_change": [...]}   the customer's own codes, as typed

Hire, Rehire and Global transfer move the count on; Assignment change, and
every action nobody named, happen inside the relationship their row belongs
to. The transform reports the ones it was not told about rather than folding
them in silently.

Additive (plan §9): an empty object is what every component means today -
nobody has said, so `{Iterator}` is the row's position exactly as before.

Revision ID: a0042
Revises: a0041
Create Date: 2026-11-23 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0042"
down_revision: str | None = "a0041"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    op.add_column(
        "component_progress",
        sa.Column("action_codes", Json, nullable=False, server_default="{}"),
    )


def downgrade() -> None:
    op.drop_column("component_progress", "action_codes")
