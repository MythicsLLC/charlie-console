"""The action codes come back off, so the count can be built again from nothing

a0042 put four action codes on each component and a0043 moved the words up to
the workspace, leaving the columns with the component, so that `{Iterator}` in
a source key could count a worker's work relationships instead of the rows of
a sheet. That whole answer is being started again from a blank page, so the
two columns it was kept in go back off:

    workspaces.action_codes            the customer's words, per workspace
    component_progress.action_columns  where each component read them

a0042 and a0043 stay where they are rather than being taken out of the
history: a database that has run them is at a0043 and has to be able to move
*forward*, and a revision it cannot find is a database that cannot migrate at
all. So this one goes the only way that works for every environment at once -
a database at a0043 drops two columns, and a database built from nothing adds
them at a0042 and a0043 and drops them here, which is no schema and no rows
either way.

Nothing reads either column any more (the services, schemas and screens that
did were taken back out in the same change), so there is nothing to carry up
or anywhere to carry it: `{Iterator}` is the row's position in the sheet,
exactly as it was before a0042. `downgrade` puts both columns back, empty,
which is what a0043 means by a workspace nobody has answered for.

Revision ID: a0044
Revises: a0043
Create Date: 2026-11-25 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0044"
down_revision: str | None = "a0043"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    op.drop_column("component_progress", "action_columns")
    op.drop_column("workspaces", "action_codes")


def downgrade() -> None:
    op.add_column(
        "workspaces", sa.Column("action_codes", Json, nullable=False, server_default="{}")
    )
    op.add_column(
        "component_progress",
        sa.Column("action_columns", Json, nullable=False, server_default="{}"),
    )
