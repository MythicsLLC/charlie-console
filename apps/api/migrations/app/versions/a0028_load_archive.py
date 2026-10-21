"""The load keeps its three files, and asks Oracle what went wrong

Two things happen at the end of a load now.

Oracle is asked for its own account of the data set - the messages it raised,
per line of the file - and they are written into a workbook: the error report.
It is a step of the push like any other (`upload_phase` gains 'report'), so a
pod that will not answer is a step that says so rather than a load that fails.

And the customer's records are taken out of the database. They have gone to
the pod; keeping a second copy of someone's personal data here afterwards is
nothing but risk (plan §6). Three files are kept instead, as `load_archives`:
the workbook that came in, the .dat that went out, and the error report. The
workbook and the .dat are held by key - both files are already on disk and
nothing deletes either - so this table stores a third file only, the report.

What the wipe does *not* touch is configuration: attribute overrides, the
workspace's flexfield columns and the staging tables themselves all stand, so
the next workbook lands into the shape this workspace already agreed on. That
is a property of `charlie.services.wipe`, not of this migration, which only
makes room for what the wipe records about itself.

Additive (plan §9): nothing existing is read differently. An upload from
before this has no archive row, and the console shows it the way it always
did.

Revision ID: a0028
Revises: a0027
Create Date: 2026-10-20 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0028"
down_revision: str | None = "a0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    # A step between the load and the end of the push. The labels of this
    # type are the enum's *values* (a0008 created it with values_callable),
    # so this is 'report'. ADD VALUE inside a transaction needs PostgreSQL 12
    # and that the value is not used in the same transaction; nothing here
    # writes it. SQLite, which the unit tests migrate, has no enum types.
    if bind.dialect.name == "postgresql":
        op.execute("ALTER TYPE upload_phase ADD VALUE IF NOT EXISTS 'report' BEFORE 'done'")

    op.create_table(
        "load_archives",
        sa.Column("upload_id", sa.Integer(), nullable=False),
        sa.Column("workspace_id", sa.Integer(), nullable=False),
        sa.Column("business_object_id", sa.Integer(), nullable=False),
        sa.Column("source_file_name", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("source_file_key", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("source_size", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("source_sha256", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("source_uploaded_by", sa.String(length=120), nullable=False, server_default=""),
        sa.Column("source_uploaded_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("dat_file_name", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("dat_file_key", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("dat_size", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("dat_sha256", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("dat_records", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("report_file_name", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("report_file_key", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("report_size", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("report_rows", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("report_errors", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("report_warnings", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("report_error", sa.Text(), nullable=False, server_default=""),
        sa.Column("report_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("wiped_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("wiped_rows", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_by", sa.String(length=120), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["upload_id"],
            ["uploads.id"],
            name=op.f("fk_load_archives_upload_id_uploads"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
            name=op.f("fk_load_archives_workspace_id_workspaces"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["business_object_id"],
            ["catalog_business_objects.id"],
            name=op.f("fk_load_archives_business_object_id_catalog_business_objects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("upload_id", name=op.f("pk_load_archives")),
    )
    op.create_index(op.f("ix_load_archives_workspace_id"), "load_archives", ["workspace_id"])
    op.create_index(
        op.f("ix_load_archives_business_object_id"), "load_archives", ["business_object_id"]
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_load_archives_business_object_id"), table_name="load_archives")
    op.drop_index(op.f("ix_load_archives_workspace_id"), table_name="load_archives")
    op.drop_table("load_archives")
    # The enum keeps its new label: PostgreSQL cannot drop one, and an upload
    # that reached the report step still names it.
