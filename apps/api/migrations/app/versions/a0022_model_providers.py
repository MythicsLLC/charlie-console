"""A model carries its own provider, endpoint and key

The library could hold a row for any model and reach only one: the assistant
is built on the Anthropic SDK and takes its key from the server's
environment, so a console whose active model is a Gemini one asks for an
Anthropic key and would fail with it set.

`ai_models` gains where to send the request. The key goes in a table of its
own, sealed, for the reason `pod_secrets` carries: so that model rows, API
models and audit snapshots never hold it.

Additive (plan §9). `provider` defaults to anthropic and `base_url` to empty,
which is the provider's own, so every row already there goes on behaving
exactly as it did and the build one release back ignores all of it.

Revision ID: a0022
Revises: a0021
Create Date: 2026-10-08 13:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "a0022"
down_revision: str | Sequence[str] | None = "a0021"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

Json = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    """Upgrade schema."""
    with op.batch_alter_table("ai_models", schema=None) as batch_op:
        # Not an enum: a provider is added by a release that can talk to it,
        # and an enum would make that a migration on every install.
        batch_op.add_column(
            sa.Column(
                "provider", sa.String(length=20), nullable=False, server_default="anthropic"
            )
        )
        # Empty means the provider's own, so a gateway needs no code change.
        batch_op.add_column(
            sa.Column("base_url", sa.String(length=300), nullable=False, server_default="")
        )
        # Whatever a pasted curl carried besides the key.
        batch_op.add_column(
            sa.Column("headers", Json, nullable=False, server_default=sa.text("'{}'"))
        )

    op.create_table(
        "ai_model_secrets",
        sa.Column("model_id", sa.Integer(), autoincrement=False, nullable=False),
        sa.Column("key_version", sa.String(length=20), nullable=False),
        sa.Column("nonce", sa.LargeBinary(length=12), nullable=False),
        sa.Column("ciphertext", sa.LargeBinary(), nullable=False),
        sa.Column("set_by", sa.String(length=120), nullable=False),
        sa.Column("set_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(
            ["model_id"],
            ["ai_models.id"],
            name=op.f("fk_ai_model_secrets_model_id_ai_models"),
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("model_id", name=op.f("pk_ai_model_secrets")),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_table("ai_model_secrets")
    with op.batch_alter_table("ai_models", schema=None) as batch_op:
        batch_op.drop_column("headers")
        batch_op.drop_column("base_url")
        batch_op.drop_column("provider")
