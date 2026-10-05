"""reference_loads and reference_load_items: running reports in the worker

A lookups or mandatory-fields report runs for ten to fifteen minutes on a
busy pod, which no request may be held open for. Report runs move to the
worker and its queue (ADR 0008, the pattern `uploads` set): a batch row with
one item per report, claimed when `next_poll_at` is due.

`pod_reference_data` gains the batch each set of rows came from and the
moment that batch started, so lookups and mandatory fields loaded together
can be shown as one load even though they finished minutes apart.

Additive (plan §9): every new column is nullable or defaulted and the build
one release back ignores all of it, so it still runs on this schema.

Revision ID: a0015
Revises: a0014
Create Date: 2026-10-01 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0015"
down_revision: str | Sequence[str] | None = "a0014"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

KIND = ("load", "try")
STATUS = ("Queued", "In progress", "Succeeded", "Completed with errors", "Failed", "Cancelled")
ITEM_STATUS = ("Queued", "Running", "Succeeded", "Failed", "Cancelled")


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "reference_loads",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("pod_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.Enum(*KIND, name="reference_load_kind"), nullable=False),
        sa.Column("status", sa.Enum(*STATUS, name="reference_load_status"), nullable=False),
        sa.Column("error", sa.Text(), nullable=False),
        sa.Column("started_by", sa.String(length=120), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("next_poll_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["pod_id"], ["pods.id"], name=op.f("fk_reference_loads_pod_id_pods"), ondelete="CASCADE"
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_reference_loads")),
    )
    op.create_index(op.f("ix_reference_loads_pod_id"), "reference_loads", ["pod_id"])
    op.create_index(op.f("ix_reference_loads_status"), "reference_loads", ["status"])
    # The worker's queue reads this on every pass.
    op.create_index(op.f("ix_reference_loads_next_poll_at"), "reference_loads", ["next_poll_at"])

    op.create_table(
        "reference_load_items",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("load_id", sa.Integer(), nullable=False),
        sa.Column("report_id", sa.Integer(), nullable=False),
        sa.Column("report_name", sa.String(length=120), nullable=False),
        sa.Column("category", sa.String(length=20), nullable=False),
        sa.Column("table_name", sa.String(length=60), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column(
            "status", sa.Enum(*ITEM_STATUS, name="reference_load_item_status"), nullable=False
        ),
        sa.Column("rows", sa.Integer(), nullable=False),
        sa.Column("error", sa.Text(), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("preview", Json, nullable=False, server_default=sa.text("'{}'")),
        sa.ForeignKeyConstraint(
            ["load_id"],
            ["reference_loads.id"],
            name=op.f("fk_reference_load_items_load_id_reference_loads"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["report_id"],
            ["reports.id"],
            name=op.f("fk_reference_load_items_report_id_reports"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_reference_load_items")),
    )
    op.create_index(op.f("ix_reference_load_items_load_id"), "reference_load_items", ["load_id"])

    # Rows a previous build wrote were loaded one report at a time, so they
    # belong to no batch: both stay null for them.
    with op.batch_alter_table("pod_reference_data", schema=None) as batch_op:
        batch_op.add_column(sa.Column("batch_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(sa.Column("load_id", sa.Integer(), nullable=True))
        batch_op.create_foreign_key(
            batch_op.f("fk_pod_reference_data_load_id_reference_loads"),
            "reference_loads",
            ["load_id"],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("pod_reference_data", schema=None) as batch_op:
        batch_op.drop_constraint(
            batch_op.f("fk_pod_reference_data_load_id_reference_loads"), type_="foreignkey"
        )
        batch_op.drop_column("load_id")
        batch_op.drop_column("batch_at")

    op.drop_index(op.f("ix_reference_load_items_load_id"), table_name="reference_load_items")
    op.drop_table("reference_load_items")
    op.drop_index(op.f("ix_reference_loads_next_poll_at"), table_name="reference_loads")
    op.drop_index(op.f("ix_reference_loads_status"), table_name="reference_loads")
    op.drop_index(op.f("ix_reference_loads_pod_id"), table_name="reference_loads")
    op.drop_table("reference_loads")

    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        for name in ("reference_load_item_status", "reference_load_status", "reference_load_kind"):
            sa.Enum(name=name).drop(bind, checkfirst=True)
