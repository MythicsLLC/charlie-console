"""A run keeps every line it flagged, and the reason to put beside it

Validation said how many records failed and showed the first fifty of them.
What an analyst then has to do is send the customer the records to fix, which
meant reading them off a screen.

So a run now keeps every line each check flagged, not a sample of them, and
the reason the rule carried when it ran. The failed records workbook is built
from those: one sheet per component, the record exactly as the customer sent
it, and the reason appended to it.

`excluded` stays what it was - the lines kept out of the .dat - because the
file is built from that one and must never be built from the wider set. Every
line a warning flagged is in `flagged` and in no sense excluded.

Additive (plan §9): both are empty for every run already recorded, and a
workbook built from one of those says it has nothing to show rather than
pretending the run passed.

Revision ID: a0026
Revises: a0025
Create Date: 2026-10-13 22:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0026"
down_revision: str | None = "a0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    op.add_column("run_results", sa.Column("flagged", Json, nullable=False, server_default="[]"))
    op.add_column("run_results", sa.Column("reason", sa.Text(), nullable=False, server_default=""))


def downgrade() -> None:
    op.drop_column("run_results", "reason")
    op.drop_column("run_results", "flagged")
