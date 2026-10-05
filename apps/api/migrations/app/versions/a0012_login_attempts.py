"""login_attempts: the sign-in throttle's counts

Revision ID: a0012
Revises: a0011
Create Date: 2026-09-30 01:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'a0012'
down_revision: Union[str, Sequence[str], None] = 'a0011'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema. Additive only: the previous build runs on it (plan §9)."""
    op.create_table('login_attempts',
    sa.Column('key', sa.String(length=200), nullable=False),
    sa.Column('window_start', sa.DateTime(timezone=True), nullable=False),
    sa.Column('count', sa.Integer(), nullable=False),
    sa.PrimaryKeyConstraint('key', name=op.f('pk_login_attempts'))
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table('login_attempts')
