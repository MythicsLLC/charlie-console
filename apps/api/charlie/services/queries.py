"""Small query helpers shared by routers."""

from collections import Counter

from sqlalchemy import Select
from sqlalchemy.orm import Session


def count_by(db: Session, query: Select[int | None, int]) -> Counter[int]:
    """Run a `SELECT key, count(*) … GROUP BY key` and return {key: count}.

    (A Result has .keys(), so dict(result) would treat it as a mapping.)
    """
    return Counter({key: count for key, count in db.execute(query) if key is not None})
