"""one business object table, with the collection workbook as a column on it

a0048 hung the data collection workbook off `catalog_business_objects`.
a0049 moved it out to a tree of the page's own - `collection_modules`,
`collection_business_objects`, `collection_templates` - so that an object
renamed for HDL reasons could not rename the workbook being sent to a
customer. Two trees, maintained apart on purpose.

This is the move back, asked for directly: one list of business objects for
the whole console, and the workbook a column on it.

    catalog_business_objects
      + collection_file_name
      + collection_file_key     NULL here means no workbook yet
      + collection_size
      + collection_uploaded_by
      + collection_uploaded_at

The two pages stay standalone - the HDL Library draws components and golden
templates, the Data collection templates page draws the workbooks, and
neither shows the other's. What they share is the row.

Nothing is lost on the way in. Every object on the collection tree is
matched to the catalog's by (module name, object name); one the catalog does
not have - an object somebody added for collection since a0049 - is created
in the catalog, with no components, so the page opens on the tree it had
rather than quietly shorter. Then the workbooks move onto the columns,
`file_key` travelling with the row so the bytes in the file store are still
the ones a download returns, and the three tables go.

`downgrade` rebuilds a0049's three tables, clones the catalog into them the
way a0049 did, carries the workbooks home by the same name match, and drops
the columns. The uploaded files stay in the file store either way - a
downgrade is a step back, and somebody's workbooks are not schema.

Revision ID: a0050
Revises: a0049
Create Date: 2026-12-11 16:10:00.000000

"""

from collections.abc import Sequence
from datetime import UTC, datetime

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0050"
down_revision: str | None = "a0049"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


# The workbook, as columns on the business object. Nullable every one of
# them: a business object without a workbook is the ordinary case, and
# `collection_file_key` being NULL is what says so.
MOVED: tuple[tuple[str, sa.types.TypeEngine[object]], ...] = (
    ("collection_file_name", sa.String(length=255)),
    ("collection_file_key", sa.String(length=255)),
    ("collection_size", sa.Integer()),
    ("collection_uploaded_by", sa.String(length=120)),
    ("collection_uploaded_at", sa.DateTime(timezone=True)),
)

# `collection_templates` as it stands, for reading and rebuilding. A fresh
# list each call: a Column belongs to the one table it is given to.
TEMPLATE_COLUMNS: tuple[tuple[str, sa.types.TypeEngine[object]], ...] = (
    ("business_object_id", sa.Integer()),
    ("file_name", sa.String(length=255)),
    ("file_key", sa.String(length=255)),
    ("size", sa.Integer()),
    ("uploaded_by", sa.String(length=120)),
    ("uploaded_at", sa.DateTime(timezone=True)),
)

# Column name there -> column name here, for the workbook itself.
ONTO = {
    "file_name": "collection_file_name",
    "file_key": "collection_file_key",
    "size": "collection_size",
    "uploaded_by": "collection_uploaded_by",
    "uploaded_at": "collection_uploaded_at",
}


def _template_columns() -> list[sa.Column[object]]:
    return [sa.Column(name, kind, nullable=False) for name, kind in TEMPLATE_COLUMNS]


def _templates(table: str) -> sa.TableClause:
    return sa.table(table, *(sa.column(name, kind) for name, kind in TEMPLATE_COLUMNS))


def _objects() -> sa.TableClause:
    """`catalog_business_objects`, as far as the workbook on it.

    A typed clause rather than textual SQL on either side of the move: it is
    `uploaded_at` that needs it. SQLite stores a timestamp as text and tells
    a `text()` query nothing about it, so a datetime read that way comes
    back as a string and is refused by the next typed insert.
    """
    return sa.table(
        "catalog_business_objects",
        sa.column("id", sa.Integer()),
        *(sa.column(name, kind) for name, kind in MOVED),
    )


def _last_id(conn: sa.Connection, table: str) -> int:
    """The id of the row just inserted into `table`.

    Read back rather than taken from `inserted_primary_key`, which a plain
    textual INSERT does not carry. Both databases this runs on hand out
    ascending ids, and this migration is the only writer while it runs.
    """
    rows = sa.table(table, sa.column("id", sa.Integer))
    return int(conn.execute(sa.select(sa.func.max(rows.c.id))).scalar_one())


def _named(conn: sa.Connection, modules: str, objects: str) -> dict[tuple[str, str], int]:
    """Every business object on one tree, by (module name, object name).

    The name pair is the only thing the two trees ever had in common: a0049
    cloned the catalog by name and kept no id of where a row came from.
    """
    return {
        (row.module, row.name): row.id
        for row in conn.execute(
            sa.text(
                f"SELECT b.id AS id, m.name AS module, b.name AS name"  # noqa: S608
                f" FROM {objects} b JOIN {modules} m ON m.id = b.module_id"
            )
        ).all()
    }


def upgrade() -> None:
    """Upgrade schema."""
    for column, kind in MOVED:
        op.add_column("catalog_business_objects", sa.Column(column, kind, nullable=True))

    conn = op.get_bind()
    at = datetime.now(UTC)
    catalog = _named(conn, "catalog_modules", "catalog_business_objects")
    catalog_modules = {
        row.name: row.id
        for row in conn.execute(sa.text("SELECT id, name FROM catalog_modules")).all()
    }

    # Every object on the collection tree, in the order the page drew it.
    collected = conn.execute(
        sa.text(
            "SELECT b.id AS id, m.name AS module, b.name AS name"
            " FROM collection_business_objects b"
            " JOIN collection_modules m ON m.id = b.module_id"
            " ORDER BY m.position, m.id, b.position, b.id"
        )
    ).all()

    # Anything the catalog has not got, created there: a module first if the
    # module itself is new, then the object, with no components. Appended at
    # the end of whatever is already there, which is where a new one goes.
    for row in collected:
        if (row.module, row.name) in catalog:
            continue
        module_id = catalog_modules.get(row.module)
        if module_id is None:
            conn.execute(
                sa.text(
                    "INSERT INTO catalog_modules (name, position, created_at)"
                    " VALUES (:name, :position, :at)"
                ).bindparams(name=row.module, position=_next(conn, "catalog_modules"), at=at)
            )
            module_id = _last_id(conn, "catalog_modules")
            catalog_modules[row.module] = module_id
        conn.execute(
            sa.text(
                "INSERT INTO catalog_business_objects (module_id, name, position, created_at)"
                " VALUES (:module, :name, :position, :at)"
            ).bindparams(
                module=module_id,
                name=row.name,
                position=_next(conn, "catalog_business_objects", module_id),
                at=at,
            )
        )
        catalog[(row.module, row.name)] = _last_id(conn, "catalog_business_objects")

    # The workbooks, onto the object each belongs to.
    here = {row.id: (row.module, row.name) for row in collected}
    objects = _objects()
    held = conn.execute(sa.select(_templates("collection_templates"))).mappings().all()
    for row in held:
        home = catalog.get(here.get(row["business_object_id"], ("", "")))
        if home is None:
            continue
        conn.execute(
            sa.update(objects)
            .where(objects.c.id == home)
            .values(**{column: row[there] for there, column in ONTO.items()})
        )

    op.drop_table("collection_templates")
    op.drop_index(
        op.f("ix_collection_business_objects_module_id"), table_name="collection_business_objects"
    )
    op.drop_table("collection_business_objects")
    op.drop_table("collection_modules")


def _next(conn: sa.Connection, table: str, module_id: int | None = None) -> int:
    """The position a row appended to `table` takes."""
    where = "" if module_id is None else " WHERE module_id = :module"
    sql = sa.text(
        f"SELECT coalesce(max(position), -1) + 1 FROM {table}{where}"  # noqa: S608
    )
    if module_id is not None:
        sql = sql.bindparams(module=module_id)
    return int(conn.execute(sql).scalar_one())


def downgrade() -> None:
    """Downgrade schema."""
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
        *_template_columns(),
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
    # The clone a0049 made, made again: catalog id -> the id of its copy.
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

    # The workbooks home, off the columns and back into rows.
    objects = _objects()
    held = conn.execute(
        sa.select(objects).where(objects.c.collection_file_key.is_not(None))
    ).mappings()
    going = [
        {
            "business_object_id": copied[row["id"]],
            **{there: row[column] for there, column in ONTO.items()},
        }
        for row in held
        if row["id"] in copied
    ]
    if going:
        conn.execute(_templates("collection_templates").insert(), going)

    for column, _kind in MOVED:
        op.drop_column("catalog_business_objects", column)
