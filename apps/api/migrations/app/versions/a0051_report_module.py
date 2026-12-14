"""a report belongs to a module of the HDL Library

Revision ID: a0051
Revises: a0050
Create Date: 2026-12-14 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0051"
down_revision: str | Sequence[str] | None = "a0050"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    # Nullable: every report that already exists has no module, and none can
    # be invented for it. RESTRICT rather than SET NULL, so deleting a module
    # cannot quietly unfile the reports that name it - the catalog refuses the
    # delete and says which reports are in the way.
    # In batch, as every other migration here that adds a key does: SQLite
    # cannot ALTER a constraint onto a table, and the tests run on SQLite.
    with op.batch_alter_table("reports", schema=None) as batch_op:
        batch_op.add_column(sa.Column("module_id", sa.Integer(), nullable=True))
        batch_op.create_index(batch_op.f("ix_reports_module_id"), ["module_id"])
        batch_op.create_foreign_key(
            batch_op.f("fk_reports_module_id_catalog_modules"),
            "catalog_modules",
            ["module_id"],
            ["id"],
            ondelete="RESTRICT",
        )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("reports", schema=None) as batch_op:
        batch_op.drop_constraint(
            batch_op.f("fk_reports_module_id_catalog_modules"), type_="foreignkey"
        )
        batch_op.drop_index(batch_op.f("ix_reports_module_id"))
        batch_op.drop_column("module_id")
