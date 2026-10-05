"""A report need not fill a reference table.

A custom report is run and read; only the reports that feed lookups,
legislations and the rest name a table to fill.

Revision ID: a0013
Revises: a0012
Create Date: 2026-09-30 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0013"
down_revision: str | Sequence[str] | None = "a0012"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("reports", schema=None) as batch_op:
        batch_op.alter_column(
            "target_table", existing_type=sa.String(length=60), nullable=True
        )


def downgrade() -> None:
    """Downgrade schema."""
    # A report that fills nothing has no table to put back; the column took
    # no default before, so those rows are given the shared lookup table.
    op.execute(sa.text("UPDATE reports SET target_table = 'ref_lookup' WHERE target_table IS NULL"))
    with op.batch_alter_table("reports", schema=None) as batch_op:
        batch_op.alter_column(
            "target_table", existing_type=sa.String(length=60), nullable=False
        )
