"""Oracle's messages for a load, kept row by row

The last thing a push does is ask Oracle what it made of the file. Those
messages were turned into the error report workbook and then dropped, so
the only record of them was an .xlsx on disk and three counts on the
archive. "What went wrong with record 100024" meant downloading a
spreadsheet and opening Excel, for a load whose records are no longer in
this database to look at.

They are now kept as rows as well, in the order Oracle sent them, so the
console can show what it said. The workbook is unchanged and still built
from the same list: it is what gets sent on to a customer.

Additive (plan §9). Loads already finished keep their workbook and have no
rows; the console says so rather than showing an empty table.

Revision ID: a0030
Revises: a0029
Create Date: 2026-10-26 14:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0030"
down_revision: str | None = "a0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "load_messages",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("upload_id", sa.Integer(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("dat_file", sa.String(length=255), nullable=False),
        sa.Column("business_object", sa.String(length=120), nullable=False),
        sa.Column("process", sa.String(length=120), nullable=False),
        sa.Column("line", sa.Integer(), nullable=False),
        sa.Column("user_key", sa.String(length=400), nullable=False),
        sa.Column("source_system_owner", sa.String(length=120), nullable=False),
        sa.Column("source_system_id", sa.String(length=255), nullable=False),
        sa.Column("kind", sa.String(length=40), nullable=False),
        sa.Column("severity", sa.String(length=10), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("details", sa.Text(), nullable=False),
        sa.ForeignKeyConstraint(["upload_id"], ["uploads.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_load_messages_upload_id", "load_messages", ["upload_id"])


def downgrade() -> None:
    op.drop_index("ix_load_messages_upload_id", table_name="load_messages")
    op.drop_table("load_messages")
