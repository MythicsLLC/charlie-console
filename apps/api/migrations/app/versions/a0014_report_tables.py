"""Each report fills a table of its own, named on the report itself.

A report's columns are whatever it returns, so fitting every report into one
of a handful of built-in reference tables refused perfectly good reports
("The report's columns don't fit ref_lookup"). Instead each report carries
the name of the table it fills and the columns its last run returned, and
rules read it by that name.

Additive (plan §9): `target_table` stays as the previous build wrote it, so
one release back still runs. New rows leave it null.

Revision ID: a0014
Revises: a0013
Create Date: 2026-09-30 12:00:00.000000

"""

import re
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0014"
down_revision: str | Sequence[str] | None = "a0013"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

PREFIX = "rpt_"
LIMIT = 60


def _snake(label: str) -> str:
    """As charlie.services.rule_schema.snake, kept here so the migration is
    fixed even when that moves."""
    text = re.sub(r"[^A-Za-z0-9]+", "_", label)
    text = re.sub(r"(.)([A-Z][a-z]+)", r"\1_\2", text)
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", text)
    return re.sub(r"_+", "_", text).strip("_").lower()


def _named(name: str, taken: set[str]) -> str:
    stem = _snake(name)[: LIMIT - len(PREFIX)].strip("_") or "report"
    candidate = PREFIX + stem
    suffix = 2
    while candidate in taken:
        tail = f"_{suffix}"
        candidate = (PREFIX + stem)[: LIMIT - len(tail)] + tail
        suffix += 1
    taken.add(candidate)
    return candidate


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("reports", schema=None) as batch_op:
        batch_op.add_column(sa.Column("table_name", sa.String(length=60), nullable=True))
        batch_op.add_column(
            sa.Column("columns", Json, nullable=False, server_default=sa.text("'[]'"))
        )
        batch_op.add_column(sa.Column("columns_at", sa.DateTime(timezone=True), nullable=True))
    with op.batch_alter_table("pod_reference_data", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("columns", Json, nullable=False, server_default=sa.text("'[]'"))
        )

    # A report that filled a built-in reference table keeps filling it; every
    # other report is given a table named after itself.
    connection = op.get_bind()
    rows = connection.execute(
        sa.text("SELECT id, name, target_table FROM reports ORDER BY id")
    ).all()
    taken = {str(r.target_table) for r in rows if r.target_table}
    for row in rows:
        name = str(row.target_table) if row.target_table else _named(str(row.name), taken)
        connection.execute(
            sa.text("UPDATE reports SET table_name = :table WHERE id = :id"),
            {"table": name, "id": row.id},
        )

    # Left nullable: one release back still inserts reports without it, and
    # the new build names a table for any row that arrives without one.
    with op.batch_alter_table("reports", schema=None) as batch_op:
        batch_op.create_unique_constraint(batch_op.f("uq_reports_table_name"), ["table_name"])


def downgrade() -> None:
    """Downgrade schema."""
    # target_table was never dropped, so nothing has to be put back into it.
    with op.batch_alter_table("pod_reference_data", schema=None) as batch_op:
        batch_op.drop_column("columns")
    with op.batch_alter_table("reports", schema=None) as batch_op:
        batch_op.drop_constraint(batch_op.f("uq_reports_table_name"), type_="unique")
        batch_op.drop_column("columns_at")
        batch_op.drop_column("columns")
        batch_op.drop_column("table_name")
