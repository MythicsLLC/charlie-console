"""A workspace says how its customer writes dates

Two numbers before a year say nothing about which one is the month: 3/4/2024
is the 3rd of April to half the world and the 4th of March to the other half.
The transform reads the column to settle it (`services/transform.date_order`)
and that works for a file which settles it - 11/23/1987 has no 23rd month.
For a file where every value reads both ways there is nothing to read, and
the console picked day first and said nothing, so a US workbook loaded with
its months and days swapped and every date in it was wrong by a silent
guess.

`workspaces` gains the answer being given instead of guessed:

    date_format   what this customer's dates are written as, as the dropdown
                  beside the workbook upload offers it ("DD/MM/YYYY",
                  "MM/DD/YYYY", "YYYY-MM-DD", "DD-MON-YYYY")

Additive (plan §9): empty is what every workspace means today - nobody has
said, so each column settles its own order from its own values.

Revision ID: a0037
Revises: a0036
Create Date: 2026-11-03 19:30:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0037"
down_revision: str | None = "a0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "workspaces",
        sa.Column("date_format", sa.String(length=20), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("workspaces", "date_format")
