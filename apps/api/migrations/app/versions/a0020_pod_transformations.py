"""pod_transformations: what a legacy value becomes

`PodTransformationFile` has stored "the mapping file a pod loads
transformations from" since it shipped, and nothing has ever opened it. This
is that file's parsed form: one row per value a customer wrote and what it
should be loaded as.

Kept on the pod, which is what that file always claimed, so one sheet serves
every workspace on it. Every row carries its business object, component and
attribute, so an upload can replace the mappings of the components it names
and leave the rest standing.

The file itself stays on `pod_transformation_files`. These rows are its
meaning; the file is only the last thing somebody loaded.

Additive (plan §9): the table is new and the build one release back does not
read it, so it still runs on this schema.

Revision ID: a0020
Revises: a0019
Create Date: 2026-10-08 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0020"
down_revision: str | Sequence[str] | None = "a0019"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "pod_transformations",
        sa.Column("pod_id", sa.Integer(), nullable=False),
        # As the template's columns spell them, so a sheet is self-describing
        # about which components it covers.
        sa.Column("bo_name", sa.String(length=120), nullable=False),
        sa.Column("component_name", sa.String(length=120), nullable=False),
        sa.Column("attribute_name", sa.String(length=120), nullable=False),
        # The customer's own text, trimmed. In the key: it is what a value is
        # matched by.
        sa.Column("legacy_value", sa.String(length=240), nullable=False),
        # Never blank: a row with nothing to map to is skipped on upload
        # rather than stored, so an unmapped value loads unchanged.
        sa.Column("transformed_value", sa.String(length=240), nullable=False),
        sa.Column("uploaded_by", sa.String(length=120), nullable=False),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["pod_id"],
            ["pods.id"],
            name=op.f("fk_pod_transformations_pod_id_pods"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "pod_id",
            "bo_name",
            "component_name",
            "attribute_name",
            "legacy_value",
            name=op.f("pk_pod_transformations"),
        ),
    )
    # How a transform reads them.
    op.create_index(
        op.f("ix_pod_transformations_pod_id_component_name_attribute_name"),
        "pod_transformations",
        ["pod_id", "component_name", "attribute_name"],
    )
    # How an upload replaces them.
    op.create_index(
        op.f("ix_pod_transformations_pod_id_bo_name_component_name"),
        "pod_transformations",
        ["pod_id", "bo_name", "component_name"],
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(
        op.f("ix_pod_transformations_pod_id_bo_name_component_name"),
        table_name="pod_transformations",
    )
    op.drop_index(
        op.f("ix_pod_transformations_pod_id_component_name_attribute_name"),
        table_name="pod_transformations",
    )
    op.drop_table("pod_transformations")
