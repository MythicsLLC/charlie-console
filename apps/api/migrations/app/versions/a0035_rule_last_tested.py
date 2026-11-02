"""A rule records when it was last tested, and against what

The library said a rule was configured or approved and not when anybody last
ran it, or what it ran against. Those are different facts: a rule approved on
a test over empty tables has only ever been proved to compile, and one tested
against a workspace six months ago was proved against rows that have since
been loaded, wiped and replaced. The reviewer approving it could see neither.

`rules` gains the stamp: when it last passed, who ran it, and the workspace
whose staged rows it read - null where the test was against the empty tables
the schema describes, and null again once that workspace is deleted, which is
why the name is kept beside the id.

Nothing is backfilled. Every rule that exists reads as never tested, which is
all this can honestly say about tests nobody recorded.

Additive (plan §9): nothing is dropped, and a build one release back writes
the same rows without these columns.

Revision ID: a0035
Revises: a0034
Create Date: 2026-11-02 12:30:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0035"
down_revision: str | None = "a0034"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("rules", sa.Column("tested_at", sa.DateTime(timezone=True), nullable=True))
    op.add_column(
        "rules", sa.Column("tested_by", sa.String(length=120), nullable=False, server_default="")
    )
    op.add_column("rules", sa.Column("tested_workspace_id", sa.Integer(), nullable=True))
    op.add_column(
        "rules",
        sa.Column("tested_workspace_name", sa.String(length=200), nullable=False, server_default=""),
    )
    op.create_index("ix_rules_tested_workspace_id", "rules", ["tested_workspace_id"])
    # SQLite cannot ALTER a table to add a constraint, and the unit tests
    # migrate SQLite. The server, which is the only place this has to hold,
    # gets it: a workspace that is deleted leaves the stamp reading as the
    # name it had.
    if op.get_bind().dialect.name == "postgresql":
        op.create_foreign_key(
            "fk_rules_tested_workspace_id",
            "rules",
            "workspaces",
            ["tested_workspace_id"],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.drop_constraint("fk_rules_tested_workspace_id", "rules", type_="foreignkey")
    op.drop_index("ix_rules_tested_workspace_id", table_name="rules")
    for column in ("tested_workspace_name", "tested_workspace_id", "tested_by", "tested_at"):
        op.drop_column("rules", column)
