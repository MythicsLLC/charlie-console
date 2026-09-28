"""user revisions, so every API worker sees identity changes at once

Revision ID: a0005
Revises: a0004
Create Date: 2026-09-28 18:20:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'a0005'
down_revision: Union[str, Sequence[str], None] = 'a0004'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table('user_revisions',
    sa.Column('user_id', sa.Integer(), autoincrement=False, nullable=False),
    sa.Column('revision', sa.Integer(), nullable=False),
    sa.PrimaryKeyConstraint('user_id', name=op.f('pk_user_revisions'))
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table('user_revisions')
