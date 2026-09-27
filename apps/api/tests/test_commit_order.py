"""A change is committed before its response is sent, so the next request sees it."""

from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from charlie.auth.deps import Db
from charlie.models import Pod, PodEnv


def test_commit_happens_before_the_response(client: TestClient, app_db: Session) -> None:
    seen: list[bool] = []

    @client.app.post("/api/_write")  # type: ignore[attr-defined, untyped-decorator]
    def write(db: Db) -> dict[str, str]:
        db.add(Pod(name="ORDER-1", customer="x", env=PodEnv.uat))
        return {"ok": "yes"}

    @client.app.middleware("http")  # type: ignore[attr-defined, untyped-decorator]
    async def check(request, call_next):  # type: ignore[no-untyped-def]
        response = await call_next(request)
        if request.url.path == "/api/_write":
            # By the time the response leaves the app, another session sees the row.
            app_db.expire_all()
            seen.append(app_db.query(Pod).filter_by(name="ORDER-1").count() == 1)
        return response

    assert client.post("/api/_write").status_code == 200
    assert seen == [True]
