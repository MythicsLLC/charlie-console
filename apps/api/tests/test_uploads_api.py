"""Phase 4.3 API: start, watch, cancel uploads; the Logs page's calls."""

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import Settings, get_settings
from charlie.models import AuditEvent, PodEnv, PodStatus, Upload, Workspace
from charlie.services import push, secrets
from charlie.services.secrets import DEV_KEYRING, Keyring
from tests.conftest import Api
from tests.test_dat_api import Space, space, validated  # noqa: F401 (fixtures)
from tests.test_push_engine import IMPORTED, LOADED, PASSWORD, REFUSAL, FakePod

ON = Settings(
    env="test", auth_mode="dev", cookie_secure=False, user_cache_seconds=0, hdl_push_enabled=True
)


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


@pytest.fixture
def settings() -> Settings:
    return ON


@pytest.fixture
def ready(login: Callable[[str], Api], space: Space, app_db: Session) -> dict[str, Any]:  # noqa: F811
    analyst = login("user")
    validated(analyst, space)
    assert analyst.send("POST", space.dat).status_code == 201
    workspace = app_db.get(Workspace, int(space.base.rsplit("/", 1)[1]))
    assert workspace is not None
    pod = workspace.pod
    pod.env, pod.status, pod.service_account = PodEnv.uat, PodStatus.connected, "SVC_HDL"
    secrets.store(app_db, Keyring.parse(DEV_KEYRING), pod, PASSWORD, "admin")
    app_db.commit()
    return {
        "analyst": analyst,
        "body": {"workspaceId": workspace.id, "businessObjectId": space.worker},
        "workspace": workspace,
    }


def run_to_the_end(app_db: Session, upload_id: int, fake: FakePod) -> None:
    upload = app_db.get(Upload, upload_id)
    assert upload is not None
    for _ in range(20):
        push.advance(app_db, ON, upload, fake.connect)
        app_db.commit()
        if upload.finished_at:
            return
        upload.next_poll_at = None


# ------------------------------------------------------------------ tests
def test_an_analyst_pushes_and_watches_it_land(ready: dict[str, Any], app_db: Session) -> None:
    analyst: Api = ready["analyst"]
    made = analyst.send("POST", "/api/uploads", ready["body"])
    assert made.status_code == 201, made.text
    upload = made.json()
    assert upload["status"] == "Queued" and upload["fileName"] == "Worker.dat"
    assert upload["canCancel"] is True
    assert [s["key"] for s in upload["steps"]] == [
        "build",
        "ucm",
        "submit",
        "import",
        "load",
        "report",
    ]

    fake = FakePod()
    fake.statuses = [LOADED]
    run_to_the_end(app_db, upload["id"], fake)
    done = analyst.get(f"/api/uploads/{upload['id']}").json()
    assert done["status"] == "Succeeded" and done["canCancel"] is False
    assert done["contentId"] == "UCMFA00001" and done["requestId"] == "300101"
    assert done["podName"] and done["businessObject"] == "Worker"

    listed = analyst.get(f"/api/uploads?workspaceId={ready['body']['workspaceId']}").json()
    assert [u["id"] for u in listed] == [upload["id"]]
    audit = app_db.scalars(select(AuditEvent).where(AuditEvent.action == "push")).all()
    assert audit and audit[-1].after is not None and audit[-1].after["file"] == "Worker.dat"


def test_an_analyst_imports_without_loading_and_then_loads_it(
    ready: dict[str, Any], app_db: Session
) -> None:
    """The two buttons and the one after them, over the API.

    Import only sends the file and stops; the push comes back saying it may
    still be loaded; loading it is a POST with no body, because the pod
    already has everything it needs.
    """
    analyst: Api = ready["analyst"]
    made = analyst.send("POST", "/api/uploads", {**ready["body"], "fileAction": "IMPORT_ONLY"})
    assert made.status_code == 201, made.text
    assert made.json()["fileAction"] == "IMPORT_ONLY"

    fake = FakePod()
    fake.statuses = [IMPORTED]
    run_to_the_end(app_db, made.json()["id"], fake)
    imported = analyst.get(f"/api/uploads/{made.json()['id']}").json()
    assert imported["status"] == "Succeeded" and imported["canLoad"] is True
    assert imported["counts"]["loaded"] == 0 and imported["phase"] == "Import"
    steps = {s["key"]: s for s in imported["steps"]}
    assert steps["load"]["state"] == "skipped"
    # Nothing was loaded, so nothing was wiped: the archive says so.
    assert imported["archive"] is not None and imported["archive"]["wipedAt"] is None

    loading = analyst.send("POST", f"/api/uploads/{imported['id']}/load")
    assert loading.status_code == 200, loading.text
    assert loading.json()["status"] == "In progress"

    fake.statuses = [LOADED]
    run_to_the_end(app_db, imported["id"], fake)
    loaded = analyst.get(f"/api/uploads/{imported['id']}").json()
    assert loaded["status"] == "Succeeded" and loaded["canLoad"] is False
    assert loaded["counts"]["loaded"] == 2
    # One file, one data set: the same RequestId all the way through.
    assert loaded["requestId"] == imported["requestId"]
    assert (fake.uploads, fake.submits, fake.loads) == (1, 1, 1)
    audit = app_db.scalars(select(AuditEvent).where(AuditEvent.action == "load data set")).all()
    assert audit and audit[-1].after is not None
    assert audit[-1].after["requestId"] == imported["requestId"]


def test_a_push_that_loaded_its_file_cannot_be_asked_to_load_again(
    ready: dict[str, Any], app_db: Session
) -> None:
    analyst: Api = ready["analyst"]
    made = analyst.send("POST", "/api/uploads", ready["body"])
    fake = FakePod()
    fake.statuses = [LOADED]
    run_to_the_end(app_db, made.json()["id"], fake)

    refused = analyst.send("POST", f"/api/uploads/{made.json()['id']}/load")
    assert refused.status_code == 409
    assert "already been asked to load" in refused.json()["detail"]


def test_a_customer_cannot_load_a_data_set(
    ready: dict[str, Any], app_db: Session, login: Callable[[str], Api]
) -> None:
    """Read-only in the console (plan §6), and this is the write that reaches
    their own records."""
    made = ready["analyst"].send(
        "POST", "/api/uploads", {**ready["body"], "fileAction": "IMPORT_ONLY"}
    )
    fake = FakePod()
    fake.statuses = [IMPORTED]
    run_to_the_end(app_db, made.json()["id"], fake)

    refused = login("acme.customer").send("POST", f"/api/uploads/{made.json()['id']}/load")
    assert refused.status_code in (403, 404)
    assert fake.loads == 0


def test_a_gate_is_explained(ready: dict[str, Any], app_db: Session) -> None:
    ready["workspace"].pod.status = PodStatus.unreachable
    app_db.commit()
    refused = ready["analyst"].send("POST", "/api/uploads", ready["body"])
    assert refused.status_code == 409
    assert refused.json()["detail"].startswith("Test ")


def test_pushing_off_is_explained(
    ready: dict[str, Any], app_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ON, "hdl_push_enabled", False)
    refused = ready["analyst"].send("POST", "/api/uploads", ready["body"])
    assert refused.status_code == 409
    assert "turned off on this server" in refused.json()["detail"]


def test_cancel_while_queued_only(ready: dict[str, Any], app_db: Session) -> None:
    analyst: Api = ready["analyst"]
    upload = analyst.send("POST", "/api/uploads", ready["body"]).json()
    cancelled = analyst.send("POST", f"/api/uploads/{upload['id']}/cancel")
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "Cancelled"
    again = analyst.send("POST", f"/api/uploads/{upload['id']}/cancel")
    assert again.status_code == 409


def test_outsiders_see_nothing(ready: dict[str, Any], login: Callable[[str], Api]) -> None:
    upload = ready["analyst"].send("POST", "/api/uploads", ready["body"]).json()
    outsider = login("john.doe")
    assert outsider.get(f"/api/uploads/{upload['id']}").status_code == 404
    assert outsider.get("/api/uploads").json() == []
    assert outsider.send("POST", f"/api/uploads/{upload['id']}/cancel").status_code == 404
    assert outsider.send("POST", "/api/uploads", ready["body"]).status_code == 404
    assert outsider.get("/api/logs").json() == []
    assert login("admin").get(f"/api/uploads/{upload['id']}").status_code == 200


def test_customers_cannot_push(ready: dict[str, Any], login: Callable[[str], Api]) -> None:
    assert login("acme.customer").send("POST", "/api/uploads", ready["body"]).status_code == 403


def test_logs_list_every_call_newest_first_without_secrets(
    ready: dict[str, Any], app_db: Session
) -> None:
    analyst: Api = ready["analyst"]
    upload = analyst.send("POST", "/api/uploads", ready["body"]).json()
    fake = FakePod()
    fake.fail["status"] = [502]
    fake.statuses = [LOADED]
    run_to_the_end(app_db, upload["id"], fake)

    logs = analyst.get("/api/logs").json()
    # The two status polls, the data set's messages, then the two POSTs.
    assert [c["method"] for c in logs] == ["GET", "GET", "GET", "POST", "POST"]
    assert logs[-1]["path"].endswith("/action/uploadFile")
    assert logs[0]["fileName"] == "Worker.dat" and logs[0]["podName"]
    assert logs[0]["uploadId"] == upload["id"] and logs[0]["businessObject"] == "Worker"
    errors = analyst.get("/api/logs?errorsOnly=true").json()
    assert [c["status"] for c in errors] == [502]
    one = analyst.get(f"/api/logs?uploadId={upload['id']}").json()
    assert len(one) == 5
    text = str(logs)
    assert PASSWORD not in text and "METADATA" not in text


def test_the_answer_to_one_call_is_read_a_row_at_a_time(
    ready: dict[str, Any], app_db: Session, login: Callable[[str], Api]
) -> None:
    """The list says there is an answer and how big it is; the answer itself
    is its own request, because a thousand rows carrying a quarter of a
    megabyte each is not a page anybody wants to load."""
    analyst: Api = ready["analyst"]
    upload = analyst.send("POST", "/api/uploads", ready["body"]).json()
    fake = FakePod()
    fake.fail["status"] = [401]  # refused, so it fails there and nothing is wiped
    run_to_the_end(app_db, upload["id"], fake)

    logs = analyst.get("/api/logs").json()
    assert [c["status"] for c in logs] == [401, 200, 200]
    assert all(c["hasResponse"] and c["responseBytes"] > 0 for c in logs)
    assert all("response" not in c for c in logs)  # the body is not in the list
    assert "METADATA" not in str(logs) and PASSWORD not in str(logs)

    refused = logs[0]
    body = analyst.get(f"/api/logs/{refused['id']}/response").json()
    assert REFUSAL in body["text"]  # what the pod actually said, not a reading of it
    assert body["size"] == refused["responseBytes"]
    assert body["contentType"].startswith("application/json")
    assert not body["cut"] and not body["wiped"]

    # The step that worked keeps its answer too: every step, every status.
    first = analyst.get(f"/api/logs/{logs[-1]['id']}/response").json()
    assert "UCMFA" in first["text"]


def test_an_answer_belonging_to_someone_elses_upload_is_not_there(
    ready: dict[str, Any], app_db: Session, login: Callable[[str], Api]
) -> None:
    analyst: Api = ready["analyst"]
    upload = analyst.send("POST", "/api/uploads", ready["body"]).json()
    fake = FakePod()
    fake.fail["status"] = [401]
    run_to_the_end(app_db, upload["id"], fake)
    call_id = analyst.get("/api/logs").json()[0]["id"]

    # 404, not 403: the log cannot be used to find out which uploads exist.
    assert login("john.doe").get(f"/api/logs/{call_id}/response").status_code == 404
    assert login("acme.customer").get(f"/api/logs/{call_id}/response").status_code == 403
    assert login("admin").get(f"/api/logs/{call_id}/response").status_code == 200


def test_the_gate_can_be_asked_without_starting_anything(
    ready: dict[str, Any], app_db: Session, monkeypatch: pytest.MonkeyPatch
) -> None:
    analyst: Api = ready["analyst"]
    query = "/api/uploads/gate?workspaceId={workspaceId}&businessObjectId={businessObjectId}"
    path = query.format(**ready["body"])
    assert analyst.get(path).json() == {"blockedReason": None}
    monkeypatch.setattr(ON, "hdl_push_enabled", False)
    reason = analyst.get(path).json()["blockedReason"]
    assert "turned off on this server" in reason
    assert app_db.scalars(select(Upload)).all() == []


# -------------------------------------------- what the load kept, and its files
def test_the_three_files_a_load_kept_are_offered_and_downloadable(
    ready: dict[str, Any], app_db: Session
) -> None:
    analyst: Api = ready["analyst"]
    upload = analyst.send("POST", "/api/uploads", ready["body"]).json()
    # Named from the moment it is queued: the workbook and the file going out.
    opened = upload["archive"]
    assert [part["kind"] for part in opened["parts"]] == ["source", "dat", "report"]
    assert [part["available"] for part in opened["parts"]] == [True, True, False]
    assert opened["wipedAt"] is None

    fake = FakePod()
    fake.statuses = [LOADED]
    fake.messages = [
        {
            "DatFileName": "Worker.dat",
            "FileLine": 2,
            "MessageTypeCode": "ERROR",
            "MessageText": "No legal employer exists for the date supplied.",
        }
    ]
    run_to_the_end(app_db, upload["id"], fake)

    done = analyst.get(f"/api/uploads/{upload['id']}").json()
    assert [s["key"] for s in done["steps"]][-1] == "report"
    archived = done["archive"]
    assert all(part["available"] for part in archived["parts"])
    assert archived["wipedAt"] is not None and archived["wipedRows"] > 0
    report = next(part for part in archived["parts"] if part["kind"] == "report")
    assert report["detail"] == "1 error"

    for kind, head in (("source", b"PK"), ("dat", b"METADATA"), ("report", b"PK")):
        got = analyst.client.get(f"/api/uploads/{upload['id']}/archive/{kind}")
        assert got.status_code == 200, kind
        assert got.content.startswith(head), kind
        assert "attachment" in got.headers["content-disposition"]


def _loaded_with_messages(
    ready: dict[str, Any], app_db: Session, messages: list[dict[str, Any]]
) -> int:
    upload = ready["analyst"].send("POST", "/api/uploads", ready["body"]).json()
    fake = FakePod()
    fake.statuses = [LOADED]
    fake.messages = messages
    run_to_the_end(app_db, upload["id"], fake)
    return int(upload["id"])


def _message(line: int, kind: str, text: str) -> dict[str, Any]:
    return {
        "DatFileName": "Worker.dat",
        "BusinessObjectDiscriminator": "Worker",
        "FileLine": line,
        "ConcatenatedUserKey": f"1000{line:02d}",
        "MessageTypeCode": kind,
        "MessageText": text,
    }


def test_what_oracle_said_is_readable_without_opening_the_workbook(
    ready: dict[str, Any], app_db: Session
) -> None:
    analyst: Api = ready["analyst"]
    said = [
        _message(2, "ERROR", "No legal employer exists for the date supplied."),
        _message(3, "WARNING", "A name of this type already exists; it was replaced."),
        _message(4, "INFORMATION", "Loaded."),
    ]
    upload_id = _loaded_with_messages(ready, app_db, said)

    got = analyst.get(f"/api/uploads/{upload_id}/messages").json()
    assert (got["total"], got["errors"], got["warnings"]) == (3, 1, 1)
    assert got["truncated"] is False and got["offset"] == 0
    assert [(m["line"], m["severity"], m["kind"]) for m in got["items"]] == [
        (2, "error", "ERROR"),
        (3, "warning", "WARNING"),
        (4, "info", "INFORMATION"),
    ]
    first = got["items"][0]
    assert first["userKey"] == "100002" and first["businessObject"] == "Worker"
    assert first["text"] == "No legal employer exists for the date supplied."


def test_the_messages_filter_to_the_errors_without_moving_the_totals(
    ready: dict[str, Any], app_db: Session
) -> None:
    """The heading counts the load, not the page: a reader filtering down to
    the errors is still told how many of each there were."""
    analyst: Api = ready["analyst"]
    upload_id = _loaded_with_messages(
        ready,
        app_db,
        [
            _message(2, "ERROR", "Bad."),
            _message(3, "WARNING", "Odd."),
            _message(4, "ERROR", "Bad."),
        ],
    )

    got = analyst.get(f"/api/uploads/{upload_id}/messages?errorsOnly=true").json()
    assert [m["line"] for m in got["items"]] == [2, 4]
    assert (got["total"], got["errors"], got["warnings"]) == (3, 2, 1)


def test_the_messages_come_back_a_page_at_a_time(ready: dict[str, Any], app_db: Session) -> None:
    analyst: Api = ready["analyst"]
    upload_id = _loaded_with_messages(
        ready, app_db, [_message(line, "ERROR", f"Bad {line}.") for line in range(2, 8)]
    )

    page = analyst.get(f"/api/uploads/{upload_id}/messages?offset=2&limit=3").json()
    assert [m["line"] for m in page["items"]] == [4, 5, 6]
    assert page["total"] == 6 and page["offset"] == 2


def test_a_load_nobody_can_see_says_nothing_about_what_oracle_said(
    ready: dict[str, Any], app_db: Session, login: Callable[[str], Api]
) -> None:
    """A message carries the customer's own key, so it goes no further than
    the archived files do."""
    upload_id = _loaded_with_messages(ready, app_db, [_message(2, "ERROR", "Bad.")])
    assert login("john.doe").client.get(f"/api/uploads/{upload_id}/messages").status_code == 404
    assert (
        login("acme.customer").client.get(f"/api/uploads/{upload_id}/messages").status_code == 403
    )


def test_a_load_from_before_the_messages_were_kept_has_none(
    ready: dict[str, Any], app_db: Session
) -> None:
    """Not an error: the workbook is still there, and the console says so
    rather than showing an empty table as if Oracle had been silent."""
    analyst: Api = ready["analyst"]
    upload = analyst.send("POST", "/api/uploads", ready["body"]).json()
    got = analyst.get(f"/api/uploads/{upload['id']}/messages").json()
    assert got["items"] == [] and got["total"] == 0


def test_an_archived_file_that_is_not_there_is_not_offered(
    ready: dict[str, Any], app_db: Session
) -> None:
    analyst: Api = ready["analyst"]
    upload = analyst.send("POST", "/api/uploads", ready["body"]).json()
    # The report only exists once the load has finished.
    assert analyst.client.get(f"/api/uploads/{upload['id']}/archive/report").status_code == 404
    assert analyst.client.get(f"/api/uploads/{upload['id']}/archive/nonsense").status_code == 404


def test_outsiders_cannot_download_what_a_load_kept(
    ready: dict[str, Any], login: Callable[[str], Api]
) -> None:
    upload = ready["analyst"].send("POST", "/api/uploads", ready["body"]).json()
    outsider = login("john.doe")
    assert outsider.client.get(f"/api/uploads/{upload['id']}/archive/dat").status_code == 404
    customer = login("acme.customer")
    assert customer.client.get(f"/api/uploads/{upload['id']}/archive/dat").status_code == 403


def test_a_customer_is_not_offered_what_it_cannot_download(
    ready: dict[str, Any], login: Callable[[str], Api], app_db: Session
) -> None:
    """The console shows nothing the API would then refuse (plan §6)."""
    upload = ready["analyst"].send("POST", "/api/uploads", ready["body"]).json()
    customer = login("acme.customer")
    seen = customer.get(f"/api/uploads/{upload['id']}")
    assert seen.status_code == 200 and seen.json()["archive"] is None
