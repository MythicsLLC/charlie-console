"""dat files: each business object's generated .dat

Revision ID: a0007
Revises: a0006
Create Date: 2026-09-29 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'a0007'
down_revision: Union[str, Sequence[str], None] = 'a0006'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql')


def upgrade() -> None:
    """Upgrade schema. Additive only: the previous build runs on it (plan §9)."""
    op.create_table('dat_files',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('workspace_id', sa.Integer(), nullable=False),
    sa.Column('business_object_id', sa.Integer(), nullable=False),
    sa.Column('file_name', sa.String(length=255), nullable=False),
    sa.Column('file_key', sa.String(length=255), nullable=False),
    sa.Column('size', sa.Integer(), nullable=False),
    sa.Column('sha256', sa.String(length=64), nullable=False),
    sa.Column('records', sa.Integer(), nullable=False),
    sa.Column('components', Json, nullable=False),
    sa.Column('skipped', Json, nullable=False),
    sa.Column('created_by', sa.String(length=120), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['business_object_id'], ['catalog_business_objects.id'], name=op.f('fk_dat_files_business_object_id_catalog_business_objects'), ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['workspace_id'], ['workspaces.id'], name=op.f('fk_dat_files_workspace_id_workspaces'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_dat_files'))
    )
    with op.batch_alter_table('dat_files', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_dat_files_business_object_id'), ['business_object_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_dat_files_workspace_id'), ['workspace_id'], unique=False)


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('dat_files', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_dat_files_workspace_id'))
        batch_op.drop_index(batch_op.f('ix_dat_files_business_object_id'))
    op.drop_table('dat_files')
