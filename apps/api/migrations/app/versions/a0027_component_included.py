"""A business object chooses which of its components take part in its output

A workspace loads a business object as a whole: every component in it went
into the .dat and every one of them got a tab in the error report. There is
no way to say "not this one, not this time" - a component the customer has
nothing for yet, or one being handled separately - except by removing it from
the workspace, which throws away its rows, its runs and its rules.

So a workspace component now says whether it is in. Left out, it keeps
everything it has and simply does not go into the .dat or the error report,
and the .dat records it as left out rather than as unvalidated.

Additive (plan §9): every component already in a workspace is included,
which is what every .dat built before this did.

Revision ID: a0027
Revises: a0026
Create Date: 2026-10-14 11:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0027"
down_revision: str | None = "a0026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "workspace_components",
        sa.Column("included", sa.Boolean(), nullable=False, server_default=sa.true()),
    )


def downgrade() -> None:
    op.drop_column("workspace_components", "included")
