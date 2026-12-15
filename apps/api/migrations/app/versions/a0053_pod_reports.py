"""which reports a pod loads reference data from

Revision ID: a0053
Revises: a0052
Create Date: 2026-12-15 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0053"
down_revision: str | Sequence[str] | None = "a0052"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "pod_reports",
        sa.Column("pod_id", sa.Integer(), nullable=False),
        sa.Column("report_id", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(
            ["pod_id"], ["pods.id"], name=op.f("fk_pod_reports_pod_id_pods"), ondelete="CASCADE"
        ),
        sa.ForeignKeyConstraint(
            ["report_id"],
            ["reports.id"],
            name=op.f("fk_pod_reports_report_id_reports"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("pod_id", "report_id", name=op.f("pk_pod_reports")),
    )
    op.create_index(op.f("ix_pod_reports_pod_id"), "pod_reports", ["pod_id"])
    op.create_index(op.f("ix_pod_reports_report_id"), "pod_reports", ["report_id"])

    # Every pod that exists keeps what it had. Until now a pod offered the
    # whole library, so leaving the table empty would quietly take every
    # report away from every pod on the day this ships - a pod that could
    # load its reference data in the morning could not in the afternoon, and
    # nothing on screen would say why. Giving each pod the library it was
    # already being offered changes nothing for anybody; from here the set is
    # explicit, and narrowing it is somebody's decision rather than a
    # migration's.
    op.execute(
        sa.text("INSERT INTO pod_reports (pod_id, report_id) SELECT p.id, r.id FROM pods p CROSS JOIN reports r")
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(op.f("ix_pod_reports_report_id"), table_name="pod_reports")
    op.drop_index(op.f("ix_pod_reports_pod_id"), table_name="pod_reports")
    op.drop_table("pod_reports")
