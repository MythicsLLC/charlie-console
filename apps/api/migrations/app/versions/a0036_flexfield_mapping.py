"""A flexfield says which column fills it, and what its values mean

A transform fills an attribute from the sheet column with the same name. For
the attributes a golden template carries that is the whole story, because
both sides are Oracle's own names. For a descriptive flexfield it is no story
at all: the slot is `flex3`, the attribute is `PER_INFO_DFF_Cost_Centre`
because that is what the instance calls the segment, and the customer's
workbook says "Cost Centre" - so the column was never found and the flexfield
loaded empty, with nothing anywhere saying why.

`workspace_attributes` gains the two things that fixes:

    source_column   the column of the customer's workbook that fills it
    declared_type   what its values mean - text, a date, a number

The declared type is kept apart from `data_type`, which is the slot's own.
The fifteen slots are text for every workspace (a slot cannot be a date here
and a number next door), and `charlie.services.registry` retires a row whose
`data_type` no longer matches the slot's - so writing a date into that column
would cost the flexfield its slot, and its staged values with it, on the next
pass. This one is read by the transform and by the grid, and by nothing that
allocates a column.

Additive (plan §9): both default to empty, which is exactly what every row
means today - filled by its own name, carried as text.

Revision ID: a0036
Revises: a0035
Create Date: 2026-11-02 18:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0036"
down_revision: str | None = "a0035"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "workspace_attributes",
        sa.Column("source_column", sa.String(length=200), nullable=False, server_default=""),
    )
    op.add_column(
        "workspace_attributes",
        sa.Column("declared_type", sa.String(length=20), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("workspace_attributes", "declared_type")
    op.drop_column("workspace_attributes", "source_column")
