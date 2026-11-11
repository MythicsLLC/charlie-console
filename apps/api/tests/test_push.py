"""Phase 4.3: pushing a .dat to the pod — settings, the HDL calls, the engine."""

import base64
import io
import json
import zipfile
from typing import Any

import httpx2 as httpx
import pytest

from charlie.config import Settings
from charlie.models import Upload, UploadStatus
from charlie.oracle import hdl
from charlie.oracle.client import HDL_DATASETS, OracleClient

# A prod-shaped environment, so Settings' production guards are satisfied and
# the only thing these tests are reading is the push flag.
PRODUCTION: dict[str, Any] = {
    "env": "prod",
    "auth_mode": "oidc",
    "oidc_issuer": "https://idp.example",
    "oidc_client_id": "charlie",
    "oidc_client_secret": "s3cret",
    "session_secret": "x" * 40,
    "cookie_secure": True,
    "database_url": "postgresql+psycopg://u:p@h:5432/charlie",
    "identity_database_url": "postgresql+psycopg://u:p@h:5432/charlie_identity",
    "sandbox_password": "sandbox-pw-1",
    "pod_secret_keys": "v1:" + base64.b64encode(b"k" * 32).decode(),
}


def configured(env: str, **said: Any) -> Settings:
    """Settings for one environment, with whatever that environment insists
    on so these tests are only reading the push flag. Dev login is refused
    outside local and test, so everything else signs in through the IdP."""
    if env in ("local", "test"):
        return Settings(env=env, **said)
    return Settings(**{**PRODUCTION, "env": env, **said})


def test_pushing_is_on_wherever_nothing_says_otherwise() -> None:
    """The value lives in a `.env` copied from the example once, so anything
    but on left a console unable to do what it was set up for. The ENV it
    runs in does not change what that was: the switch that keeps a live
    instance safe is HDL_PUSH_TO_PRODUCTION, below."""
    for env in ("local", "test", "dev", "staging", "prod"):
        assert configured(env).hdl_push_enabled is True, env


def test_a_server_can_still_say_no() -> None:
    """Off is the one thing a `.env` has to say out loud, and it freezes
    every push on that server."""
    for env in ("local", "test", "dev", "staging", "prod"):
        assert configured(env, hdl_push_enabled=False).hdl_push_enabled is False, env


def test_production_pods_are_never_pushed_to_unless_asked() -> None:
    """The second switch follows nothing: it is the one that writes into a
    live instance."""
    for env in ("local", "test", "dev", "staging", "prod"):
        assert configured(env).hdl_push_to_production is False, env


def test_upload_statuses_read_as_the_console_shows_them() -> None:
    assert Upload.__table__.c.status.default.arg is UploadStatus.queued  # type: ignore[attr-defined]
    assert [s.value for s in UploadStatus] == [
        "Queued",
        "In progress",
        "Succeeded",
        "Completed with errors",
        "Failed",
        "Cancelled",
    ]


# ------------------------------------------------------------- HDL calls


BASE = "https://acme-uat.fa.oraclecloud.com"


class Calls:
    """Records what the HDL functions report for the Logs page."""

    def __init__(self) -> None:
        self.rows: list[tuple[str, str, int | None, str]] = []
        self.answers: list[hdl.Answer | None] = []

    def __call__(
        self,
        method: str,
        path: str,
        status: int | None,
        summary: str,
        ms: int,
        answer: hdl.Answer | None,
    ) -> None:
        self.rows.append((method, path, status, summary))
        self.answers.append(answer)


def pod(handler: Any) -> tuple[OracleClient, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        result: httpx.Response = handler(request)
        return result

    return OracleClient(BASE, "SVC", "pw", transport=httpx.MockTransport(record)), seen


def test_the_zip_holds_the_dat_under_its_name() -> None:
    data = hdl.zip_dat("Worker.dat", b"METADATA|Worker|X\n")
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        assert z.namelist() == ["Worker.dat"]
        assert z.read("Worker.dat") == b"METADATA|Worker|X\n"
    assert hdl.zip_dat("Worker.dat", b"x") == hdl.zip_dat("Worker.dat", b"x")  # stable bytes


@pytest.mark.parametrize("result", ["UCMFA00012345", {"ContentId": "UCMFA00012345"}])
def test_upload_file_returns_the_content_id(result: Any) -> None:
    client, seen = pod(lambda r: httpx.Response(200, json={"result": result}))
    calls = Calls()
    assert hdl.upload_file(client, calls, "Worker.zip", b"PK-zip") == "UCMFA00012345"
    sent = seen[0]
    assert sent.method == "POST" and sent.url.path == f"{HDL_DATASETS}/action/uploadFile"
    assert sent.headers["content-type"] == hdl.ACTION
    body = json.loads(sent.content)
    assert body == {"content": base64.b64encode(b"PK-zip").decode(), "fileName": "Worker.zip"}
    assert calls.rows == [
        ("POST", f"{HDL_DATASETS}/action/uploadFile", 200, "ContentId UCMFA00012345")
    ]
    assert "PK-zip" not in json.dumps(calls.rows)


def test_the_answer_is_kept_whole_beside_the_call() -> None:
    """The summary is this module's reading of the answer. The answer is what
    somebody asking why Oracle said that has to be able to read."""
    payload = {"result": {"ContentId": "UCMFA00012345", "Note": "two of three lines"}}
    client, _ = pod(lambda r: httpx.Response(200, json=payload))
    calls = Calls()
    hdl.upload_file(client, calls, "Worker.zip", b"PK-zip")

    answer = calls.answers[0]
    assert answer is not None
    assert json.loads(answer.text) == payload  # whole, not a reading of it
    assert answer.content_type.startswith("application/json")
    assert answer.size == len(answer.text) and not answer.cut
    # The request is never kept: that body is the customer's .dat in base64.
    assert "PK-zip" not in answer.text


def test_an_answer_that_failed_is_kept_the_same_way() -> None:
    """The one Logs was least use for: a 404 whose summary is "404 from the
    pod" and whose body says which resource the pod could not find."""
    body = {"detail": "No such data set", "o:errorCode": "HRC-1234"}
    client, _ = pod(lambda r: httpx.Response(404, json=body))
    calls = Calls()
    with pytest.raises(hdl.HdlError):
        hdl.data_set_status(client, calls, "5141932")

    assert calls.rows[0][2] == 404
    answer = calls.answers[0]
    assert answer is not None and json.loads(answer.text) == body


def test_an_answer_longer_than_the_limit_keeps_its_head_and_says_so() -> None:
    long = "x" * (hdl.RESPONSE_LIMIT + 500)
    client, _ = pod(lambda r: httpx.Response(200, json={"result": {"ContentId": "A", "x": long}}))
    calls = Calls()
    hdl.upload_file(client, calls, "Worker.zip", b"z")

    answer = calls.answers[0]
    assert answer is not None
    assert len(answer.text) == hdl.RESPONSE_LIMIT
    assert answer.size > hdl.RESPONSE_LIMIT and answer.cut


def test_nothing_came_back_at_all_is_not_an_empty_answer() -> None:
    """A pod that never answered has no body, which is a different thing from
    a body that was empty: the log must not show one as the other."""

    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("no route", request=request)

    client, _ = pod(refuse)
    calls = Calls()
    with pytest.raises(hdl.HdlError):
        hdl.data_set_status(client, calls, "1")
    assert calls.answers == [None]


@pytest.mark.parametrize("result", [300100200300, {"RequestId": "300100200300"}])
def test_create_data_set_submits_import_and_load(result: Any) -> None:
    client, seen = pod(lambda r: httpx.Response(200, json={"result": result}))
    calls = Calls()
    assert hdl.create_data_set(client, calls, "UCMFA1") == "300100200300"
    assert json.loads(seen[0].content) == {"contentId": "UCMFA1", "fileAction": "IMPORT_AND_LOAD"}
    assert calls.rows[0][3] == "RequestId 300100200300 · IMPORT_AND_LOAD"


def test_create_data_set_can_import_without_loading() -> None:
    """The other half of HDL's fileAction. What is asked for goes in the log
    line as well as the body: which of the two a data set was made with is the
    first thing anybody reading it afterwards needs to know."""
    client, seen = pod(lambda r: httpx.Response(200, json={"result": "300100200300"}))
    calls = Calls()
    assert hdl.create_data_set(client, calls, "UCMFA1", "IMPORT_ONLY") == "300100200300"
    assert json.loads(seen[0].content) == {"contentId": "UCMFA1", "fileAction": "IMPORT_ONLY"}
    assert calls.rows[0][3] == "RequestId 300100200300 · IMPORT_ONLY"


def test_loading_an_imported_data_set_sends_no_file() -> None:
    """The second half of an import-only push: the data set's own id, and the
    one thing to do with it. Nothing is uploaded again."""
    client, seen = pod(
        lambda r: httpx.Response(200, json={"result": {"Status": "SUCCESS", "RequestId": "107683"}})
    )
    calls = Calls()
    hdl.submit_load(client, calls, "300100200300")
    assert seen[0].url.path == f"{HDL_DATASETS}/300100200300/action/submit"
    # LOAD, never ROLLBACK: a rollback undoes records already in the
    # application, and that is not what this button is.
    assert json.loads(seen[0].content) == {"fileAction": "LOAD"}
    assert calls.rows[0][:2] == ("POST", f"{HDL_DATASETS}/300100200300/action/submit")
    assert calls.rows[0][3] == "RequestId 300100200300 · LOAD"


def test_a_pod_that_refuses_the_load_says_so() -> None:
    """The refusal carries Oracle's own sentence, as every other call's does."""
    client, _ = pod(lambda r: httpx.Response(403, json={"detail": "no privilege"}))
    calls = Calls()
    with pytest.raises(hdl.HdlError, match="403"):
        hdl.submit_load(client, calls, "300100200300")
    assert "no privilege" in calls.rows[0][3]


def status_of(payload: dict[str, Any]) -> hdl.DataSetStatus:
    client, _ = pod(lambda r: httpx.Response(200, json=payload))
    return hdl.data_set_status(client, Calls(), "300100200300")


def test_status_while_importing() -> None:
    s = status_of(
        {
            "DataSetStatusCode": "ORA_IN_PROGRESS",
            "ImportStatusCode": "ORA_IN_PROGRESS",
            "ImportPercentageComplete": 40,
        }
    )
    assert (s.finished, s.import_percent, s.load_percent) == (False, 40, 0)


def test_status_when_loaded_with_errors() -> None:
    s = status_of(
        {
            "DataSetStatusCode": "ORA_ERROR",
            "ImportStatusCode": "ORA_SUCCESS",
            "LoadStatusCode": "ORA_ERROR",
            "ImportPercentageComplete": 100,
            "LoadPercentageComplete": 100,
            "ImportSuccessCount": 24,
            "LoadSuccessCount": 21,
            "LoadErrorCount": 3,
        }
    )
    assert s.finished and (s.imported, s.loaded, s.errors) == (24, 21, 3)


def test_status_succeeded() -> None:
    s = status_of({"DataSetStatusCode": "ORA_SUCCESS", "LoadSuccessCount": 24})
    assert s.finished and s.loaded == 24 and s.errors == 0


@pytest.mark.parametrize(
    "payload", [{}, {"DataSetStatusCode": "ORA_SOMETHING_NEW"}, {"LoadSuccessCount": "x"}]
)
def test_unknown_status_is_not_success(payload: dict[str, Any]) -> None:
    s = status_of(payload)
    assert not s.finished


@pytest.mark.parametrize(
    ("answer", "retryable"),
    [(503, True), (429, True), (500, True), (401, False), (403, False), (400, False)],
)
def test_errors_say_whether_to_try_again(answer: int, retryable: bool) -> None:
    client, _ = pod(lambda r: httpx.Response(answer, json={"title": "no"}))
    calls = Calls()
    with pytest.raises(hdl.HdlError) as err:
        hdl.upload_file(client, calls, "Worker.zip", b"zip")
    assert err.value.retryable is retryable
    assert calls.rows[0][2] == answer


def test_a_network_failure_is_recorded_without_a_status_and_is_retryable() -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused")

    client, _ = pod(fail)
    calls = Calls()
    with pytest.raises(hdl.HdlError) as err:
        hdl.data_set_status(client, calls, "1")
    assert err.value.retryable is True
    assert calls.rows[0][2] is None


def test_an_answer_without_the_id_is_not_retried() -> None:
    client, _ = pod(lambda r: httpx.Response(200, json={"result": {}}))
    with pytest.raises(hdl.HdlError, match="no ContentId") as err:
        hdl.upload_file(client, Calls(), "Worker.zip", b"zip")
    assert err.value.retryable is False
