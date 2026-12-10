"""a data collection template per business object

A consultant starting an implementation sends the customer a workbook to
collect each business object's data in - one for Worker, one for Department -
and those workbooks were passed around in email. So the console keeps them,
beside the catalog they are about: the Data collection templates page is the
HDL Library's tree as far as the business object, and each object holds one
file.

    business_object_templates
      business_object_id  the object it collects, and the primary key: an
                          object is collected in one workbook
      file_name           as uploaded, for the download
      file_key            where the bytes are (`charlie.services.files`)
      size                for the line that says what is being downloaded
      uploaded_by, uploaded_at

Not the golden template next to it (`component_templates`): that is a
component's .dat, read for its attributes. This file is never parsed - it is
handed back as it arrived, whatever it is - so the table holds no counts of
anything in it.

Additive: a new table nothing before this release reads, so the build one
back runs on this schema untouched (plan §9). `downgrade` drops it; the
uploaded files stay in the file store, unreferenced, rather than being
deleted by a schema change - a downgrade is a step back, and somebody's
workbooks are not schema.

Revision ID: a0048
Revises: a0047
Create Date: 2026-12-10 15:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0048"
down_revision: str | None = "a0047"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "business_object_templates",
        sa.Column("business_object_id", sa.Integer(), nullable=False),
        sa.Column("file_name", sa.String(length=255), nullable=False),
        sa.Column("file_key", sa.String(length=255), nullable=False),
        sa.Column("size", sa.Integer(), nullable=False),
        sa.Column("uploaded_by", sa.String(length=120), nullable=False),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["business_object_id"],
            ["catalog_business_objects.id"],
            name=op.f("fk_business_object_templates_business_object_id_catalog_business_objects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("business_object_id", name=op.f("pk_business_object_templates")),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table("business_object_templates")
