"""A push says whether it loads the file or only imports it

Every push so far asked Oracle for one thing: import this file and load it.
That is the right thing for a file somebody has already proved, and the wrong
thing for the first run of a new one - the errors arrive after the records
are in the application, and taking them back out again is a day's work.

HCM Data Loader has always taken both. `createFileDataSet` carries a
`fileAction` of IMPORT_AND_LOAD or IMPORT_ONLY, and a data set that was only
imported can be loaded afterwards without sending the file again
(`POST dataLoadDataSets/{RequestId}/action/submit` with "LOAD"). The console
offers both as two buttons, and offers the load afterwards.

`uploads` gains the answer:

    file_action   what Oracle was asked to do with this file, in Oracle's own
                  spelling: "IMPORT_AND_LOAD" or "IMPORT_ONLY"

It records what the submission asked for and is never rewritten, so an
import-only push that is loaded later still says how its data set was made -
which is what the pod says about it too. Whether the load was then asked for
is a `submit_load` stamp in `phase_times`, which needs no column.

Additive (plan §9): IMPORT_AND_LOAD is what every push before this did, and
is the default for a body that does not say, so a build without the new
button carries on working against this schema.

Revision ID: a0040
Revises: a0039
Create Date: 2026-11-11 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0040"
down_revision: str | None = "a0039"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

ACTIONS = ("IMPORT_AND_LOAD", "IMPORT_ONLY")


def upgrade() -> None:
    # a0016's shape: the type is created by hand first, because PostgreSQL
    # needs it to exist before a column can be of it, and the column is added
    # in a batch, because SQLite rebuilds the table to add a NOT NULL one.
    # The default fills the rows already there - every push so far loaded its
    # file, which is what IMPORT_AND_LOAD says.
    action = sa.Enum(*ACTIONS, name="upload_action")
    action.create(op.get_bind(), checkfirst=True)
    with op.batch_alter_table("uploads", schema=None) as batch_op:
        batch_op.add_column(
            sa.Column("file_action", action, nullable=False, server_default="IMPORT_AND_LOAD")
        )


def downgrade() -> None:
    with op.batch_alter_table("uploads", schema=None) as batch_op:
        batch_op.drop_column("file_action")
    bind = op.get_bind()
    if bind.dialect.name == "postgresql":
        sa.Enum(name="upload_action").drop(bind, checkfirst=True)
