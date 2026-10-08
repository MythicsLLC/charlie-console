"""The three models a0004 inserted are gone

`a0004` seeded the library with `SQL Author`, `Fast Drafter` and
`Deep Reviewer`, so every install has shown three models nobody there added,
one of them active. Administrators keep this list themselves - that is what
the library is for - and a list that arrives pre-filled with somebody else's
choices reads as demo data, because it is.

Deleted by `model_id`, so a model an administrator added stays whatever its
name. Nothing else is touched: a library with its own models keeps them, and
a library with only these is left empty, which is the honest state of a
console nobody has configured yet.

`a0004`'s insert is not rewritten. An install already past it has run that
statement, and changing history would only mean the two disagree.

Revision ID: a0021
Revises: a0020
Create Date: 2026-10-08 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0021"
down_revision: str | Sequence[str] | None = "a0020"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

SEEDED = ("claude-opus-5", "claude-haiku-4-5", "claude-sonnet-5")


def upgrade() -> None:
    """Upgrade schema."""
    models = sa.table("ai_models", sa.column("model_id", sa.String))
    op.execute(models.delete().where(models.c.model_id.in_(SEEDED)))


def downgrade() -> None:
    """Downgrade schema.

    They are not put back. They were demo rows, and an administrator who
    wants one adds it in a minute; restoring them would push somebody else's
    choices into a library that has since been made their own.
    """
