"""An error rule rejects the records it flags

Severity said what a finding meant and `include_in_dat` said what became of
the record, and the two were set apart: the default pair was "error" and
"the record loads anyway", so a rule written to catch bad data flagged it,
failed the run, and - because a failed run clears `validated_at` - took the
whole component out of the .dat. Either everything loaded or nothing did,
and the only way to load the good rows was to mark the rule a warning, which
said the opposite of what the author meant.

Severity now decides both. An error rejects the records it flags: they are
kept out of the file and the rest of the component loads without them. The
flag stays as the override - set on an error it means "flag these and load
them anyway", and such a rule fails its run, because the file would carry
records the rule rejected.

So every rule already written as an error is brought to the new meaning.
Warnings are left exactly as they are, including the ones that keep their
records out: that pairing was the only way to do this before, and it still
says what it says.

Runs already recorded are not touched. A run that passed had nothing
flagged; one that failed left its component unvalidated and out of every
.dat, which is where it stays until it is run again.

Revision ID: a0029
Revises: a0028
Create Date: 2026-10-26 12:00:00.000000

"""

from collections.abc import Sequence

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0029"
down_revision: str | None = "a0028"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("UPDATE rules SET include_in_dat = false WHERE severity = 'error'")


def downgrade() -> None:
    # Back to the old default pair. A warning that keeps its records out is
    # left alone on the way down for the same reason it was on the way up.
    op.execute("UPDATE rules SET include_in_dat = true WHERE severity = 'error'")
