"""A rule can be written for a module

Between "every component of Worker" and "every component there is" there was
nothing, and an implementation's rules fall squarely in that gap: what Core HR
checks is not what Payroll checks, and the business objects under one module
share a vocabulary the whole catalog does not. Writing the same SQL into each
business object of a module, and maintaining a copy per business object, is
what this avoids.

A module rule is written over `staging`, like the two wider scopes already
are, and runs against every component under the module whose columns it
names - across business objects, which is the whole point of it.

`rule_scope` gains the label; `rules` gains the module it reaches, null for
every rule that exists and for every other scope.

Additive (plan §9): nothing is dropped, and a build one release back sees a
scope it will not match and leaves those rules where they are.

Revision ID: a0033
Revises: a0032
Create Date: 2026-10-29 09:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0033"
down_revision: str | None = "a0032"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    # SQLite, which the unit tests migrate, has no enum types to widen: its
    # column is a VARCHAR with a CHECK that alembic does not reproduce here.
    if bind.dialect.name == "postgresql":
        op.execute("ALTER TYPE rule_scope ADD VALUE IF NOT EXISTS 'module'")
    op.add_column("rules", sa.Column("module_id", sa.Integer(), nullable=True))
    op.create_index("ix_rules_module_id", "rules", ["module_id"])
    # SQLite cannot ALTER a table to add a constraint, and the unit tests
    # migrate SQLite. The server, which is the only place this has to hold,
    # gets it.
    if bind.dialect.name == "postgresql":
        op.create_foreign_key(
            "fk_rules_module_id",
            "rules",
            "catalog_modules",
            ["module_id"],
            ["id"],
            ondelete="RESTRICT",
        )


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.drop_constraint("fk_rules_module_id", "rules", type_="foreignkey")
    op.drop_index("ix_rules_module_id", table_name="rules")
    op.drop_column("rules", "module_id")
    # The label stays on rule_scope: PostgreSQL cannot drop an enum value, and
    # no row can be left using it once the column above is gone.
