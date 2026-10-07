"""pod_attribute_lookups and pod_attribute_metadata: what the pod says about
an attribute

Two reports a customer already runs carry the lookup an attribute uses, the
values behind it, and the attribute's data type. Their rows land in
`pod_reference_data` like any report's, but that is one JSON value per
report: together these two are around 122 000 rows per pod, and a single
lookup (`TownOrCity`) can hold 40 000 values. A searchable popup cannot
deserialize that per request, so the same load is projected into these two
tables as well.

`pod_reference_data` keeps its rows untouched: it is what
`reports.references_for` stages into the rule sandbox, so rules go on reading
these reports exactly as before. These tables are a second, queryable view of
the same load, written in the same transaction.

The lookup report holds two populations. `Manage Common Lookup` and
`Manage Independent ValueSets` name a business object and component; the
other fifteen `LOV_Type`s leave both blank and attach to an attribute by name
alone, pod-wide. Both scopes live here and are told apart by `bo_name` being
blank.

Additive (plan §9): both tables are new and the build one release back does
not read them, so it still runs on this schema.

Revision ID: a0019
Revises: a0018
Create Date: 2026-10-07 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0019"
down_revision: str | Sequence[str] | None = "a0018"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "pod_attribute_lookups",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("pod_id", sa.Integer(), nullable=False),
        # The report's table, as `pod_reference_data` is keyed: loading a
        # report again replaces its own rows and leaves another report's
        # alone, and a report deleted afterwards takes its rows with it.
        sa.Column("table_name", sa.String(length=60), nullable=False),
        sa.Column("lov_type", sa.String(length=60), nullable=False),
        # Blank for the fifteen pod-wide setup types, which name no component.
        sa.Column("bo_name", sa.String(length=120), nullable=False),
        sa.Column("component_name", sa.String(length=120), nullable=False),
        sa.Column("attribute_name", sa.String(length=120), nullable=False),
        sa.Column("code_name", sa.String(length=120), nullable=False),
        sa.Column("value", sa.String(length=240), nullable=False),
        sa.Column("meaning", sa.String(length=240), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        # Y/N/A and blank; varchar rather than boolean, as a0017 recorded for
        # Fusion flags, and blank on most rows.
        sa.Column("enabled_flag", sa.String(length=1), nullable=False),
        # Kept as the report returned it: it emits 0001/01/01, which is not a
        # date PostgreSQL will take.
        sa.Column("effective_date", sa.String(length=20), nullable=False),
        # Multi-valued in the data ("+AE,+KW"), so not a code column.
        sa.Column("country", sa.String(length=120), nullable=False),
        sa.Column("dff_name", sa.String(length=60), nullable=False),
        sa.Column("batch_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["pod_id"],
            ["pods.id"],
            name=op.f("fk_pod_attribute_lookups_pod_id_pods"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_pod_attribute_lookups")),
    )
    # The popup reads by lookup; resolving a cell reads by attribute name.
    op.create_index(
        op.f("ix_pod_attribute_lookups_pod_id_code_name"),
        "pod_attribute_lookups",
        ["pod_id", "code_name"],
    )
    op.create_index(
        op.f("ix_pod_attribute_lookups_pod_id_attribute_name"),
        "pod_attribute_lookups",
        ["pod_id", "attribute_name"],
    )
    # Replacing one report's rows on a reload.
    op.create_index(
        op.f("ix_pod_attribute_lookups_pod_id_table_name"),
        "pod_attribute_lookups",
        ["pod_id", "table_name"],
    )

    op.create_table(
        "pod_attribute_metadata",
        sa.Column("pod_id", sa.Integer(), nullable=False),
        # In the key: two reports of this shape may both be loaded, and one
        # must not silently overwrite the other's view of an attribute.
        # Resolution takes the newest `batch_at`.
        sa.Column("table_name", sa.String(length=60), nullable=False),
        sa.Column("bo_name", sa.String(length=120), nullable=False),
        sa.Column("component_name", sa.String(length=120), nullable=False),
        sa.Column("attribute_name", sa.String(length=120), nullable=False),
        # The report's grain is one row per attribute per user key, up to 25
        # for one attribute; these are the collapsed facts for the triple.
        sa.Column("required", sa.Boolean(), nullable=False),
        sa.Column("data_type", sa.String(length=20), nullable=False),
        # Every distinct type the triple's rows gave, so a disagreement can be
        # shown and not only flagged. One entry where the rows agree.
        sa.Column("data_types", Json, nullable=False, server_default=sa.text("'[]'")),
        sa.Column("data_type_ambiguous", sa.Boolean(), nullable=False),
        sa.Column("user_key_names", Json, nullable=False, server_default=sa.text("'[]'")),
        sa.Column("helper_text", sa.String(length=240), nullable=False),
        sa.Column("batch_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["pod_id"],
            ["pods.id"],
            name=op.f("fk_pod_attribute_metadata_pod_id_pods"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint(
            "pod_id",
            "table_name",
            "bo_name",
            "component_name",
            "attribute_name",
            name=op.f("pk_pod_attribute_metadata"),
        ),
    )
    op.create_index(
        op.f("ix_pod_attribute_metadata_pod_id_attribute_name"),
        "pod_attribute_metadata",
        ["pod_id", "attribute_name"],
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index(
        op.f("ix_pod_attribute_metadata_pod_id_attribute_name"),
        table_name="pod_attribute_metadata",
    )
    op.drop_table("pod_attribute_metadata")
    op.drop_index(
        op.f("ix_pod_attribute_lookups_pod_id_table_name"), table_name="pod_attribute_lookups"
    )
    op.drop_index(
        op.f("ix_pod_attribute_lookups_pod_id_attribute_name"), table_name="pod_attribute_lookups"
    )
    op.drop_index(
        op.f("ix_pod_attribute_lookups_pod_id_code_name"), table_name="pod_attribute_lookups"
    )
    op.drop_table("pod_attribute_lookups")
