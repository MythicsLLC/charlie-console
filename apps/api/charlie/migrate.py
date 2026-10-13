"""Schema migrations for both databases.

    python -m charlie.migrate            # upgrade both to head (deploys run this)
    python -m charlie.migrate down       # downgrade both to base (CI only)

Identity (Neon) is migrated first: the app database refers to its user ids.
After the app tree, the rule sandbox's database role is created or brought in
line with SANDBOX_PASSWORD (PostgreSQL only; see charlie.services.sandbox), and
any component whose rows a build before a0023 staged in the shared banks is
written into its workspace's own table (charlie.services.staging.backfill).
Each tree's env.py calls run_environment(); a caller may pin the URL with
`-x url=...` or config.set_main_option("sqlalchemy.url", ...), which the tests do.
"""

import sys
from pathlib import Path
from typing import Literal

from alembic import command, context
from alembic.config import Config
from alembic.runtime.migration import MigrationContext
from alembic.script import ScriptDirectory
from alembic.script.revision import ResolutionError
from alembic.util.exc import CommandError
from sqlalchemy import MetaData, create_engine, engine_from_config, pool
from sqlalchemy.orm import sessionmaker

from charlie.config import get_settings
from charlie.models import AppBase, IdentityBase
from charlie.services import sandbox, staging

Tree = Literal["app", "identity"]
TREES: tuple[Tree, ...] = ("identity", "app")
API_ROOT = Path(__file__).resolve().parents[1]


def _metadata(tree: Tree) -> MetaData:
    return IdentityBase.metadata if tree == "identity" else AppBase.metadata


def _default_url(tree: Tree) -> str:
    settings = get_settings()
    return settings.identity_database_url if tree == "identity" else settings.database_url


def run_environment(tree: Tree) -> None:
    """Body of migrations/<tree>/env.py."""
    config = context.config
    url = context.get_x_argument(as_dictionary=True).get("url") or config.get_main_option(
        "sqlalchemy.url"
    )
    config.set_main_option("sqlalchemy.url", url or _default_url(tree))
    metadata = _metadata(tree)

    if context.is_offline_mode():
        context.configure(url=config.get_main_option("sqlalchemy.url"), target_metadata=metadata)
        with context.begin_transaction():
            context.run_migrations()
        return

    engine = engine_from_config(
        config.get_section(config.config_ini_section, {}),
        prefix="sqlalchemy.",
        poolclass=pool.NullPool,
    )
    with engine.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=metadata,
            render_as_batch=connection.dialect.name == "sqlite",
            # Each tree keeps its own version table, so both could even share
            # one database (local development does).
            version_table=f"alembic_version_{tree}",
        )
        with context.begin_transaction():
            context.run_migrations()


def config_for(tree: Tree, url: str | None = None) -> Config:
    config = Config(str(API_ROOT / "alembic.ini"), ini_section=tree)
    config.set_main_option("script_location", str(API_ROOT / "migrations" / tree))
    if url:
        config.set_main_option("sqlalchemy.url", url)
    return config


def _newer_than_build(tree: Tree, config: Config) -> str | None:
    """The database's revision if this build's scripts do not know it: a newer
    build migrated it, and this one is a rollback."""
    url = config.get_main_option("sqlalchemy.url") or _default_url(tree)
    engine = create_engine(url, poolclass=pool.NullPool)
    try:
        with engine.connect() as connection:
            migration = MigrationContext.configure(
                connection, opts={"version_table": f"alembic_version_{tree}"}
            )
            current = migration.get_current_heads()
    finally:
        engine.dispose()
    known = ScriptDirectory.from_config(config)
    for revision in current:
        try:
            known.get_revision(revision)
        except (ResolutionError, CommandError):
            return revision
    return None


def upgrade(urls: dict[Tree, str] | None = None) -> None:
    for tree in TREES:
        config = config_for(tree, (urls or {}).get(tree))
        newer = _newer_than_build(tree, config)
        if newer:
            # Migrations stay backwards-compatible for one release (plan §9),
            # so this build runs on that schema; downgrading is not its call.
            print(f"The {tree} database is at {newer}, newer than this build: leaving it as is.")
            continue
        command.upgrade(config, "head")
    engine = create_engine((urls or {}).get("app") or _default_url("app"), poolclass=pool.NullPool)
    try:
        sandbox.ensure_role(engine, get_settings().sandbox_password)
        # a0023 moved the transformed rows out of the shared banks and into a
        # table per workspace. The migration cannot create those tables - it
        # does not know the shapes a pod brings - so the rows are moved here,
        # once, and nothing has to be transformed again.
        with sessionmaker(engine).begin() as db:
            filled = staging.backfill(db)
        if filled:
            print(f"Staged {filled} component(s) into their workspace tables")
    finally:
        engine.dispose()


def downgrade(urls: dict[Tree, str] | None = None) -> None:
    for tree in reversed(TREES):
        command.downgrade(config_for(tree, (urls or {}).get(tree)), "base")


def main(argv: list[str]) -> None:
    action = argv[1] if len(argv) > 1 else "up"
    if action == "up":
        upgrade()
    elif action == "down":
        if not get_settings().is_local:
            raise SystemExit("Refusing to downgrade outside local and test")
        downgrade()
    else:
        raise SystemExit(f"Unknown action {action!r}: use 'up' or 'down'")
    print(f"Migrations {action}: done")


if __name__ == "__main__":
    main(sys.argv)
