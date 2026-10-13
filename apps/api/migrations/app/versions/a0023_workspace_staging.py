"""The table a workspace's rows are validated from is the workspace's own

A component's transformed rows were staged twice over: into the shared banks
of `customer_data_rows`, and - when a row count said that set looked short -
re-parsed from the transformed .xlsx, which is also what the .dat pushed to
the pod was built from. The console validated one representation and shipped
another, and the `stg_<component>` table rules are written against existed
only inside a rule run.

It is a real table now, one per component per workspace, in a schema of the
workspace's own. `workspace_attributes` records which column holds which
attribute: per workspace, because the golden template is only the default
shape and a pod's descriptive flexfields widen it for one customer and not
another, so the columns cannot be declared here. `workspace_components`
carries the table's name and what the last write put in it.

This migration creates the two, and gives every attribute a0017 had already
registered a column name. The tables themselves are created by
`charlie.services.staging` on first transform, and `charlie.migrate` fills
them from the banks for the components already staged, so nothing has to be
transformed again.

Additive (plan §9): nothing is dropped and no column changes type, so the
build one release back reads straight past all of it.

Revision ID: a0023
Revises: a0022
Create Date: 2026-10-13 10:00:00.000000

"""

import re
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0023"
down_revision: str | Sequence[str] | None = "a0022"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")

# Its own copy of the naming, the way a0014 and a0017 carry theirs, so this
# migration keeps doing what it did when `charlie.services.rule_schema` moves.
LIMIT = 63
BOOKKEEPING = ("line_number", "load_id", "unreadable")
RESERVED = frozenset(
    (
        "all and any array as asc authorization between both case cast check collate column "
        "constraint create cross current_date current_time current_timestamp current_user "
        "default deferrable desc distinct do else end except false for foreign from full grant "
        "group having in initially inner intersect into is join lateral leading left like limit "
        "localtime localtimestamp natural not null offset on only or order outer overlaps "
        "placing primary references returning right select session_user similar some symmetric "
        "table then to trailing true union unique user using variadic verbose when where window "
        "with"
    ).split()
)


def snake(label: str) -> str:
    text = re.sub(r"[^A-Za-z0-9]+", "_", label)
    text = re.sub(r"(.)([A-Z][a-z]+)", r"\1_\2", text)
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", text)
    return re.sub(r"_+", "_", text).strip("_").lower()


def column_for(name: str, taken: set[str]) -> str:
    base = snake(name) or "column"
    if base[0].isdigit():
        base = f"_{base}"
    if base in RESERVED:
        base = f"{base}_"
    for attempt in range(1, 1000):
        suffix = "" if attempt == 1 else f"_{attempt}"
        candidate = base[: LIMIT - len(suffix)] + suffix
        if candidate and candidate not in taken:
            return candidate
    raise RuntimeError(f"No free column for {name!r}")


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "workspace_attributes",
        sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
        sa.Column("workspace_id", sa.Integer(), nullable=False),
        sa.Column("component_id", sa.Integer(), nullable=False),
        # Null: a column this workspace's pod brings and the catalog has not.
        sa.Column("attribute_id", sa.Integer(), nullable=True),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("column_name", sa.String(length=63), nullable=False),
        sa.Column("data_type", sa.String(length=20), nullable=False),
        sa.Column("source", sa.String(length=10), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("retired_at", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["attribute_id"],
            ["component_attributes.id"],
            name=op.f("fk_workspace_attributes_attribute_id_component_attributes"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["component_id"],
            ["catalog_components.id"],
            name=op.f("fk_workspace_attributes_component_id_catalog_components"),
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["workspace_id"],
            ["workspaces.id"],
            name=op.f("fk_workspace_attributes_workspace_id_workspaces"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_workspace_attributes")),
        # Two attributes that snake to the same name take two columns. The
        # schema builder used to keep the first and drop the second.
        sa.UniqueConstraint(
            "workspace_id",
            "component_id",
            "column_name",
            name=op.f("uq_workspace_attributes_workspace_id"),
        ),
    )
    # One live row per attribute. A retired row - one whose type changed, whose
    # column still holds values of the old type - keeps the attribute's name,
    # so the uniqueness is over the live rows alone. The column name stays
    # unique over every row, because the column itself stays in the table.
    op.create_index(
        "uq_workspace_attributes_live_name",
        "workspace_attributes",
        ["workspace_id", "component_id", "name"],
        unique=True,
        sqlite_where=sa.text("retired_at IS NULL"),
        postgresql_where=sa.text("retired_at IS NULL"),
    )
    op.create_index(
        op.f("ix_workspace_attributes_attribute_id"),
        "workspace_attributes",
        ["attribute_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_workspace_attributes_component_id"),
        "workspace_attributes",
        ["component_id"],
        unique=False,
    )
    op.create_index(
        op.f("ix_workspace_attributes_workspace_id"),
        "workspace_attributes",
        ["workspace_id"],
        unique=False,
    )
    op.create_index(
        "ix_workspace_attributes_slice",
        "workspace_attributes",
        ["workspace_id", "component_id"],
        unique=False,
    )

    with op.batch_alter_table("workspace_components", schema=None) as batch_op:
        # "" until the component has been transformed once, which is when the
        # table is created. Sticky from then on.
        batch_op.add_column(
            sa.Column("table_name", sa.String(length=63), nullable=False, server_default="")
        )
        batch_op.add_column(
            sa.Column("staged_rows", sa.Integer(), nullable=False, server_default="0")
        )
        batch_op.add_column(sa.Column("staged_at", sa.DateTime(timezone=True), nullable=True))
        batch_op.add_column(
            sa.Column("staged_load_id", sa.String(length=40), nullable=False, server_default="")
        )
        batch_op.add_column(
            sa.Column("staged_columns", Json, nullable=False, server_default=sa.text("'[]'"))
        )
        batch_op.add_column(
            sa.Column("staged_unreadable", sa.Integer(), nullable=False, server_default="0")
        )
        batch_op.add_column(
            sa.Column(
                "staged_unreadable_sample", Json, nullable=False, server_default=sa.text("'[]'")
            )
        )

    _register_catalog_attributes()


def _register_catalog_attributes() -> None:
    """Give every attribute of every workspace's components a column name.

    The catalog's attributes are the default shape, so a workspace that has
    never seen its pod's reports still has a complete registry. A pod's extra
    segments are added by `services/registry.pod_additions` on the next
    transform, and take the columns after these.
    """
    conn = op.get_bind()
    slices = conn.execute(
        sa.text(
            "SELECT workspace_id, component_id FROM workspace_components "
            "ORDER BY workspace_id, component_id"
        )
    ).all()
    for workspace_id, component_id in slices:
        attributes = conn.execute(
            sa.text(
                "SELECT id, name, data_type FROM component_attributes "
                "WHERE component_id = :component ORDER BY position, id"
            ),
            {"component": component_id},
        ).all()
        taken = set(BOOKKEEPING)
        for position, (attribute_id, name, data_type) in enumerate(attributes):
            column = column_for(name, taken)
            taken.add(column)
            conn.execute(
                sa.text(
                    "INSERT INTO workspace_attributes "
                    "(workspace_id, component_id, attribute_id, name, column_name, "
                    " data_type, source, position) "
                    "VALUES (:workspace, :component, :attribute, :name, :column, "
                    " :data_type, 'catalog', :position)"
                ),
                {
                    "workspace": workspace_id,
                    "component": component_id,
                    "attribute": attribute_id,
                    "name": name,
                    "column": column,
                    "data_type": (data_type or "VARCHAR"),
                    "position": position,
                },
            )


def downgrade() -> None:
    """Downgrade schema."""
    with op.batch_alter_table("workspace_components", schema=None) as batch_op:
        batch_op.drop_column("staged_unreadable_sample")
        batch_op.drop_column("staged_unreadable")
        batch_op.drop_column("staged_columns")
        batch_op.drop_column("staged_load_id")
        batch_op.drop_column("staged_at")
        batch_op.drop_column("staged_rows")
        batch_op.drop_column("table_name")
    op.drop_index("uq_workspace_attributes_live_name", table_name="workspace_attributes")
    op.drop_index("ix_workspace_attributes_slice", table_name="workspace_attributes")
    op.drop_index(
        op.f("ix_workspace_attributes_workspace_id"), table_name="workspace_attributes"
    )
    op.drop_index(
        op.f("ix_workspace_attributes_component_id"), table_name="workspace_attributes"
    )
    op.drop_index(
        op.f("ix_workspace_attributes_attribute_id"), table_name="workspace_attributes"
    )
    op.drop_table("workspace_attributes")
    # The per-workspace schemas themselves are not dropped: they hold customer
    # rows, and a downgrade is a step back in the application, not a decision
    # to delete data. `charlie.services.staging.drop_orphan_schemas` sweeps any
    # whose workspace is gone.
