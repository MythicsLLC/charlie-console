"""Lookup Validation is a rule in the library, not only a check Validate makes

A value the pod's lookup does not permit has been checked since e166fd2, as a
built-in kind generated per component (`charlie.services.common_rules`,
`LOOKUP_KIND`). But it was the one built-in with no row in the rule library:
Required Values, the user keys and the rest are all there, and this one ran
without ever being listed, approved or attachable. So nobody could read what
it checks, see which components it reaches, or say on one workspace that it
should warn rather than reject.

This adds the row. It is the same check - the SQL is still generated per
component from that component's own shape, which is what `scope = common`
means - so the library gains a rule rather than the run gaining a check:
Validate already skips a built-in kind that is attached, and reports it under
the library rule's name instead (`charlie.services.validation.BUILT_IN`).

`include_in_dat` is false, with `severity = error`, so attaching it changes
nothing about the records: a value Oracle would reject is left out of the
.dat, as the built-in has always left it out (a0029). `reason` is empty on
purpose - the generated reason names the column and the value in it, and an
author's own reason only wins where they have written one.

Here rather than in the seed, which is the mockup's demo data and refuses to
run outside local, test and dev: a built-in the product ships has to reach
every database, and a customer's library is not demo data. Guarded on the
kind, so a database that already holds it - one seeded from a later
seed.json, or this migration run twice - keeps the one row.

Revision ID: a0047
Revises: a0046
Create Date: 2026-12-10 12:00:00.000000

"""

from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0047"
down_revision: str | None = "a0046"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

# `scope`, `status` and `severity` are enum types in PostgreSQL (`rule_scope`
# from a0002 and a0033, `rule_status` from a0002, `rule_severity` from a0024)
# and plain text in SQLite. Named here for the same reason as `binds` above:
# handed a bare string, PostgreSQL casts the parameter to varchar, and a
# varchar is not the enum the column holds, so the insert is refused.
Scope = sa.Enum("component", "common", "business_object", "global", "module", name="rule_scope")
Status = sa.Enum("draft", "configured", "approved", name="rule_status")
Severity = sa.Enum("error", "warning", name="rule_severity")

# The kind the generator is registered under (`common_rules.LOOKUP_KIND`).
# Spelt here rather than imported: a migration is read against the database it
# ran on, and the application it was shipped with may have moved on since.
KIND = "lookup_values"

# Read and written through typed columns rather than raw SQL: `binds` and
# `conditions` are JSON, and only the column's own type knows what that is in
# this database - text for SQLite, jsonb for PostgreSQL, where handing it a
# string is an error rather than a document.
rules = sa.table(
    "rules",
    sa.column("id", sa.Integer),
    sa.column("name", sa.String),
    sa.column("description", sa.Text),
    sa.column("scope", Scope),
    sa.column("sql", sa.Text),
    sa.column("binds", Json),
    sa.column("conditions", Json),
    sa.column("severity", Severity),
    sa.column("include_in_dat", sa.Boolean),
    sa.column("reason", sa.Text),
    sa.column("kind", sa.String),
    sa.column("generated_by", sa.String),
    sa.column("status", Status),
    sa.column("author_name", sa.String),
    sa.column("reviewed_by", sa.String),
    sa.column("review_note", sa.Text),
    sa.column("created_at", sa.DateTime(timezone=True)),
    sa.column("updated_at", sa.DateTime(timezone=True)),
)

ROW = {
    # The name the run has always reported it under, so a run from before this
    # migration and one from after name the same check the same way
    # (`validation.BUILT_IN`).
    "name": "Lookup Validation",
    "description": (
        "Every value must be one the pod's lookup permits for that attribute. "
        "Checked per attribute the pod binds to a lookup; a blank is left to "
        "Required Values."
    ),
    "scope": "common",
    # Generated per component when it runs, from that component's own shape.
    "sql": "",
    "binds": [],
    "conditions": [],
    "severity": "error",
    # An error rejects its records, which is what the built-in already does
    # with a value the pod does not permit.
    "include_in_dat": False,
    # The generated reason names the column and the value (`common_rules`).
    "reason": "",
    "kind": KIND,
    "generated_by": "manual",
    # Approved: it is the check the console already makes, not a proposal.
    "status": "approved",
    "author_name": "system",
    "reviewed_by": "admin",
    "review_note": "",
}


def upgrade() -> None:
    """The library gains the built-in, unless it already holds it."""
    conn = op.get_bind()
    held = conn.execute(sa.select(rules.c.id).where(rules.c.kind == KIND)).first()
    if held is not None:
        return
    at = datetime.now(UTC)
    conn.execute(rules.insert().values(**ROW, created_at=at, updated_at=at))


def downgrade() -> None:
    """The row goes; the check does not.

    Validate makes it of its own accord whenever no rule of the kind is
    attached, so taking the row out puts the build before this one back
    exactly where it was: the same records flagged, under the same name.
    Attachments go with it, as deleting any rule takes them.
    """
    conn = op.get_bind()
    conn.execute(sa.delete(rules).where(rules.c.kind == KIND, rules.c.name == ROW["name"]))
