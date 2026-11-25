"""A component counts as many iterators as it needs, each one labelled

`{Iterator}` in a source key is the row's position in the sheet and nothing
else, so `{PersonNumber}_{Iterator}` gives one worker's four rows four keys -
four things, where Fusion holds one work relationship with four assignment
changes in it, or two relationships with two rows each. Nothing in the sheet
says which but the action each row carries, and what that action is called is
the customer's business.

So a component is given iterators of its own, as many as the extract needs,
each written down as three answers (`charlie.services.iterators`):

    component_progress.iterators
      [{"label": "Relationship",      how a source key names it:
                                      {Iterator:Relationship}
        "attribute": "ActionCode",    whose value decides - one customer's
                                      tab calls it ACTION_TYPE
        "values": ["REHIRE", ...]}]   the values that move it on, as the
                                      customer's extract spells them

Every iterator starts at 1 on each person's first row and counts up from
there, so the key built from one identifies the same thing on every row that
belongs to it. An iterator with no values listed counts changes instead - it
moves on whenever its attribute holds something other than the row before
held - because listing every assignment number a customer has is not an
answer anybody can type.

Where the iterators are read is each component's own business: one tab writes
ActionCode and PersonNumber, the next writes ACTION_TYPE, and a customer's
tab can call either column something else. Whose rows a count starts again
for is never asked: it is the person number, looked for under the usual names.

Additive (plan §9): an empty list is what every component means today -
nobody has added one, so bare `{Iterator}` is the row's position in the sheet
exactly as before, and a component with no iterators is counted no
differently.

Revision ID: a0045
Revises: a0044
Create Date: 2026-11-25 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0045"
down_revision: str | None = "a0044"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    op.add_column(
        "component_progress",
        sa.Column("iterators", Json, nullable=False, server_default="[]"),
    )


def downgrade() -> None:
    op.drop_column("component_progress", "iterators")
