"""the Clerk invitation that let a person in

Revision ID: i0002
Revises: i0001
Create Date: 2026-12-14 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "i0002"
down_revision: str | Sequence[str] | None = "i0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    # Clerk's id for the invitation this person was sent (inv_...), kept so it
    # can be revoked when the account is deleted and so the Users page can say
    # whether somebody has been asked and has not yet arrived. Null for the
    # seeded accounts and for anybody added before invitations existed.
    op.add_column("users", sa.Column("invite_id", sa.String(length=255), nullable=True))
    op.add_column("users", sa.Column("invited_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("users", "invited_at")
    op.drop_column("users", "invite_id")
