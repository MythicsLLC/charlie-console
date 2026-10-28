"""How many passes at a rule a model gets, kept with the model

The rule editor asked the analyst: a dropdown, "up to 4 attempts", beside
the box where a rule is described in plain English. It is the wrong person
to ask. How many times it is worth handing a model its own errors is a
property of the model - a cheap one may need four passes where a careful
one needs two - and the analyst describing a rule has no way to judge it,
nor any reason to care.

It lives on the model now, beside its effort and its token budget, where an
administrator sets it once. Exactly one model is active, so the active one's
number is the default everywhere, and the request may still name its own
for anything that needs to.

Additive (plan §9). Models already in the library get 4, which is what the
dropdown defaulted to.

Revision ID: a0032
Revises: a0031
Create Date: 2026-10-28 11:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0032"
down_revision: str | None = "a0031"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "ai_models", sa.Column("attempts", sa.Integer(), nullable=False, server_default="4")
    )


def downgrade() -> None:
    op.drop_column("ai_models", "attempts")
