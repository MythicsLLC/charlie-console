"""pods' miscellaneous setup (action codes, status mapping)

Revision ID: a0010
Revises: a0009
Create Date: 2026-09-29 16:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'a0010'
down_revision: Union[str, Sequence[str], None] = 'a0009'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), 'postgresql')


def upgrade() -> None:
    """Upgrade schema. Additive only: the previous build runs on it (plan §9)."""
    with op.batch_alter_table('pods', schema=None) as batch_op:
        batch_op.add_column(sa.Column('misc_setup', Json, nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table('pods', schema=None) as batch_op:
        batch_op.drop_column('misc_setup')
