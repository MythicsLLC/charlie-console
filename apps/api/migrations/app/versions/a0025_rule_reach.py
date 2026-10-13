"""A rule can be written for a business object, or for anything

Every written rule belonged to one component, because its SQL named that
component's staging table and could name nothing else. But most of what an
implementation checks is not about one component: a person number is a person
number wherever it is loaded, and the rules a customer agrees on are usually
"everywhere in Worker" or "everywhere, full stop". Writing the same SQL into
twenty components, and maintaining twenty copies of it, is what this avoids.

So a rule now says how wide it reaches. A business object's rule runs against
every component under it; a global one against any component at all. Both are
written over `staging`, which is the component being validated, whichever one
that is - a run puts its rows there under that name as well as their own, so
nothing rewrites the SQL on its way to the sandbox
(`charlie.services.rule_schema.PORTABLE`).

Which components such a rule actually reaches is a question about the rule,
not a thing it declares: it is offered to the components whose columns it
names and withheld from the rest
(`charlie.services.rule_schema.fits`).

`rule_scope` gains the two labels. Its labels were the enum's member names
until now, which happened to equal their values; "global" cannot be a member
name in Python, so the column is declared by value from here on and every
existing row reads back as it always did.

Additive (plan §9): nothing is dropped, `business_object_id` is null for every
rule that exists, and a build one release back sees scopes it will not match
and leaves them where they are.

Revision ID: a0025
Revises: a0024
Create Date: 2026-10-13 18:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0025"
down_revision: str | None = "a0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    # SQLite, which the unit tests migrate, has no enum types to widen: its
    # column is a VARCHAR with a CHECK that alembic does not reproduce here.
    if bind.dialect.name == "postgresql":
        op.execute("ALTER TYPE rule_scope ADD VALUE IF NOT EXISTS 'business_object'")
        op.execute("ALTER TYPE rule_scope ADD VALUE IF NOT EXISTS 'global'")
    op.add_column("rules", sa.Column("business_object_id", sa.Integer(), nullable=True))
    op.create_index("ix_rules_business_object_id", "rules", ["business_object_id"])
    # SQLite cannot ALTER a table to add a constraint, and the unit tests
    # migrate SQLite. The server, which is the only place this has to hold,
    # gets it.
    if bind.dialect.name == "postgresql":
        op.create_foreign_key(
            "fk_rules_business_object_id",
            "rules",
            "catalog_business_objects",
            ["business_object_id"],
            ["id"],
            ondelete="RESTRICT",
        )


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.drop_constraint("fk_rules_business_object_id", "rules", type_="foreignkey")
    op.drop_index("ix_rules_business_object_id", table_name="rules")
    op.drop_column("rules", "business_object_id")
    # The two labels stay on rule_scope: PostgreSQL cannot drop an enum value,
    # and no row can be left using one once the scopes above are gone.
