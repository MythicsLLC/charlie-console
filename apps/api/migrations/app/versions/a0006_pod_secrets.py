"""pod secrets (encrypted passwords) and what each pod's last check found

Revision ID: a0006
Revises: a0005
Create Date: 2026-09-28 19:30:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'a0006'
down_revision: Union[str, Sequence[str], None] = 'a0005'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table('pod_secrets',
    sa.Column('pod_id', sa.Integer(), autoincrement=False, nullable=False),
    sa.Column('key_version', sa.String(length=20), nullable=False),
    sa.Column('nonce', sa.LargeBinary(length=12), nullable=False),
    sa.Column('ciphertext', sa.LargeBinary(), nullable=False),
    sa.Column('set_by', sa.String(length=120), nullable=False),
    sa.Column('set_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['pod_id'], ['pods.id'], name=op.f('fk_pod_secrets_pod_id_pods'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('pod_id', name=op.f('pk_pod_secrets'))
    )
    if op.get_bind().dialect.name == 'postgresql':
        # Kept on downgrade: PostgreSQL cannot drop an enum value in place.
        op.execute("ALTER TYPE pod_status ADD VALUE IF NOT EXISTS 'Rejected'")
    with op.batch_alter_table('pods', schema=None) as batch_op:
        batch_op.add_column(sa.Column('check_detail', sa.Text(), server_default='', nullable=False))
        batch_op.add_column(sa.Column('checked_by', sa.String(length=120), server_default='', nullable=False))
        # No password was ever stored before this release (the flag only
        # recorded an intention), so nothing is carried over.
        batch_op.drop_column('secret_set')


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('pods', schema=None) as batch_op:
        batch_op.add_column(sa.Column('secret_set', sa.Boolean(), server_default=sa.false(), nullable=False))
    op.execute("UPDATE pods SET secret_set = true WHERE id IN (SELECT pod_id FROM pod_secrets)")
    op.execute("UPDATE pods SET status = 'Unreachable' WHERE status = 'Rejected'")
    with op.batch_alter_table('pods', schema=None) as batch_op:
        batch_op.drop_column('checked_by')
        batch_op.drop_column('check_detail')
    op.drop_table('pod_secrets')
