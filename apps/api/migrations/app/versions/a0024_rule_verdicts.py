"""A rule says what its findings mean, and what becomes of the record

A rule used to have one outcome: it flagged records, and the component could
not be validated until nobody did. Real loads are not that: some findings are
errors that must be fixed before anything loads, and some are warnings the
business has already accepted. And among both there are rules whose records
must simply not load - the file goes to the pod without them, rather than not
going at all.

So a rule carries three more things. `severity` says whether its findings stop
the load. `include_in_dat` says whether a record it flags still goes into the
file; every record does unless a rule says otherwise, which is why the default
is true. `reason` is what to tell the analyst about each flagged record, with
`{AttributeName}` standing for that attribute's value in the record
(`charlie.services.reasons`).

`run_results` takes copies of the first two, plus the rendered reasons and the
line numbers the run decided to leave out. The copies are the point: the .dat
is built from what a run decided, so editing a rule afterwards must not
change what an already-generated file was supposed to hold, and run history
has to keep reading the way it read on the day.

Additive (plan §9): every column has a server default that is the behaviour
one release back, so the running build reads straight past all of it.

Revision ID: a0024
Revises: a0023
Create Date: 2026-10-13 16:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0024"
down_revision: str | None = "a0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# JSONB on PostgreSQL, plain JSON elsewhere, as the app models declare it and
# as a0018 and a0023 wrote it: the unit tests migrate SQLite.
Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    bind = op.get_bind()
    severity = sa.Enum("error", "warning", name="rule_severity")
    severity.create(bind, checkfirst=True)
    op.add_column(
        "rules",
        sa.Column("severity", severity, nullable=False, server_default="error"),
    )
    op.add_column(
        "rules",
        sa.Column("include_in_dat", sa.Boolean(), nullable=False, server_default=sa.true()),
    )
    op.add_column("rules", sa.Column("reason", sa.Text(), nullable=False, server_default=""))

    # A new value on the check status, for a finding that does not stop the
    # load. The labels are the enum's member names, not the words the console
    # shows (a0004 created 'passed', 'failed', ...), so this is 'warned'.
    # ADD VALUE inside a transaction needs PostgreSQL 12 and that the value
    # is not used in the same transaction; nothing here writes it. SQLite,
    # which the unit tests migrate, has no enum types to widen.
    if bind.dialect.name == "postgresql":
        op.execute("ALTER TYPE check_status ADD VALUE IF NOT EXISTS 'warned'")

    op.add_column(
        "run_results",
        sa.Column("severity", sa.String(length=10), nullable=False, server_default="error"),
    )
    op.add_column(
        "run_results",
        sa.Column("include_in_dat", sa.Boolean(), nullable=False, server_default=sa.true()),
    )
    op.add_column(
        "run_results",
        sa.Column("reasons", Json, nullable=False, server_default="[]"),
    )
    op.add_column(
        "run_results",
        sa.Column("excluded", Json, nullable=False, server_default="[]"),
    )


def downgrade() -> None:
    for column in ("excluded", "reasons", "include_in_dat", "severity"):
        op.drop_column("run_results", column)
    for column in ("reason", "include_in_dat", "severity"):
        op.drop_column("rules", column)
    sa.Enum(name="rule_severity").drop(op.get_bind(), checkfirst=True)
    # 'warned' stays on check_status: PostgreSQL cannot drop an enum value,
    # and nothing writes it once the columns above are gone.
