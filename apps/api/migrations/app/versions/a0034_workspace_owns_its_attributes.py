"""A workspace holds its own copy of a component's attributes

A component's attributes lived in one place, `component_attributes`, and every
workspace loading that component read them. Replacing a golden template in the
HDL Library therefore rewrote the shape of every workspace at once - including
ones already transformed, validated and reviewed against the old one, whose
analysts were told nothing. An attribute the new template dropped was deleted
outright, taking the workspace's override with it and, through a cascade, the
registry row naming the column its staged values are still sitting in.

So the workspace takes a copy when the component joins it, and the library
stops moving it afterwards. `workspace_attributes` already held one row per
attribute per workspace; it now holds how that workspace loads it as well, so
there is one answer to "what does this workspace do with LastName" instead of
a catalog row, an override row and a registry row that a template upload could
leave disagreeing.

What this migration does:

    required / key / included   added, filled from the catalog's row and then
                                from the workspace's override, which is what
                                the two of them already meant together
    removed_at                  added; set by a sync when the library's
                                template no longer lists the attribute
    attribute_id                CASCADE -> SET NULL, so dropping a catalog
                                attribute no longer deletes the row that says
                                where this workspace's values are

`attribute_overrides` is left exactly as it is. Nothing reads it from here on,
and it is the only copy of those decisions until this has run everywhere.

A workspace whose components have never been transformed has no rows here yet.
Those are written the first time anything asks what the workspace loads
(`charlie.services.registry.adopt`), from the catalog as it stands then.

Additive (plan §9): nothing is dropped, and a build one release back reads the
catalog and the overrides, which still say what they said.

Revision ID: a0034
Revises: a0033
Create Date: 2026-10-29 17:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0034"
down_revision: str | None = "a0033"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    op.add_column(
        "workspace_attributes",
        sa.Column("required", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "workspace_attributes",
        sa.Column("key", sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        "workspace_attributes",
        sa.Column("included", sa.Boolean(), nullable=False, server_default=sa.true()),
    )
    op.add_column(
        "workspace_attributes", sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True)
    )
    # The catalog's answer first: a row with no override follows it.
    op.execute(
        """
        UPDATE workspace_attributes AS wa
        SET required = ca.required, key = ca.key, included = ca.included
        FROM component_attributes AS ca
        WHERE wa.attribute_id = ca.id
        """
        if bind.dialect.name == "postgresql"
        else """
        UPDATE workspace_attributes
        SET required = COALESCE((SELECT ca.required FROM component_attributes ca
                                 WHERE ca.id = workspace_attributes.attribute_id), required),
            key = COALESCE((SELECT ca.key FROM component_attributes ca
                            WHERE ca.id = workspace_attributes.attribute_id), key),
            included = COALESCE((SELECT ca.included FROM component_attributes ca
                                 WHERE ca.id = workspace_attributes.attribute_id), included)
        WHERE attribute_id IS NOT NULL
        """
    )
    # Then the workspace's own, where it made one. A null column of an
    # override means "as the catalog has it", so it leaves that one alone.
    op.execute(
        """
        UPDATE workspace_attributes AS wa
        SET required = COALESCE(ao.required, wa.required),
            key = COALESCE(ao.key, wa.key),
            included = COALESCE(ao.included, wa.included)
        FROM attribute_overrides AS ao
        WHERE ao.attribute_id = wa.attribute_id AND ao.workspace_id = wa.workspace_id
        """
        if bind.dialect.name == "postgresql"
        else """
        UPDATE workspace_attributes
        SET required = COALESCE((SELECT ao.required FROM attribute_overrides ao
                                 WHERE ao.attribute_id = workspace_attributes.attribute_id
                                   AND ao.workspace_id = workspace_attributes.workspace_id),
                                required),
            key = COALESCE((SELECT ao.key FROM attribute_overrides ao
                            WHERE ao.attribute_id = workspace_attributes.attribute_id
                              AND ao.workspace_id = workspace_attributes.workspace_id), key),
            included = COALESCE((SELECT ao.included FROM attribute_overrides ao
                                 WHERE ao.attribute_id = workspace_attributes.attribute_id
                                   AND ao.workspace_id = workspace_attributes.workspace_id),
                                included)
        WHERE attribute_id IS NOT NULL
        """
    )
    # A dropped catalog attribute must no longer take the workspace's row with
    # it. SQLite cannot alter a constraint and the unit tests migrate SQLite;
    # the server is the only place this has to hold.
    if bind.dialect.name == "postgresql":
        op.drop_constraint(
            op.f("fk_workspace_attributes_attribute_id_component_attributes"),
            "workspace_attributes",
            type_="foreignkey",
        )
        op.create_foreign_key(
            op.f("fk_workspace_attributes_attribute_id_component_attributes"),
            "workspace_attributes",
            "component_attributes",
            ["attribute_id"],
            ["id"],
            ondelete="SET NULL",
        )


def downgrade() -> None:
    if op.get_bind().dialect.name == "postgresql":
        op.drop_constraint(
            op.f("fk_workspace_attributes_attribute_id_component_attributes"),
            "workspace_attributes",
            type_="foreignkey",
        )
        op.create_foreign_key(
            op.f("fk_workspace_attributes_attribute_id_component_attributes"),
            "workspace_attributes",
            "component_attributes",
            ["attribute_id"],
            ["id"],
            ondelete="CASCADE",
        )
    op.drop_column("workspace_attributes", "removed_at")
    op.drop_column("workspace_attributes", "included")
    op.drop_column("workspace_attributes", "key")
    op.drop_column("workspace_attributes", "required")
