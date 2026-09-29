"""uploads (the push queue) and api_calls (the Logs page)

Revision ID: a0008
Revises: a0007
Create Date: 2026-09-29 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'a0008'
down_revision: Union[str, Sequence[str], None] = 'a0007'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql')
STATUS = ('Queued', 'In progress', 'Succeeded', 'Completed with errors', 'Failed', 'Cancelled')
PHASE = ('ucm', 'submit', 'import', 'load', 'done')


def upgrade() -> None:
    """Upgrade schema. Additive only: the previous build runs on it (plan §9)."""
    op.create_table('uploads',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('workspace_id', sa.Integer(), nullable=False),
    sa.Column('business_object_id', sa.Integer(), nullable=False),
    sa.Column('dat_file_id', sa.Integer(), nullable=False),
    sa.Column('pod_id', sa.Integer(), nullable=False),
    sa.Column('file_name', sa.String(length=255), nullable=False),
    sa.Column('status', sa.Enum(*STATUS, name='upload_status'), nullable=False),
    sa.Column('phase', sa.Enum(*PHASE, name='upload_phase'), nullable=False),
    sa.Column('content_id', sa.String(length=120), nullable=False),
    sa.Column('request_id', sa.String(length=120), nullable=False),
    sa.Column('records', sa.Integer(), nullable=False),
    sa.Column('imported', sa.Integer(), nullable=False),
    sa.Column('loaded', sa.Integer(), nullable=False),
    sa.Column('errors', sa.Integer(), nullable=False),
    sa.Column('import_percent', sa.Integer(), nullable=False),
    sa.Column('load_percent', sa.Integer(), nullable=False),
    sa.Column('error', sa.Text(), nullable=False),
    sa.Column('started_by', sa.String(length=120), nullable=False),
    sa.Column('started_at', sa.DateTime(timezone=True), nullable=False),
    sa.Column('phase_times', Json, nullable=False),
    sa.Column('finished_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('next_poll_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('attempts', sa.Integer(), nullable=False),
    sa.ForeignKeyConstraint(['business_object_id'], ['catalog_business_objects.id'], name=op.f('fk_uploads_business_object_id_catalog_business_objects'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['dat_file_id'], ['dat_files.id'], name=op.f('fk_uploads_dat_file_id_dat_files'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['pod_id'], ['pods.id'], name=op.f('fk_uploads_pod_id_pods'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_uploads_workspace_id_workspaces'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_uploads'))
    )
    with op.batch_alter_table('uploads', schema=None) as batch_op:
        for column in ('business_object_id', 'next_poll_at', 'pod_id', 'status', 'workspace_id'):
            batch_op.create_index(batch_op.f(f'ix_uploads_{column}'), [column], unique=False)

    op.create_table('api_calls',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('upload_id', sa.Integer(), nullable=False),
    sa.Column('pod_id', sa.Integer(), nullable=False),
    sa.Column('method', sa.String(length=10), nullable=False),
    sa.Column('path', sa.String(length=500), nullable=False),
    sa.Column('status', sa.Integer(), nullable=True),
    sa.Column('summary', sa.Text(), nullable=False),
    sa.Column('latency_ms', sa.Integer(), nullable=False),
    sa.Column('at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['upload_id'], ['uploads.id'], name=op.f('fk_api_calls_upload_id_uploads'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_api_calls'))
    )
    with op.batch_alter_table('api_calls', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_api_calls_at'), ['at'], unique=False)
        batch_op.create_index(batch_op.f('ix_api_calls_upload_id'), ['upload_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table('api_calls')
    op.drop_table('uploads')
    # PostgreSQL keeps enum types after their tables are dropped.
    for name in ('upload_status', 'upload_phase'):
        sa.Enum(name=name).drop(op.get_bind(), checkfirst=True)
