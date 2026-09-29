"""The push engine: gates, every step, retries, resuming, cancelling.

A FakePod answers at the HTTP level, so the real HDL calls and client run.
Time is passed in, so polling and time-outs are exact.
"""

import json
from collections.abc import Callable, Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx2 as httpx
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker

from charlie import workers
from charlie.config import Settings, get_settings
from charlie.models import (
    ApiCall,
    Pod,
    PodEnv,
    PodStatus,
    Upload,
    UploadPhase,
    UploadStatus,
    Workspace,
)
from charlie.oracle.client import OracleClient
from charlie.services import push, secrets
from charlie.services.dat_files import aware
from charlie.services.secrets import DEV_KEYRING, Keyring
from tests.conftest import Api
from tests.test_dat_api import Space, space, validated  # noqa: F401 (fixtures)

PASSWORD = "Pod-Pässword-1"
T0 = datetime(2026, 9, 29, 9, 0, tzinfo=UTC)


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


ON = Settings(env="test", hdl_push_enabled=True)


class FakePod:
    """Answers uploadFile, createFileDataSet and status polls; scripted failures
    and status payloads are consumed in order."""

    def __init__(self) -> None:
        self.uploads = 0
        self.submits = 0
        self.polls = 0
        self.fail: dict[str, list[Any]] = {"upload": [], "submit": [], "status": []}
        self.statuses: list[dict[str, Any]] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        kind = (
            "upload"
            if path.endswith("/uploadFile")
            else "submit"
            if path.endswith("/createFileDataSet")
            else "status"
        )
        if self.fail[kind]:
            failure = self.fail[kind].pop(0)
            if isinstance(failure, int):
                return httpx.Response(failure, json={"title": "no"})
            raise failure
        if kind == "upload":
            self.uploads += 1
            return httpx.Response(200, json={"result": f"UCMFA{self.uploads:05d}"})
        if kind == "submit":
            self.submits += 1
            return httpx.Response(200, json={"result": {"RequestId": 300100 + self.submits}})
        self.polls += 1
        payload = (
            self.statuses.pop(0) if self.statuses else {"DataSetStatusCode": "ORA_IN_PROGRESS"}
        )
        return httpx.Response(200, json=payload)

    def connect(self, pod: Pod, password: str) -> OracleClient:
        assert password == PASSWORD
        return OracleClient(
            pod.base_url, pod.service_account, password, transport=httpx.MockTransport(self)
        )


@pytest.fixture
def ready(login: Callable[[str], Api], space: Space, app_db: Session) -> tuple[Workspace, int]:  # noqa: F811
    """A current Worker.dat, and a UAT pod that has a password and tested Connected."""
    analyst = login("user")
    validated(analyst, space)
    assert analyst.send("POST", space.dat).status_code == 201
    workspace = app_db.get(Workspace, int(space.base.rsplit("/", 1)[1]))
    assert workspace is not None
    pod = workspace.pod
    pod.env, pod.status, pod.service_account = PodEnv.uat, PodStatus.connected, "SVC_HDL"
    secrets.store(app_db, Keyring.parse(DEV_KEYRING), pod, PASSWORD, "admin")
    app_db.commit()
    return workspace, space.worker


def started(app_db: Session, ready: tuple[Workspace, int], settings: Settings = ON) -> Upload:
    workspace, bo = ready
    upload = push.start(app_db, settings, "user", workspace, bo, now=T0)
    app_db.commit()
    return upload


def run(
    app_db: Session, upload: Upload, fake: FakePod, at: datetime, settings: Settings = ON
) -> None:
    push.advance(app_db, settings, upload, fake.connect, now=at)
    app_db.commit()


def to_the_end(app_db: Session, upload: Upload, fake: FakePod, start: datetime = T0) -> datetime:
    at = start
    for _ in range(50):
        if upload.status in (
            UploadStatus.succeeded,
            UploadStatus.completed_with_errors,
            UploadStatus.failed,
            UploadStatus.cancelled,
        ):
            return at
        at = max(at, aware(upload.next_poll_at) or at)
        run(app_db, upload, fake, at)
    raise AssertionError("did not finish")


def calls(app_db: Session, upload: Upload) -> list[ApiCall]:
    return list(
        app_db.scalars(select(ApiCall).where(ApiCall.upload_id == upload.id).order_by(ApiCall.id))
    )


ROWS = 2  # PersonName rows in the Phase 3 test workbook
LOADED = {
    "DataSetStatusCode": "ORA_SUCCESS",
    "ImportPercentageComplete": 100,
    "LoadPercentageComplete": 100,
    "ImportSuccessCount": ROWS,
    "LoadSuccessCount": ROWS,
}


# ------------------------------------------------------------------ gates
def test_nothing_starts_while_pushing_is_off(app_db: Session, ready: tuple[Workspace, int]) -> None:
    with pytest.raises(push.Blocked, match="turned off on this server"):
        started(app_db, ready, Settings(env="test"))


def test_production_pods_need_the_second_flag(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    ready[0].pod.env = PodEnv.production
    app_db.commit()
    with pytest.raises(push.Blocked, match="Production pod"):
        started(app_db, ready)
    upload = started(
        app_db, ready, Settings(env="test", hdl_push_enabled=True, hdl_push_to_production=True)
    )
    assert upload.status is UploadStatus.queued


@pytest.mark.parametrize("problem", ["untested", "no password"])
def test_the_pod_must_be_tested_and_have_a_password(
    app_db: Session, ready: tuple[Workspace, int], problem: str
) -> None:
    pod = ready[0].pod
    if problem == "untested":
        pod.status = PodStatus.rejected
    else:
        secrets.clear(pod)
    app_db.commit()
    with pytest.raises(push.Blocked, match="Test" if problem == "untested" else "password"):
        started(app_db, ready)


def test_the_file_must_be_current(
    login: Callable[[str], Api],
    space: Space,  # noqa: F811 (the fixture)
    app_db: Session,
    ready: tuple[Workspace, int],
) -> None:
    login("user").send("POST", f"{space.base}/components/{space.person}/transform")
    app_db.expire_all()
    with pytest.raises(push.Blocked, match="out of date"):
        started(app_db, ready)


def test_one_push_at_a_time(app_db: Session, ready: tuple[Workspace, int]) -> None:
    started(app_db, ready)
    with pytest.raises(push.Blocked, match="already being pushed"):
        started(app_db, ready)


# ------------------------------------------------------------- the steps
def test_a_clean_push_runs_every_step(app_db: Session, ready: tuple[Workspace, int]) -> None:
    fake = FakePod()
    fake.statuses = [
        {"DataSetStatusCode": "ORA_IN_PROGRESS", "ImportPercentageComplete": 50},
        {
            "DataSetStatusCode": "ORA_IN_PROGRESS",
            "ImportPercentageComplete": 100,
            "LoadPercentageComplete": 40,
        },
        LOADED,
    ]
    upload = started(app_db, ready)
    assert upload.status is UploadStatus.queued and upload.records == ROWS

    to_the_end(app_db, upload, fake)
    assert upload.status is UploadStatus.succeeded
    assert (upload.content_id, upload.request_id) == ("UCMFA00001", "300101")
    assert (upload.imported, upload.loaded, upload.errors) == (ROWS, ROWS, 0)
    assert upload.finished_at is not None and upload.next_poll_at is None
    assert (fake.uploads, fake.submits, fake.polls) == (1, 1, 3)

    snap = push.snapshot(upload)
    assert [s["state"] for s in snap["steps"]] == ["done"] * 5
    assert snap["counts"] == {"records": ROWS, "imported": ROWS, "loaded": ROWS, "errors": 0}
    logged = calls(app_db, upload)
    assert [c.method for c in logged] == ["POST", "POST", "GET", "GET", "GET"]
    text = json.dumps([[c.path, c.summary] for c in logged])
    assert PASSWORD not in text and "METADATA" not in text


@pytest.mark.parametrize(
    ("loaded", "errors", "status"),
    [(4, 2, UploadStatus.completed_with_errors), (0, 6, UploadStatus.failed)],
)
def test_load_errors(
    app_db: Session, ready: tuple[Workspace, int], loaded: int, errors: int, status: UploadStatus
) -> None:
    fake = FakePod()
    fake.statuses = [
        {"DataSetStatusCode": "ORA_ERROR", "LoadSuccessCount": loaded, "LoadErrorCount": errors}
    ]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    assert upload.status is status
    assert (upload.loaded, upload.errors) == (loaded, errors)


def test_polling_every_5_s_for_a_minute_then_every_30_s(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    fake = FakePod()
    upload = started(app_db, ready)
    run(app_db, upload, fake, T0)  # upload
    run(app_db, upload, fake, T0)  # submit
    submitted = T0
    assert upload.next_poll_at == submitted + timedelta(seconds=5)
    run(app_db, upload, fake, submitted + timedelta(seconds=5))
    assert upload.next_poll_at == submitted + timedelta(seconds=10)
    run(app_db, upload, fake, submitted + timedelta(seconds=70))
    assert upload.next_poll_at == submitted + timedelta(seconds=100)


def test_watching_stops_after_6_hours(app_db: Session, ready: tuple[Workspace, int]) -> None:
    fake = FakePod()
    upload = started(app_db, ready)
    run(app_db, upload, fake, T0)
    run(app_db, upload, fake, T0)
    run(app_db, upload, fake, T0 + timedelta(hours=6, seconds=1))
    assert upload.status is UploadStatus.failed
    assert "Stopped watching after 6 h" in upload.error


# ---------------------------------------------------------- when it fails
def test_upload_is_retried_on_a_blip(app_db: Session, ready: tuple[Workspace, int]) -> None:
    fake = FakePod()
    fake.fail["upload"] = [503]
    fake.statuses = [LOADED]
    upload = started(app_db, ready)
    run(app_db, upload, fake, T0)
    assert upload.status is UploadStatus.in_progress and upload.phase is UploadPhase.ucm
    assert upload.next_poll_at == T0 + timedelta(seconds=2)
    to_the_end(app_db, upload, fake, T0 + timedelta(seconds=2))
    assert upload.status is UploadStatus.succeeded
    assert (fake.uploads, fake.submits) == (1, 1)


def test_upload_gives_up_after_three_tries(app_db: Session, ready: tuple[Workspace, int]) -> None:
    fake = FakePod()
    fake.fail["upload"] = [503, 503, 503]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    assert upload.status is UploadStatus.failed
    assert upload.error == "Upload to UCM: The pod answered 503 (tried 3 times)"
    assert fake.submits == 0


def test_a_refusal_fails_at_once(app_db: Session, ready: tuple[Workspace, int]) -> None:
    fake = FakePod()
    fake.fail["upload"] = [401]
    upload = started(app_db, ready)
    run(app_db, upload, fake, T0)
    assert upload.status is UploadStatus.failed
    assert upload.error == "Upload to UCM: The pod answered 401"


def test_submit_is_never_retried(app_db: Session, ready: tuple[Workspace, int]) -> None:
    fake = FakePod()
    fake.fail["submit"] = [httpx.ReadTimeout("slow")]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    assert upload.status is UploadStatus.failed
    assert fake.submits == 0
    assert "did not confirm the submission" in upload.error


def test_a_status_blip_keeps_watching(app_db: Session, ready: tuple[Workspace, int]) -> None:
    fake = FakePod()
    fake.fail["status"] = [httpx.ConnectError("down"), 502, 502, 502, 502]
    fake.statuses = [LOADED]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    assert upload.status is UploadStatus.succeeded


def test_resume_after_upload_answered_but_unsaved_uploads_again_but_submits_once(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """A worker that dies after UCM answered but before saving the ContentId
    sends the file again (one spare file in UCM) and submits exactly once."""
    fake = FakePod()
    fake.statuses = [LOADED]
    upload = started(app_db, ready)
    push.advance(app_db, ON, upload, fake.connect, now=T0)
    app_db.rollback()  # the crash: nothing from that step was committed
    app_db.expire_all()
    to_the_end(app_db, upload, fake)
    assert (fake.uploads, fake.submits) == (2, 1)
    assert upload.status is UploadStatus.succeeded


def test_resume_after_submit_never_submits_again(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    fake = FakePod()
    fake.statuses = [LOADED]
    upload = started(app_db, ready)
    run(app_db, upload, fake, T0)
    run(app_db, upload, fake, T0)
    assert upload.request_id and upload.phase is UploadPhase.import_
    app_db.expire_all()  # a new worker picks it up from the database
    fresh = app_db.get(Upload, upload.id)
    assert fresh is not None
    to_the_end(app_db, fresh, fake, T0 + timedelta(seconds=5))
    assert (fake.uploads, fake.submits) == (1, 1)


def test_a_queued_upload_rechecks_the_gates(app_db: Session, ready: tuple[Workspace, int]) -> None:
    fake = FakePod()
    upload = started(app_db, ready)
    secrets.clear(ready[0].pod)
    app_db.commit()
    run(app_db, upload, fake, T0)
    assert upload.status is UploadStatus.failed
    assert "password" in upload.error and fake.uploads == 0


def test_turning_pushing_off_stops_queued_uploads(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    fake = FakePod()
    upload = started(app_db, ready)
    push.advance(app_db, Settings(env="test"), upload, fake.connect, now=T0)
    assert upload.status is UploadStatus.failed and fake.uploads == 0


# ----------------------------------------------------------------- cancel
def test_cancel_before_submitting(app_db: Session, ready: tuple[Workspace, int]) -> None:
    upload = started(app_db, ready)
    push.cancel(upload, "user", now=T0)
    assert upload.status is UploadStatus.cancelled and upload.next_poll_at is None
    assert [s["state"] for s in push.snapshot(upload)["steps"]][1:] == ["skipped"] * 4


def test_no_cancel_once_oracle_has_it(app_db: Session, ready: tuple[Workspace, int]) -> None:
    fake = FakePod()
    upload = started(app_db, ready)
    run(app_db, upload, fake, T0)
    run(app_db, upload, fake, T0)
    with pytest.raises(push.Blocked, match="already submitted"):
        push.cancel(upload, "user", now=T0)


# ------------------------------------------------------------- the worker


def test_the_worker_advances_only_what_is_due(
    app_db: Session, ready: tuple[Workspace, int], engines: dict[str, Any]
) -> None:
    fake = FakePod()
    upload = started(app_db, ready)
    upload.next_poll_at = T0 + timedelta(minutes=5)
    app_db.commit()
    maker = sessionmaker(bind=engines["app"], expire_on_commit=False)
    assert workers.run_once(maker, ON, fake.connect, now=T0) == 0
    # Uploaded, then (due at once) submitted; the first poll waits 5 s.
    assert workers.run_once(maker, ON, fake.connect, now=T0 + timedelta(minutes=5)) == 2
    app_db.expire_all()
    done = app_db.get(Upload, upload.id)
    assert done is not None and (done.content_id, done.request_id) == ("UCMFA00001", "300101")


def test_an_unexpected_error_is_logged_and_retried_later(
    app_db: Session, ready: tuple[Workspace, int], engines: dict[str, Any]
) -> None:
    upload = started(app_db, ready)

    def broken(pod: Pod, password: str) -> OracleClient:
        raise RuntimeError("bug")

    maker = sessionmaker(bind=engines["app"], expire_on_commit=False)
    assert workers.run_once(maker, ON, broken, now=T0) == 1
    app_db.expire_all()
    again = app_db.get(Upload, upload.id)
    assert again is not None and again.status is not UploadStatus.failed
    assert aware(again.next_poll_at) == T0 + workers.AFTER_A_CRASH
    for n in range(1, workers.CRASHES_ALLOWED + 1):
        workers.run_once(maker, ON, broken, now=T0 + n * workers.AFTER_A_CRASH)
    app_db.expire_all()
    again = app_db.get(Upload, upload.id)
    assert again is not None and again.status is UploadStatus.failed
    assert "unexpected error" in again.error


def test_two_workers_never_share_an_upload(
    app_db: Session, ready: tuple[Workspace, int], urls: dict[str, str]
) -> None:
    if not urls["app"].startswith("postgresql"):
        pytest.skip("row locks are PostgreSQL's (CI runs this)")
    started(app_db, ready)
    engine = create_engine(urls["app"])
    first, second = sessionmaker(bind=engine)(), sessionmaker(bind=engine)()
    try:
        assert workers.claim_due(first, T0) is not None  # held, not committed
        assert workers.claim_due(second, T0) is None
    finally:
        first.rollback()
        second.rollback()
        first.close()
        second.close()
        engine.dispose()


def test_a_file_that_goes_stale_while_queued_is_not_sent(
    login: Callable[[str], Api],
    space: Space,  # noqa: F811 (the fixture)
    app_db: Session,
    ready: tuple[Workspace, int],
) -> None:
    fake = FakePod()
    upload = started(app_db, ready)
    login("user").send("POST", f"{space.base}/components/{space.person}/transform")
    app_db.expire_all()
    run(app_db, upload, fake, T0)
    assert upload.status is UploadStatus.failed
    assert "out of date" in upload.error and fake.uploads == 0
