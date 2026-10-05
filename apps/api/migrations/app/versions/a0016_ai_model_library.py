"""ai_models becomes a library administrators keep themselves

Anthropic releases models faster than Charlie ships, so the list cannot stay
something only a migration can change. The AI assistant page becomes a
library like the Report Library: add, edit, try and delete. That needs the
two things the page shows which the table did not hold - what a model is kept
for (the tabs), and who added it when (the "Added" column and the stat).

Additive (plan §9): both new columns are defaulted and `category` is
backfilled from what each seeded row was already for, so the build one
release back still runs on this schema and simply ignores them.

Revision ID: a0016
Revises: a0015
Create Date: 2026-10-01 14:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0016"
down_revision: str | Sequence[str] | None = "a0015"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

CATEGORY = ("writing", "drafting", "review")
# What a0004 seeded each row for, so the tabs are right the first time.
SEEDED = {
    "claude-opus-5": "writing",
    "claude-haiku-4-5": "drafting",
    "claude-sonnet-5": "review",
}


def upgrade() -> None:
    """Upgrade schema."""
    category = sa.Enum(*CATEGORY, name="ai_model_category")
    category.create(op.get_bind(), checkfirst=True)
    with op.batch_alter_table("ai_models", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("category", category, nullable=False, server_default="writing")
        )
        batch_op.add_column(
            sa.Column("created_by", sa.String(length=120), nullable=False, server_default="")
        )
        # NOT NULL, like the model declares it: the default fills the rows
        # already there, which SQLite's table rebuild needs in any case.
        batch_op.add_column(
            sa.Column(
                "created_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("CURRENT_TIMESTAMP"),
            )
        )

    connection = op.get_bind()
    for model_id, kind in SEEDED.items():
        connection.execute(
            sa.text("UPDATE ai_models SET category = :kind WHERE model_id = :model_id"),
            {"kind": kind, "model_id": model_id},
        )
    # The seeded rows were not added by a person, and saying so is honester
    # than attributing them to whoever happens to be looking at the page.
    connection.execute(
        sa.text("UPDATE ai_models SET created_by = 'Charlie' WHERE created_by = ''")
    )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("ai_models", schema=None) as batch_op:
        batch_op.drop_column("created_at")
        batch_op.drop_column("created_by")
        batch_op.drop_column("category")
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        sa.Enum(name="ai_model_category").drop(bind, checkfirst=True)
