"""What the rule editor offers is an administrator's answer, not a build's

Two things stand between the SQL assistant and the person writing a rule:
describing the rule in plain English, which spends the active model's key,
and copying the brief for whichever assistant the author already has open,
which spends nothing and goes to a model this server never hears about.

Both were constants in the web build - `NLP_ENABLED` and `COPY_PROMPT`, each
false - so turning either on meant a release. They are decisions about what a
customer's analysts are allowed to do with an API key the customer pays for,
which is the administrator's question and not the packager's. So they move
into the database, beside the models they spend, and onto the AI assistant
page where the models are kept.

    ai_switches   one row, id 1
      nlp_enabled      the editor's NLP tab
      prompt_enabled   the Copy prompt button
      changed_by/at    who last answered, and when

One row because two switches are not a library, and a table that can hold two
answers to one question is a table somebody has to reconcile. The row is made
on first read rather than seeded here, so an install that never opens the page
carries no row and reads as both off - which is what the build they replace
did.

Revision ID: a0041
Revises: a0040
Create Date: 2026-11-18 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0041"
down_revision: str | None = "a0040"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ai_switches",
        sa.Column("id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("nlp_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("prompt_enabled", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("changed_by", sa.String(length=120), nullable=False, server_default=""),
        sa.Column(
            "changed_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.func.now()
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_ai_switches")),
    )


def downgrade() -> None:
    op.drop_table("ai_switches")
