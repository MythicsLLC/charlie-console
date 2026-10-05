"""customer_data_rows.unreadable: the text a typed bank could not hold

A date or number the customer's file spells wrongly used to reach validation
as itself, because the transformed .xlsx carries every cell as text. Landing
it in a typed bank loses it: `date` cannot hold "not a date", so the value
became NULL, read back as "", and `validation._typed` certifies an empty cell
as readable. The "Dates and numbers are readable" check therefore passed on
data the file path flagged.

The original text is kept here, keyed by the bank slot it could not go in, so
validation sees exactly what the customer wrote.

Additive (plan §9): one defaulted column the build one release back ignores.

Revision ID: a0018
Revises: a0017
Create Date: 2026-10-05 13:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0018"
down_revision: str | Sequence[str] | None = "a0017"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("customer_data_rows", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("unreadable", Json, nullable=False, server_default=sa.text("'{}'"))
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("customer_data_rows", schema=None) as batch_op:
        batch_op.drop_column("unreadable")
