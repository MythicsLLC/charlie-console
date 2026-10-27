"""What the pod answered, kept with the call that asked

The Logs page had method, path, status and a one-line summary of each call
made to a pod. The summary is a reading of the answer - "ContentId …",
"DataSetStatusCode …", "404 from the pod: …" - and a reading is no use when
the question is why Oracle said what it said. A 404 on a data set that was
submitted a second earlier cannot be explained by the word "404".

The answer is now kept whole beside the call: `response` as text, cut at
hdl.RESPONSE_LIMIT, with `response_bytes` saying how big it was before the
cut and `content_type` saying what it was. The request is still never kept.

Additive (plan §9). Calls already logged have no body and the console says
so rather than showing an empty box.

Revision ID: a0031
Revises: a0030
Create Date: 2026-10-27 10:30:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a0031"
down_revision: str | None = "a0030"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("api_calls", sa.Column("response", sa.Text(), nullable=False, server_default=""))
    op.add_column(
        "api_calls", sa.Column("response_bytes", sa.Integer(), nullable=False, server_default="0")
    )
    op.add_column(
        "api_calls",
        sa.Column("content_type", sa.String(length=100), nullable=False, server_default=""),
    )


def downgrade() -> None:
    op.drop_column("api_calls", "content_type")
    op.drop_column("api_calls", "response_bytes")
    op.drop_column("api_calls", "response")
