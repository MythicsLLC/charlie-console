"""which modules a customer environment runs

Revision ID: a0052
Revises: a0051
Create Date: 2026-12-14 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0052"
down_revision: str | Sequence[str] | None = "a0051"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    # Many to many: a report is about one subject area, a pod is an instance
    # with several modules live at once. No rows for a pod means nobody has
    # said yet, not that it runs nothing.
    op.create_table(
        "pod_modules",
        sa.Column("pod_id", sa.Integer(), nullable=False),
        sa.Column("module_id", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["pod_id"], ["pods.id"], name=op.f("fk_pod_modules_pod_id_pods"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["module_id"],
            ["catalog_modules.id"],
            name=op.f("fk_pod_modules_module_id_catalog_modules"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("pod_id", "module_id", name=op.f("pk_pod_modules")),
    )
    op.create_index(op.f("ix_pod_modules_pod_id"), "pod_modules", ["pod_id"])
    op.create_index(op.f("ix_pod_modules_module_id"), "pod_modules", ["module_id"])


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(op.f("ix_pod_modules_module_id"), table_name="pod_modules")
    op.drop_index(op.f("ix_pod_modules_pod_id"), table_name="pod_modules")
    op.drop_table("pod_modules")
