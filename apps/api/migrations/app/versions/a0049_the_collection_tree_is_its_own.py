"""the data collection tree is its own, not a reading of the catalog

a0048 hung the collection template off `catalog_business_objects`, so the
Data collection templates page was the HDL catalog seen from another angle.
That made the page the catalog's tenant: an object renamed for HDL reasons
renamed the workbook being sent to a customer, an object deleted took its
template with it, and an object the customer must fill in that HDL has no
component for could not be listed at all.

So the page gets its own tree, a clone of the catalog's shape as far as the
business object:

    collection_modules            name, position
    collection_business_objects   module_id, name, position
    collection_templates          business_object_id (the primary key: one
                                  workbook per object), file_name, file_key,
                                  size, uploaded_by, uploaded_at

and this migration fills it from the catalog, so an existing console opens
the page on the tree it had rather than on an empty page somebody has to
retype. From here the two drift apart on purpose, each maintained by the
people who have a reason to.

The templates already uploaded move across to the objects they were copied
from, matched by catalog id, and `business_object_templates` goes. Nothing
is lost: `file_key` travels with the row, so the bytes in the file store are
still the ones that come back from a download.

`downgrade` puts the old table back and carries the templates home, as far
as it can honestly go: an object added here since has no catalog object to
return to, so its template cannot be, and the new tables are dropped as the
record of what the tree had become. The uploaded files stay in the file
store either way - a downgrade is a step back, and somebody's workbooks are
not schema.

Revision ID: a0049
Revises: a0048
Create Date: 2026-12-10 20:50:00.000000

"""

from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0049"
down_revision: str | None = "a0048"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


# What a template row is, on either side of the move. A fresh list each
# call: a Column belongs to the one table it is given to.
TEMPLATE_COLUMNS: tuple[tuple[str, sa.types.TypeEngine[object]], ...] = (
    ("business_object_id", sa.Integer()),
    ("file_name", sa.String(length=255)),
    ("file_key", sa.String(length=255)),
    ("size", sa.Integer()),
    ("uploaded_by", sa.String(length=120)),
    ("uploaded_at", sa.DateTime(timezone=True)),
)


def _columns() -> list[sa.Column[object]]:
    return [sa.Column(name, kind, nullable=False) for name, kind in TEMPLATE_COLUMNS]


def _templates(table: str) -> sa.TableClause:
    """The template table, old or new, for reading rows across the move."""
    return sa.table(table, *(sa.column(name, kind) for name, kind in TEMPLATE_COLUMNS))


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "collection_modules",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_collection_modules")),
        sa.UniqueConstraint("name", name=op.f("uq_collection_modules_name")),
    )
    op.create_table(
        "collection_business_objects",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("module_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=120), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["module_id"],
            ["collection_modules.id"],
            name=op.f("fk_collection_business_objects_module_id_collection_modules"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_collection_business_objects")),
        sa.UniqueConstraint(
            "module_id", "name", name=op.f("uq_collection_business_objects_module_id")
        ),
    )
    op.create_index(
        op.f("ix_collection_business_objects_module_id"),
        "collection_business_objects",
        ["module_id"],
    )
    op.create_table(
        "collection_templates",
        *_columns(),
        sa.ForeignKeyConstraint(
            ["business_object_id"],
            ["collection_business_objects.id"],
            name=op.f("fk_collection_templates_business_object_id_collection_business_objects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("business_object_id", name=op.f("pk_collection_templates")),
    )

    conn = op.get_bind()
    at = datetime.now(UTC)
    # The clone. Catalog id -> the id of its copy, so the templates that
    # follow land on the object they were uploaded for.
    copied: dict[int, int] = {}
    modules = conn.execute(
        sa.text("SELECT id, name, position FROM catalog_modules ORDER BY position, id")
    ).all()
    for module in modules:
        conn.execute(
            sa.text(
                "INSERT INTO collection_modules (name, position, created_at)"
                " VALUES (:name, :position, :at)"
            ).bindparams(name=module.name, position=module.position, at=at)
        )
        module_id = _last_id(conn, "collection_modules")
        objects = conn.execute(
            sa.text(
                "SELECT id, name, position FROM catalog_business_objects"
                " WHERE module_id = :module ORDER BY position, id"
            ).bindparams(module=module.id)
        ).all()
        for obj in objects:
            conn.execute(
                sa.text(
                    "INSERT INTO collection_business_objects"
                    " (module_id, name, position, created_at)"
                    " VALUES (:module, :name, :position, :at)"
                ).bindparams(module=module_id, name=obj.name, position=obj.position, at=at)
            )
            copied[obj.id] = _last_id(conn, "collection_business_objects")

    held = conn.execute(sa.select(_templates("business_object_templates"))).mappings().all()
    moved = [
        {**row, "business_object_id": copied[row["business_object_id"]]}
        for row in held
        if row["business_object_id"] in copied
    ]
    if moved:
        conn.execute(_templates("collection_templates").insert(), moved)
    op.drop_table("business_object_templates")


def _last_id(conn: sa.Connection, table: str) -> int:
    """The id of the row just inserted into `table`.

    Read back rather than taken from `inserted_primary_key`, which a plain
    textual INSERT does not carry - it raises rather than answering. Both
    databases this runs on hand out ascending ids, and this migration is the
    only writer while it runs.
    """
    rows = sa.table(table, sa.column("id", sa.Integer))
    return int(conn.execute(sa.select(sa.func.max(rows.c.id))).scalar_one())


def downgrade() -> None:
    """Downgrade schema."""
    op.create_table(
        "business_object_templates",
        *_columns(),
        sa.ForeignKeyConstraint(
            ["business_object_id"],
            ["catalog_business_objects.id"],
            name=op.f("fk_business_object_templates_business_object_id_catalog_business_objects"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("business_object_id", name=op.f("pk_business_object_templates")),
    )

    conn = op.get_bind()
    # Home by name, which is how the clone was made. An object added to the
    # collection tree since has no catalog object to go back to.
    home = {
        (row.module, row.name): row.id
        for row in conn.execute(
            sa.text(
                "SELECT b.id AS id, m.name AS module, b.name AS name"
                " FROM catalog_business_objects b"
                " JOIN catalog_modules m ON m.id = b.module_id"
            )
        ).all()
    }
    here = {
        row.id: (row.module, row.name)
        for row in conn.execute(
            sa.text(
                "SELECT b.id AS id, m.name AS module, b.name AS name"
                " FROM collection_business_objects b"
                " JOIN collection_modules m ON m.id = b.module_id"
            )
        ).all()
    }
    held = conn.execute(sa.select(_templates("collection_templates"))).mappings().all()
    going = [
        {**row, "business_object_id": home[here[row["business_object_id"]]]}
        for row in held
        if here.get(row["business_object_id"]) in home
    ]
    if going:
        conn.execute(_templates("business_object_templates").insert(), going)

    op.drop_table("collection_templates")
    op.drop_index(
        op.f("ix_collection_business_objects_module_id"), table_name="collection_business_objects"
    )
    op.drop_table("collection_business_objects")
    op.drop_table("collection_modules")
