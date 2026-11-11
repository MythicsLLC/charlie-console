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
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session, sessionmaker

from charlie import workers
from charlie.config import Settings, get_settings
from charlie.models import (
    ApiCall,
    AuditEvent,
    CatalogComponent,
    ComponentProgress,
    CustomerWorkbook,
    DatFile,
    LoadMessage,
    Pod,
    PodEnv,
    PodStatus,
    Upload,
    UploadAction,
    UploadPhase,
    UploadStatus,
    Workspace,
)
from charlie.models.customer_data import customer_data_rows
from charlie.oracle import hdl
from charlie.oracle.client import OracleClient
from charlie.services import archive, customer_data, push, registry, secrets, staging
from charlie.services.dat_files import aware
from charlie.services.secrets import DEV_KEYRING, Keyring
from tests.conftest import Api
from tests.test_dat_api import Space, space, validated  # noqa: F401 (fixtures)

PASSWORD = "Pod-Pässword-1"
T0 = datetime(2026, 9, 29, 9, 0, tzinfo=UTC)
# What the FakePod puts in `detail` when it refuses, which is the one thing
# that says why and the thing a status code on its own does not.
REFUSAL = "HDL_USER does not have the Load Data From File privilege."


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


ON = Settings(env="test", hdl_push_enabled=True)


class FakePod:
    """Answers uploadFile, createFileDataSet, status polls and the data set's
    messages; scripted failures and status payloads are consumed in order.

    The messages are served a page at a time, from `offset` and `limit`, the
    way Oracle serves them - so a report of more than one page is a real
    pagination here and not a single answer pretending to be one.
    """

    def __init__(self) -> None:
        self.uploads = 0
        self.submits = 0
        self.polls = 0
        self.message_calls = 0
        # Loads asked for against a data set that was imported and not loaded.
        self.loads = 0
        self.fail: dict[str, list[Any]] = {
            "upload": [],
            "submit": [],
            "status": [],
            "messages": [],
            "load": [],
        }
        self.statuses: list[dict[str, Any]] = []
        self.messages: list[dict[str, Any]] = []
        # A pod that refuses without saying why: some do, and the console
        # still has to carry the status code.
        self.silent = False

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        kind = (
            "upload"
            if path.endswith("/uploadFile")
            else "submit"
            if path.endswith("/createFileDataSet")
            else "load"
            if path.endswith("/action/submit")
            else "messages"
            if path.endswith("/child/messages")
            else "status"
        )
        if self.fail[kind]:
            failure = self.fail[kind].pop(0)
            if isinstance(failure, int):
                if self.silent:
                    return httpx.Response(failure, content=b"")
                # Shaped like an Oracle ADF REST error, because what the
                # console does with the body is part of what is being tested.
                return httpx.Response(
                    failure,
                    json={
                        "title": "Not Authorized",
                        "status": str(failure),
                        "detail": REFUSAL,
                    },
                )
            raise failure
        if kind == "upload":
            self.uploads += 1
            return httpx.Response(200, json={"result": f"UCMFA{self.uploads:05d}"})
        if kind == "submit":
            self.submits += 1
            return httpx.Response(200, json={"result": {"RequestId": 300100 + self.submits}})
        if kind == "load":
            self.loads += 1
            return httpx.Response(
                200, json={"result": {"Status": "SUCCESS", "RequestId": "107683"}}
            )
        if kind == "messages":
            self.message_calls += 1
            offset = int(request.url.params.get("offset", "0"))
            limit = int(request.url.params.get("limit", "200"))
            page = self.messages[offset : offset + limit]
            return httpx.Response(
                200,
                json={
                    "items": page,
                    "count": len(page),
                    "hasMore": offset + limit < len(self.messages),
                },
            )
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


def started(
    app_db: Session,
    ready: tuple[Workspace, int],
    settings: Settings = ON,
    file_action: UploadAction = UploadAction.import_and_load,
) -> Upload:
    workspace, bo = ready
    upload = push.start(app_db, settings, "user", workspace, bo, now=T0, file_action=file_action)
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
# Said outright rather than left to the default, which follows the
# environment and is on in test (a0030's config change): what these two are
# about is the flag being off, so the flag is what they set.
OFF = Settings(env="test", hdl_push_enabled=False)


def test_nothing_starts_while_pushing_is_off(app_db: Session, ready: tuple[Workspace, int]) -> None:
    with pytest.raises(push.Blocked, match="turned off on this server"):
        started(app_db, ready, OFF)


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
    assert (fake.uploads, fake.submits, fake.polls, fake.message_calls) == (1, 1, 3, 1)

    snap = push.snapshot(upload, archive.of(app_db, upload.id))
    assert [s["state"] for s in snap["steps"]] == ["done"] * 6
    assert snap["counts"] == {"records": ROWS, "imported": ROWS, "loaded": ROWS, "errors": 0}
    assert snap["steps"][-1]["detail"] == "Oracle raised no messages"
    logged = calls(app_db, upload)
    # The three polls, then the one call for the data set's messages.
    assert [c.method for c in logged] == ["POST", "POST", "GET", "GET", "GET", "GET"]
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


def test_a_data_set_oracle_calls_in_error_is_finished_with(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """ORA_IN_ERROR reads like a state and is a verdict - Oracle's own REST
    tutorial shows it on a finished data set, meaning "Error".

    It was not in FINISHED_CODES, so a load whose every line failed to
    import was polled as if it were still going: the console showed it
    running for six hours and then said it had stopped watching.
    """
    fake = FakePod()
    fake.statuses = [
        {
            "DataSetStatusCode": "ORA_IN_ERROR",
            "ImportPercentageComplete": 100,
            "FileLineImportSuccessCount": 0,
            "FileLineImportErrorCount": ROWS,
        }
    ]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)

    assert upload.status is UploadStatus.failed
    assert upload.phase is UploadPhase.done
    assert (upload.imported, upload.loaded, upload.errors) == (0, 0, ROWS)
    # The stage it died at, because a file Oracle would not import is a
    # different problem from one it imported and would not load.
    assert upload.error.startswith("Import: Oracle could not import any line")


def test_a_file_with_nothing_left_to_load_is_finished_whatever_the_code_says(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """The codes are an allow-list on purpose, and an allow-list is only ever
    as right as the last release. A file whose every line failed to import
    has provably nothing left that could load, so that one case does not
    need the list."""
    fake = FakePod()
    fake.statuses = [
        {
            "DataSetStatusCode": "ORA_SOMETHING_NOBODY_HAS_SEEN",
            "ImportPercentageComplete": 100,
            "FileLineImportSuccessCount": 0,
            "FileLineImportErrorCount": ROWS,
        }
    ]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)

    assert upload.status is UploadStatus.failed
    # And the Logs page says the counts decided it, not the code, so an
    # unrecognised code is seen rather than waited on.
    said = app_db.scalars(
        select(ApiCall).where(ApiCall.upload_id == upload.id, ApiCall.method == "GET")
    ).all()
    assert any("not a finished code" in call.summary for call in said)


def test_an_unknown_code_with_lines_still_importing_is_not_called_finished(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """The other side of it. A data set wrongly called finished is one whose
    customer records are wiped while Oracle is still loading them, so an
    unknown code on its own never ends the watch."""
    fake = FakePod()
    fake.statuses = [
        {
            "DataSetStatusCode": "ORA_SOMETHING_NOBODY_HAS_SEEN",
            "ImportPercentageComplete": 50,
            "FileLineImportSuccessCount": 1,
            "FileLineImportErrorCount": 0,
        }
    ]
    upload = started(app_db, ready)
    push.advance(app_db, ON, upload, fake.connect, now=T0)
    assert upload.status is UploadStatus.in_progress
    assert upload.next_poll_at is not None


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
    assert upload.error == (f"Upload to UCM: The pod answered 503 — {REFUSAL} (tried 3 times)")
    assert fake.submits == 0


def test_a_refusal_fails_at_once(app_db: Session, ready: tuple[Workspace, int]) -> None:
    fake = FakePod()
    fake.fail["upload"] = [401]
    upload = started(app_db, ready)
    run(app_db, upload, fake, T0)
    assert upload.status is UploadStatus.failed
    # The code and what the pod said was wrong with it. A status on its own
    # is a dead end: it is the pod's sentence that says what to go and fix.
    assert upload.error == f"Upload to UCM: The pod answered 401 — {REFUSAL}"


def test_the_pods_own_reason_reaches_the_logs_page_too(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """Both places somebody looks: the step that failed, and the call that
    failed under it."""
    fake = FakePod()
    fake.fail["upload"] = [403]
    upload = started(app_db, ready)
    run(app_db, upload, fake, T0)

    call = app_db.scalars(
        select(ApiCall).where(ApiCall.upload_id == upload.id).order_by(ApiCall.id.desc())
    ).first()
    assert call is not None and call.status == 403
    assert call.summary == f"403 from the pod: {REFUSAL}"


def test_a_pod_that_says_nothing_still_says_the_code(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """An empty body is not a reason to lose the status."""
    fake = FakePod()
    fake.fail["upload"] = [404]
    fake.silent = True
    upload = started(app_db, ready)
    run(app_db, upload, fake, T0)
    assert upload.error == "Upload to UCM: The pod answered 404"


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
    push.advance(app_db, OFF, upload, fake.connect, now=T0)
    assert upload.status is UploadStatus.failed and fake.uploads == 0


# ----------------------------------------------------------------- cancel
def test_cancel_before_submitting(app_db: Session, ready: tuple[Workspace, int]) -> None:
    upload = started(app_db, ready)
    push.cancel(upload, "user", now=T0)
    assert upload.status is UploadStatus.cancelled and upload.next_poll_at is None
    assert [s["state"] for s in push.snapshot(upload)["steps"]][1:] == ["skipped"] * 5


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


# ------------------------------------------- the error report, and the wipe
def landed_rows(app_db: Session, workspace_id: int, component_id: int) -> int:
    return (
        app_db.scalar(
            select(func.count())
            .select_from(customer_data_rows)
            .where(
                customer_data_rows.c.workspace_id == workspace_id,
                customer_data_rows.c.component_id == component_id,
            )
        )
        or 0
    )


MESSAGES = [
    {
        "DatFileName": "Worker.dat",
        "BusinessObjectDiscriminator": "Worker",
        "OriginatingProcessCode": "LOAD",
        "FileLine": 3,
        "ConcatenatedUserKey": "100024",
        "SourceSystemOwner": "LEGACY",
        "SourceSystemId": "P100024",
        "MessageTypeCode": "ERROR",
        "MessageText": "No legal employer exists for the date supplied.",
        "MessageUserDetails": "Check LegalEmployerName.",
    },
    {
        "DatFileName": "Worker.dat",
        "FileLine": 2,
        "MessageTypeCode": "WARNING",
        "MessageText": "A name of this type already exists; it was replaced.",
    },
]


def test_the_load_asks_oracle_what_it_made_of_the_file(
    app_db: Session,
    ready: tuple[Workspace, int],
    files_dir: Path,
) -> None:
    """Plan §5.1 step 5: the messages come back as this load's error report,
    and the archive names it."""
    fake = FakePod()
    fake.statuses = [{**LOADED, "DataSetStatusCode": "ORA_WARNING", "LoadErrorCount": 1}]
    fake.messages = MESSAGES
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    assert upload.status is UploadStatus.completed_with_errors
    kept = archive.of(app_db, upload.id)
    assert kept is not None
    assert (kept.report_rows, kept.report_errors, kept.report_warnings) == (2, 1, 1)
    assert kept.report_error == ""
    assert kept.report_file_name == "Worker_300101_errors.xlsx"
    assert (files_dir / kept.report_file_key).is_file()

    # The workbook that came in and the file that went out, by key: both are
    # still the files the workspace already has, not copies of them.
    assert kept.source_file_name == "worker.xlsx" and kept.source_file_key
    assert kept.dat_file_name == "Worker.dat" and kept.dat_records == ROWS
    assert [part.kind for part in archive.parts(kept)] == ["source", "dat", "report"]
    assert all(part.available for part in archive.parts(kept))

    snap = push.snapshot(upload, kept)
    report = snap["steps"][-1]
    assert report["label"] == "Error report" and report["state"] == "done"
    assert report["detail"] == "1 error · 1 warning"


def test_the_messages_are_kept_as_rows_as_well_as_a_workbook(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """The workbook answers "send me what came back". These answer "what
    went wrong with record 100024", which is the question somebody has, and
    the records themselves are out of the database by now."""
    fake = FakePod()
    fake.statuses = [{**LOADED, "DataSetStatusCode": "ORA_WARNING", "LoadErrorCount": 1}]
    fake.messages = MESSAGES
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    kept = app_db.scalars(
        select(LoadMessage).where(LoadMessage.upload_id == upload.id).order_by(LoadMessage.position)
    ).all()
    # `position` is the order the pod answered in, which a real one sorts by
    # DatFileName and FileLine because `data_set_messages` asks it to. The
    # console reads them back in it; the workbook does its own ordering, with
    # the errors first.
    assert [(m.line, m.severity) for m in kept] == [(3, "error"), (2, "warning")]
    first, second = kept
    assert first.kind == "ERROR" and first.user_key == "100024"
    assert first.business_object == "Worker" and first.source_system_id == "P100024"
    assert first.details == "Check LegalEmployerName."
    assert second.kind == "WARNING" and "already exists" in second.text


def test_a_load_with_nothing_to_say_keeps_no_messages(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    fake = FakePod()
    fake.statuses = [LOADED]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)

    assert app_db.scalars(select(LoadMessage).where(LoadMessage.upload_id == upload.id)).all() == []


def test_a_finished_load_takes_the_customers_records_out_of_the_database(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """The second of the two wipe events. The records are in the pod now, the
    three files are in the archive, and nothing the workspace decided moves."""
    workspace, _ = ready
    person = app_db.get(CatalogComponent, space.person)
    assert person is not None
    assert staging.count(app_db, workspace.id, person) == ROWS
    columns = {row.column_name for row in registry.live(app_db, workspace.id, space.person)}

    fake = FakePod()
    fake.statuses = [LOADED]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    assert upload.status is UploadStatus.succeeded
    assert staging.count(app_db, workspace.id, person) == 0
    progress = app_db.get(ComponentProgress, (workspace.id, space.person))
    assert progress is not None
    assert (progress.transformed_at, progress.validated_at) == (None, None)

    # The shape of the workspace is untouched: the same columns, in the same
    # table, ready for the next workbook.
    after = {row.column_name for row in registry.live(app_db, workspace.id, space.person)}
    assert after == columns
    kept = archive.of(app_db, upload.id)
    assert kept is not None and kept.wiped_at is not None
    assert kept.wiped_rows == ROWS  # the staged rows; test_wipe covers the landed
    trail = app_db.scalars(
        select(AuditEvent).where(AuditEvent.action == "wipe customer data")
    ).all()
    assert len(trail) == 1 and trail[0].actor_name == "system"


# ------------------------------------------- importing without loading
# What Oracle leaves an import-only data set on: the import is through and
# the data set is not finished, because it is waiting to be loaded. Not a
# FINISHED_CODE, which is the whole reason an import-only push ends on the
# import's own 100% rather than on the status code.
IMPORTED = {
    "DataSetStatusCode": "ORA_IN_PROGRESS",
    "ImportPercentageComplete": 100,
    "LoadPercentageComplete": 0,
    "ImportSuccessCount": ROWS,
}


def test_an_import_only_push_stops_when_the_import_does(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """The file reaches the pod's staging tables and stops there.

    Oracle never calls such a data set finished - it is waiting to be loaded -
    so waiting for a finished status code would watch it for six hours and
    then report a load that failed. The import's own 100% ends the push.
    """
    workspace, _ = ready
    person = app_db.get(CatalogComponent, space.person)
    assert person is not None
    fake = FakePod()
    fake.statuses = [
        {"DataSetStatusCode": "ORA_IN_PROGRESS", "ImportPercentageComplete": 50},
        IMPORTED,
    ]
    upload = started(app_db, ready, file_action=UploadAction.import_only)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    assert upload.status is UploadStatus.succeeded
    assert (upload.imported, upload.loaded, upload.errors) == (ROWS, 0, 0)
    # The data set was asked for as an import, and the log says which it was.
    assert upload.file_action is UploadAction.import_only
    submitted = next(c for c in calls(app_db, upload) if c.path.endswith("/createFileDataSet"))
    assert submitted.summary == "RequestId 300101 · IMPORT_ONLY"
    # Oracle was asked for nothing else: no load, and no second upload.
    assert (fake.uploads, fake.submits, fake.loads) == (1, 1, 0)

    # The error report still runs. Reading what Oracle made of each line is
    # the whole reason for importing without loading.
    kept = archive.of(app_db, upload.id)
    assert kept is not None and fake.message_calls == 1

    # And nothing was wiped: these records are not in anybody's records yet,
    # so the workspace keeps them to fix and build again.
    assert staging.count(app_db, workspace.id, person) == ROWS
    assert kept.wiped_at is None and kept.wiped_rows == 0

    # The console offers the load, and says the file is not loaded.
    assert push.can_load(upload) is True
    snap = push.snapshot(upload, kept)
    assert snap["phase"] == "Import"
    assert snap["fileAction"] == "IMPORT_ONLY" and snap["canLoad"] is True
    steps = {step["key"]: step for step in snap["steps"]}
    assert steps["import"]["state"] == "done"
    assert steps["load"]["state"] == "skipped"
    assert steps["load"]["detail"] == "Import only: the data set is in the pod, not loaded"
    assert steps["report"]["state"] == "done"


def test_loading_what_was_imported_sends_the_file_nowhere_again(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """The second half of an import-only push, on the same upload.

    The pod has the file, so the load is one call against the data set the
    import already made - no second upload, no second data set - and from
    there it finishes like any other push, wipe and all.
    """
    workspace, _ = ready
    person = app_db.get(CatalogComponent, space.person)
    assert person is not None
    fake = FakePod()
    fake.statuses = [IMPORTED]
    upload = started(app_db, ready, file_action=UploadAction.import_only)
    to_the_end(app_db, upload, fake)
    assert upload.status is UploadStatus.succeeded and upload.loaded == 0

    push.load_now(app_db, ON, upload, now=T0 + timedelta(minutes=5))
    app_db.commit()
    assert upload.status is UploadStatus.in_progress
    assert upload.phase is UploadPhase.load and upload.finished_at is None

    fake.statuses = [LOADED]
    to_the_end(app_db, upload, fake, start=T0 + timedelta(minutes=5))
    app_db.expire_all()

    assert upload.status is UploadStatus.succeeded
    assert (upload.imported, upload.loaded, upload.errors) == (ROWS, ROWS, 0)
    # One upload, one data set, one load: the file was never sent twice.
    assert (fake.uploads, fake.submits, fake.loads) == (1, 1, 1)
    assert upload.request_id == "300101"
    asked = next(c for c in calls(app_db, upload) if c.path.endswith("/action/submit"))
    assert asked.summary == "RequestId 300101 · LOAD"

    # Now the records are in the pod, so now they come out of the database.
    assert staging.count(app_db, workspace.id, person) == 0
    kept = archive.of(app_db, upload.id)
    assert kept is not None and kept.wiped_at is not None and kept.wiped_rows == ROWS

    assert push.can_load(upload) is False
    snap = push.snapshot(upload, kept)
    assert snap["phase"] == "Load" and snap["canLoad"] is False
    assert [s["state"] for s in snap["steps"]] == ["done"] * 6
    # What was asked of Oracle is not rewritten: this data set was made by an
    # import-only submission, which is what the pod says about it too.
    assert snap["fileAction"] == "IMPORT_ONLY"


def test_a_data_set_loaded_a_day_after_the_import_is_still_watched(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """The point of importing without loading is to read the report first,
    and reading it takes as long as it takes.

    The six hours a push is watched for are six hours of the wait in hand. Timed
    from the import instead, a data set loaded the next morning would be given
    up on before its first poll and reported as a load that may still finish.
    """
    fake = FakePod()
    fake.statuses = [IMPORTED]
    upload = started(app_db, ready, file_action=UploadAction.import_only)
    to_the_end(app_db, upload, fake)

    next_day = T0 + timedelta(days=1)
    push.load_now(app_db, ON, upload, now=next_day)
    app_db.commit()
    fake.statuses = [LOADED]
    to_the_end(app_db, upload, fake, start=next_day)

    assert upload.status is UploadStatus.succeeded
    assert (upload.loaded, fake.loads) == (ROWS, 1)


def test_a_load_is_only_ever_asked_for_once(app_db: Session, ready: tuple[Workspace, int]) -> None:
    """Asking twice could load the file twice."""
    fake = FakePod()
    fake.statuses = [IMPORTED]
    upload = started(app_db, ready, file_action=UploadAction.import_only)
    to_the_end(app_db, upload, fake)

    push.load_now(app_db, ON, upload, now=T0 + timedelta(minutes=5))
    app_db.commit()
    fake.statuses = [LOADED]
    to_the_end(app_db, upload, fake, start=T0 + timedelta(minutes=5))

    with pytest.raises(push.Blocked, match="already been asked to load"):
        push.load_now(app_db, ON, upload)
    assert fake.loads == 1


def test_a_push_that_loaded_its_own_file_is_not_offered_a_load(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    fake = FakePod()
    fake.statuses = [LOADED]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)

    assert push.can_load(upload) is False
    with pytest.raises(push.Blocked, match="already been asked to load"):
        push.load_now(app_db, ON, upload)


def test_a_file_oracle_imported_no_line_of_has_nothing_to_load(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """An import that found nothing it could take is a failure, and offers no
    load: there is nothing in the staging tables to load."""
    workspace, _ = ready
    person = app_db.get(CatalogComponent, space.person)
    assert person is not None
    fake = FakePod()
    fake.statuses = [
        {
            "DataSetStatusCode": "ORA_IN_PROGRESS",
            "ImportPercentageComplete": 100,
            "ImportSuccessCount": 0,
            "FileLineImportErrorCount": ROWS,
        }
    ]
    upload = started(app_db, ready, file_action=UploadAction.import_only)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    assert upload.status is UploadStatus.failed
    assert "could not import any line" in upload.error
    assert push.can_load(upload) is False
    with pytest.raises(push.Blocked, match="nothing to load"):
        push.load_now(app_db, ON, upload)
    # And the rows stay: nothing reached the pod's staging tables either.
    assert staging.count(app_db, workspace.id, person) == ROWS


def test_an_import_whose_lines_partly_failed_can_still_be_loaded(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """Some lines in, some refused. The good ones are in the staging tables
    and can be loaded; what Oracle said about the rest is in the report."""
    fake = FakePod()
    fake.statuses = [
        {
            "DataSetStatusCode": "ORA_IN_PROGRESS",
            "ImportPercentageComplete": 100,
            "ImportSuccessCount": 1,
            "FileLineImportErrorCount": 1,
        }
    ]
    upload = started(app_db, ready, file_action=UploadAction.import_only)
    to_the_end(app_db, upload, fake)

    assert upload.status is UploadStatus.completed_with_errors
    assert (upload.imported, upload.errors) == (1, 1)
    assert push.can_load(upload) is True


def test_a_load_will_not_go_once_pushing_has_been_turned_off(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """The gates are about reaching the pod at all, and a load reaches it."""
    fake = FakePod()
    fake.statuses = [IMPORTED]
    upload = started(app_db, ready, file_action=UploadAction.import_only)
    to_the_end(app_db, upload, fake)

    with pytest.raises(push.Blocked, match="turned off on this server"):
        push.load_now(app_db, OFF, upload)
    assert fake.loads == 0


def test_a_load_the_pod_refuses_stops_the_push_and_is_not_retried(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """Oracle may have taken a submission and failed to say so in time, so a
    load that is not confirmed is never sent again - it says to go and look."""
    fake = FakePod()
    fake.statuses = [IMPORTED]
    upload = started(app_db, ready, file_action=UploadAction.import_only)
    to_the_end(app_db, upload, fake)

    fake.fail["load"] = [500]
    push.load_now(app_db, ON, upload, now=T0 + timedelta(minutes=5))
    app_db.commit()
    run(app_db, upload, fake, T0 + timedelta(minutes=5))

    assert upload.status is UploadStatus.failed
    assert "did not confirm the load" in upload.error and REFUSAL in upload.error
    assert fake.loads == 0


def test_a_push_that_never_reached_oracle_wipes_nothing(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """Oracle never saw these records, so they are still the workspace's."""
    workspace, _ = ready
    person = app_db.get(CatalogComponent, space.person)
    assert person is not None
    fake = FakePod()
    fake.fail["upload"] = [401]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    assert upload.status is UploadStatus.failed
    assert staging.count(app_db, workspace.id, person) == ROWS
    kept = archive.of(app_db, upload.id)
    assert kept is not None and kept.wiped_at is None


def answers(app_db: Session, upload: Upload) -> list[tuple[str, int | None, str, int]]:
    rows = app_db.scalars(
        select(ApiCall).where(ApiCall.upload_id == upload.id).order_by(ApiCall.id)
    ).all()
    return [(r.path, r.status, r.response, r.response_bytes) for r in rows]


def test_every_call_a_push_makes_keeps_what_the_pod_answered(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """Every step, every status. A push that failed is the one somebody reads,
    so the step that failed keeps its answer like the ones that worked."""
    fake = FakePod()
    fake.fail["status"] = [401]  # a refusal, not a 404: that one is waited out
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    assert upload.status is UploadStatus.failed
    kept = answers(app_db, upload)
    assert [status for _, status, _, _ in kept] == [200, 200, 401]  # upload, submit, poll
    for path, status, body, size in kept:
        assert body, f"{path} ({status}) kept no answer"
        assert size == len(body)
    assert "5141932" not in kept[0][2]  # each call keeps its own answer, not another's


def test_a_data_set_oracle_has_not_made_readable_yet_is_waited_for(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """The first poll goes out five seconds after the submission Oracle
    accepted. A pod that has not caught up answers 404, and that is a wait:
    failing there says a load failed while the pod is still loading it."""
    fake = FakePod()
    fake.fail["status"] = [404, 404, 404]
    fake.statuses = [LOADED]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    assert upload.status in (UploadStatus.succeeded, UploadStatus.completed_with_errors)
    assert fake.polls >= 1  # it went back for the data set rather than giving up


def test_a_404_that_outlasts_the_wait_says_what_it_probably_is(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """A 404 that is really a refusal has to be said out loud, and "the pod
    answered 404" is what sent somebody to read a worker log. The records
    stay: Oracle may have the file, so nothing is wiped."""
    workspace, _ = ready
    person = app_db.get(CatalogComponent, space.person)
    assert person is not None

    fake = FakePod()
    fake.fail["status"] = [404] * 40
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    assert upload.status is UploadStatus.failed
    assert "Use REST Service - Data Load Data Sets" in upload.error
    assert "it may be loading" in upload.error
    assert str(upload.request_id) in upload.error
    # Oracle was given the file, so the workspace keeps its records.
    assert staging.count(app_db, workspace.id, person) == ROWS


def test_a_finished_load_takes_the_answers_out_with_the_records(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """A load's answers quote the records it loaded, so they go when those do.
    The size stays, so the console can say the answer was here rather than
    show nothing and look broken; the messages and the report are what is
    left of the load."""
    fake = FakePod()
    fake.statuses = [LOADED]
    fake.messages = MESSAGES
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    assert upload.status in (UploadStatus.succeeded, UploadStatus.completed_with_errors)
    kept = answers(app_db, upload)
    assert kept, "the push made calls"
    assert all(body == "" for _, _, body, _ in kept)
    assert all(size > 0 for _, _, _, size in kept)  # there was an answer, and it was taken out
    assert app_db.scalar(select(func.count()).select_from(LoadMessage)) > 0


def test_a_step_the_push_never_reached_does_not_report_counts(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """A push that failed at Import never loaded and never asked for a report.
    Under a greyed-out step, "0 loaded · 0 in error" reads as a load that ran
    and found nothing, and an empty Error report reads as one that exists."""
    fake = FakePod()
    fake.fail["status"] = [401]  # a refusal, not a 404: that one is waited out
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    steps = {step["key"]: step for step in push.snapshot(upload)["steps"]}
    assert steps["import"]["state"] == "failed"
    assert "401" in steps["import"]["detail"]
    assert (steps["load"]["state"], steps["load"]["detail"]) == ("skipped", "Not reached")
    assert (steps["report"]["state"], steps["report"]["detail"]) == ("skipped", "Not reached")


def test_a_pod_that_will_not_say_what_went_wrong_still_finishes_the_load(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """A report is not worth failing a load over, and not worth keeping the
    records for: the file loaded either way."""
    workspace, _ = ready
    person = app_db.get(CatalogComponent, space.person)
    assert person is not None
    fake = FakePod()
    fake.statuses = [LOADED]
    fake.fail["messages"] = [503, 503, 503]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    assert upload.status is UploadStatus.succeeded and upload.error == ""
    kept = archive.of(app_db, upload.id)
    assert kept is not None
    assert "could not be read" in kept.report_error and "tried 3 times" in kept.report_error
    assert kept.report_file_key == ""
    assert kept.wiped_at is not None
    assert staging.count(app_db, workspace.id, person) == 0
    assert push.snapshot(upload, kept)["steps"][-1]["detail"] == kept.report_error


def test_a_report_of_more_than_one_page_is_fetched_whole(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    fake = FakePod()
    fake.statuses = [LOADED]
    fake.messages = [
        {"DatFileName": "Worker.dat", "FileLine": line, "MessageTypeCode": "ERROR"}
        for line in range(2, 2 + hdl.MESSAGE_PAGE + 5)
    ]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()

    kept = archive.of(app_db, upload.id)
    assert kept is not None
    assert kept.report_rows == hdl.MESSAGE_PAGE + 5
    assert fake.message_calls == 2


def test_the_counts_are_read_from_the_fields_oracle_documents(
    app_db: Session, ready: tuple[Workspace, int]
) -> None:
    """A pod answering with Oracle's own field names is read as exactly as one
    answering with the names earlier releases used (LOADED, above)."""
    fake = FakePod()
    fake.statuses = [
        {
            "DataSetStatusCode": "ORA_ERROR",
            "ImportPercentageComplete": 100,
            "LoadPercentageComplete": 100,
            "FileLineImportSuccessCount": 6,
            "ObjectSuccessCount": 4,
            "ObjectLoadErrorCount": 2,
        }
    ]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    assert (upload.imported, upload.loaded, upload.errors) == (6, 4, 2)
    assert upload.status is UploadStatus.completed_with_errors


def test_a_workbook_still_landing_does_not_land_into_the_emptied_table(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
    maker: sessionmaker[Session],
) -> None:
    """A push needs the components in its file landed, not every tab of the
    workbook, so the workbook can still be in the queue when the load
    finishes. The wipe clears the landing, which is what marks a tab as still
    to do, so the loaded component's tab must not be landed again - and the
    tabs of the components that were *not* in the file still must be."""
    workspace, _ = ready
    person = app_db.get(CatalogComponent, space.person)
    assert person is not None
    assignment = app_db.get(CatalogComponent, space.assignment)
    assert assignment is not None
    book = app_db.scalars(
        select(CustomerWorkbook).where(CustomerWorkbook.workspace_id == workspace.id)
    ).one()
    assert book.status == customer_data.QUEUED  # the worker has not run yet

    fake = FakePod()
    fake.statuses = [LOADED]
    upload = started(app_db, ready)
    to_the_end(app_db, upload, fake)
    app_db.expire_all()
    # Assignment was never validated, so it was not in the file and was not
    # loaded; PersonName was both.
    assert [c["name"] for c in app_db.get(DatFile, upload.dat_file_id).components] == ["PersonName"]

    while customer_data.land_one(maker):
        pass
    app_db.expire_all()
    loaded = app_db.get(ComponentProgress, (workspace.id, space.person))
    assert loaded is not None and loaded.landed_rows == 0
    assert "was loaded into the pod" in loaded.land_notes[0]
    assert landed_rows(app_db, workspace.id, space.person) == 0
    assert staging.count(app_db, workspace.id, person) == 0
    # And the tab of the component that was not loaded landed as normal.
    assert landed_rows(app_db, workspace.id, space.assignment) == 1


def test_a_pod_that_loses_its_password_after_the_load_still_finishes(
    app_db: Session,
    ready: tuple[Workspace, int],
    space: Space,  # noqa: F811 (the fixture)
) -> None:
    """The file loaded. A push must not be recorded as failed because nobody
    could ask Oracle about it afterwards."""
    workspace, _ = ready
    person = app_db.get(CatalogComponent, space.person)
    assert person is not None
    fake = FakePod()
    fake.statuses = [LOADED]
    upload = started(app_db, ready)
    for _ in range(10):  # up to the point where the data set has finished
        run(app_db, upload, fake, T0)
        if upload.phase is UploadPhase.report:
            break
    assert upload.phase is UploadPhase.report and upload.status is UploadStatus.in_progress

    secrets.clear(workspace.pod)
    app_db.commit()
    run(app_db, upload, fake, T0)
    app_db.expire_all()

    assert upload.status is UploadStatus.succeeded and upload.error == ""
    kept = archive.of(app_db, upload.id)
    assert kept is not None and kept.report_file_key == ""
    assert "has no password" in kept.report_error
    assert kept.wiped_at is not None and staging.count(app_db, workspace.id, person) == 0
