"""bind variables on a rule, and the end of a pod's miscellaneous setup

A rule that checks `"ActionCode" = 'HIRE'` has one customer's word for a hire
written into its logic. The console's answer to that was a pod's
**miscellaneous setup**: one dialog, per pod, holding the action codes for
four fixed events and a status mapping - and it only ever answered those four
events, for one instance, nowhere near the rule that needed them. A rule
about anything else was still copied and edited per customer.

So the question moves to where the rule is. A rule now declares its own bind
variables - a name, a description of what it is for, and the value it is
created with - and writes them in its SQL in braces, beside `{component}`:

    WHERE "ActionCode" NOT IN ({HireCodes})

Each is filled in as a SQL *literal* every time the query is checked or run
(`charlie.services.binds`), so a value is a parameter of the check and never
part of it. `workspace_rules.bind_values` is where one workspace says what
its own customer calls these things, by name, and the rule it belongs to
stays approved: what was approved is the logic, and the logic is untouched.

What this migration does:

    rules.binds                 added, `[]`
    workspace_rules.bind_values added, `{}`
    pods.misc_setup             dropped

**Not backwards-compatible** (plan §9 asks for one release of it, and
dropping a column cannot give it): the previous image reads
`pods.misc_setup`, and it is gone once this has run. It goes out with the
build that has no miscellaneous setup in it.

`downgrade` puts the column back, empty. There is nowhere for the setup's
contents to come from and nowhere sensible for them to go: it was per pod and
for four named events, and a bind variable is per rule and for whatever that
rule is about. The setup each pod held is logged here before it goes, so the
trail says what was there.
"""

import json
import logging
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0039"
down_revision: str | None = "a0038"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

log = logging.getLogger("alembic.runtime.migration")

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def _said(conn: sa.Connection) -> None:
    """What each pod's setup held, in the log, before the column goes.

    A count would say nothing worth keeping; the codes themselves are a
    customer's configuration, and somebody re-entering them as bind variables
    will want to read what was there.
    """
    rows = conn.execute(
        sa.text("SELECT id, name, misc_setup FROM pods WHERE misc_setup IS NOT NULL")
    ).all()
    for pod_id, name, setup in rows:
        held = setup if isinstance(setup, dict) else json.loads(setup or "{}")
        log.info("a0039 dropping the miscellaneous setup of pod %s (%s): %s", pod_id, name, held)
    if rows:
        log.info(
            "a0039 dropped %d pod setup(s). Those codes belong in the bind variables of the "
            "rules that compare against them (Rule Library).",
            len(rows),
        )


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("rules", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("binds", Json, nullable=False, server_default=sa.text("'[]'"))
        )
    with op.batch_alter_table("workspace_rules", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("bind_values", Json, nullable=False, server_default=sa.text("'{}'"))
        )
    _said(op.get_bind())
    with op.batch_alter_table("pods", schema=None) as batch_op:
        batch_op.drop_column("misc_setup")


def downgrade() -> None:
    """Downgrade schema. The setup's contents do not come back - see above."""
    with op.batch_alter_table("pods", schema=None) as batch_op:
        batch_op.add_column(sa.Column("misc_setup", Json, nullable=True))
    with op.batch_alter_table("workspace_rules", schema=None) as batch_op:
        batch_op.drop_column("bind_values")
    with op.batch_alter_table("rules", schema=None) as batch_op:
        batch_op.drop_column("binds")
