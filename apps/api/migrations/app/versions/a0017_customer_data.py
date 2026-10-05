"""customer_data_rows: the customer's records in generic attribute banks

Customer records only existed inside a validation run's throwaway schema, so
nothing could query them between runs and every run re-parsed the .xlsx. They
now land in one table whose columns are generic banks, one per datatype Oracle
Fusion Cloud uses, filled per workbook tab by the worker.

The bank layout is copied here, as a0014 copies the helper it needs, so this
migration stays fixed even when charlie.services.banks moves.

Additive (plan §9): every new column is nullable or defaulted and the build one
release back ignores all of it, so it still runs on this schema.

Revision ID: a0017
Revises: a0015
Create Date: 2026-10-05 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0017"
down_revision: str | Sequence[str] | None = "a0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

# (prefix, how many, the column type) -- the layout of charlie.services.banks.
BANKS = (
    ("attribute", 500, lambda: sa.String(240)),
    ("attribute_text", 10, sa.Text),
    ("attribute_clob", 5, sa.Text),
    # Unconstrained in PostgreSQL (Oracle NUMBER is precision 38, scale to
    # 127, held exactly); SQLite has no decimal type and needs an explicit
    # scale to round-trip one, so it gets 12 places.
    ("attribute_number", 50, lambda: sa.Numeric().with_variant(sa.Numeric(38, 12), "sqlite")),
    ("attribute_date", 50, sa.Date),
    ("attribute_timestamp", 20, lambda: sa.DateTime(timezone=True)),
    ("attribute_time", 10, sa.Time),
    ("attribute_flag", 20, lambda: sa.String(1)),
    ("attribute_blob", 5, sa.LargeBinary),
)


def _bank_columns():
    return [
        sa.Column(f"{prefix}{index}", build(), nullable=True)
        for prefix, count, build in BANKS
        for index in range(1, count + 1)
    ]


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "customer_data_rows",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("workspace_id", sa.Integer(), nullable=False),
        sa.Column("component_id", sa.Integer(), nullable=False),
        sa.Column("workbook_id", sa.Integer(), nullable=False),
        sa.Column("sheet_name", sa.String(length=120), nullable=False),
        sa.Column("record_no", sa.Integer(), nullable=False),
        sa.Column("stage", sa.String(length=10), nullable=False),
        sa.Column("loaded_at", sa.DateTime(timezone=True), nullable=False),
        *_bank_columns(),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
            name=op.f("fk_customer_data_rows_workspace_id_workspaces"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["component_id"],
            ["catalog_components.id"],
            name=op.f("fk_customer_data_rows_component_id_catalog_components"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["workbook_id"],
            ["customer_workbooks.id"],
            name=op.f("fk_customer_data_rows_workbook_id_customer_workbooks"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_customer_data_rows")),
        sa.UniqueConstraint(
            "workspace_id",
            "component_id",
            "record_no",
            name=op.f("uq_customer_data_rows_workspace_id"),
        ),
    )
    op.create_index(
        op.f("ix_customer_data_rows_workbook_id"), "customer_data_rows", ["workbook_id"]
    )
    op.create_index(
        "ix_customer_data_rows_slice", "customer_data_rows", ["workspace_id", "component_id"]
    )

    with op.batch_alter_table("component_attributes", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("column_name", sa.String(length=30), nullable=False, server_default="")
        )

    with op.batch_alter_table("customer_workbooks", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("status", sa.String(length=20), nullable=False, server_default="")
        )
        batch_op.add_column(sa.Column("next_poll_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"))
        batch_op.add_column(sa.Column("error", sa.Text(), nullable=False, server_default=""))
    # The worker's landing queue reads this on every pass.
    op.create_index(
        op.f("ix_customer_workbooks_next_poll_at"), "customer_workbooks", ["next_poll_at"]
    )

    with op.batch_alter_table("component_progress", schema=None) as batch_op:
        batch_op.add_column(sa.Column("landed_workbook_id", sa.Integer(), nullable=True))
        batch_op.add_column(
            sa.Column("landed_rows", sa.Integer(), nullable=False, server_default="0")
        )
        batch_op.add_column(sa.Column("landed_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(
            sa.Column("land_notes", Json, nullable=False, server_default=sa.text("'[]'"))
        )
        batch_op.create_foreign_key(
            batch_op.f("fk_component_progress_landed_workbook_id_customer_workbooks"),
            "customer_workbooks",
            ["landed_workbook_id"],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("component_progress", schema=None) as batch_op:
        batch_op.drop_constraint(
            batch_op.f("fk_component_progress_landed_workbook_id_customer_workbooks"),
            type_="foreignkey",
        )
        batch_op.drop_column("land_notes")
        batch_op.drop_column("landed_at")
        batch_op.drop_column("landed_rows")
        batch_op.drop_column("landed_workbook_id")
    op.drop_index(op.f("ix_customer_workbooks_next_poll_at"), table_name="customer_workbooks")
    with op.batch_alter_table("customer_workbooks", schema=None) as batch_op:
        batch_op.drop_column("error")
        batch_op.drop_column("attempts")
        batch_op.drop_column("next_poll_at")
        batch_op.drop_column("status")
    with op.batch_alter_table("component_attributes", schema=None) as batch_op:
        batch_op.drop_column("column_name")
    op.drop_index("ix_customer_data_rows_slice", table_name="customer_data_rows")
    op.drop_index(op.f("ix_customer_data_rows_workbook_id"), table_name="customer_data_rows")
    op.drop_table("customer_data_rows")
