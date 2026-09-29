"""reports (BI Publisher library) and pod_reference_data

Revision ID: a0009
Revises: a0008
Create Date: 2026-09-29 14:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'a0009'
down_revision: Union[str, Sequence[str], None] = 'a0008'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql')


def upgrade() -> None:
    """Upgrade schema. Additive only: the previous build runs on it (plan §9)."""
    op.create_table('reports',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('name', sa.String(length=120), nullable=False),
    sa.Column('catalog_path', sa.String(length=500), nullable=False),
    sa.Column('category', sa.Enum('lookup', 'mandatory', 'validation', name='report_category'), nullable=False),
    sa.Column('target_table', sa.String(length=60), nullable=False),
    sa.Column('params', Json, nullable=False),
    sa.Column('created_by', sa.String(length=120), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_reports')),
    sa.UniqueConstraint('name', name=op.f('uq_reports_name'))
    )
    op.create_table('pod_reference_data',
    sa.Column('pod_id', sa.Integer(), nullable=False),
    sa.Column('table_name', sa.String(length=60), nullable=False),
    sa.Column('report_id', sa.Integer(), nullable=True),
    sa.Column('rows', Json, nullable=False),
    sa.Column('row_count', sa.Integer(), nullable=False),
    sa.Column('loaded_by', sa.String(length=120), nullable=False),
    sa.Column('loaded_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['pod_id'], ['pods.id'], name=op.f('fk_pod_reference_data_pod_id_pods'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['report_id'], ['reports.id'], name=op.f('fk_pod_reference_data_report_id_reports'), ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('pod_id', 'table_name', name=op.f('pk_pod_reference_data'))
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table('pod_reference_data')
    op.drop_table('reports')
    sa.Enum(name='report_category').drop(op.get_bind(), checkfirst=True)
