"""The handshake against a real Oracle HCM pod. Opt-in, never in CI:

    ORACLE_TEST_POD_URL=https://<pod>.fa.<region>.oraclecloud.com \
    ORACLE_TEST_POD_USER=<service account> \
    ORACLE_TEST_POD_PASSWORD=<password> \
    uv run pytest -m live_pod --no-cov

The password is read from the environment only; nothing is recorded.

Pushing a file really loads data into the pod, so that test needs two more
deliberate opt-ins: ORACLE_TEST_POD_ALLOW_LOAD=1 and ORACLE_TEST_POD_DAT, the
path of a .dat you chose for that pod. It never makes up data to load.

That one test walks the whole push the worker walks - upload, submit, poll,
and then Oracle's messages for the data set, which is what a finished load
keeps as its error report. The messages are read here and nowhere else
against a real pod: every other test answers them from a fake.
"""

import os
import time
from pathlib import Path

import pytest

from charlie.models import PodStatus
from charlie.oracle import hdl
from charlie.oracle.client import OracleClient, handshake
from charlie.services import error_report

pytestmark = pytest.mark.live_pod

NAMES = ("ORACLE_TEST_POD_URL", "ORACLE_TEST_POD_USER", "ORACLE_TEST_POD_PASSWORD")


@pytest.fixture
def pod() -> tuple[str, str, str]:
    values = tuple(os.environ.get(name, "") for name in NAMES)
    if not all(values):
        pytest.skip("set " + ", ".join(NAMES) + " to run against a live pod")
    return values  # type: ignore[return-value]


def test_the_live_pod_accepts_the_service_account(pod: tuple[str, str, str]) -> None:
    url, user, password = pod
    with OracleClient(url, user, password) as client:
        result = handshake(client)
    assert result.status is PodStatus.connected, result.detail


def test_the_live_pod_rejects_a_wrong_password(pod: tuple[str, str, str]) -> None:
    url, user, _ = pod
    with OracleClient(url, user, "certainly-not-the-password") as client:
        result = handshake(client)
    assert result.status is PodStatus.rejected, result.detail


def test_the_live_pod_loads_a_chosen_file(pod: tuple[str, str, str]) -> None:
    if os.environ.get("ORACLE_TEST_POD_ALLOW_LOAD") != "1" or not os.environ.get(
        "ORACLE_TEST_POD_DAT"
    ):
        pytest.skip("set ORACLE_TEST_POD_ALLOW_LOAD=1 and ORACLE_TEST_POD_DAT to push a file")
    url, user, password = pod
    dat = Path(os.environ["ORACLE_TEST_POD_DAT"])
    calls: list[tuple[str, str, int | None, str]] = []

    def record(
        method: str,
        path: str,
        status: int | None,
        summary: str,
        ms: int,
        answer: hdl.Answer | None,
    ) -> None:
        calls.append((method, path, status, summary))
        print(method, path, status, summary)  # shown with pytest -s
        if answer:  # the whole of what the pod said, for a live run read by eye
            print(f"    {answer.size} bytes of {answer.content_type or 'unknown type'}")
            print(f"    {answer.text}")

    with OracleClient(url, user, password) as client:
        zipped = hdl.zip_dat(dat.name, dat.read_bytes())
        content_id = hdl.upload_file(client, record, dat.stem + ".zip", zipped)
        request_id = hdl.create_data_set(client, record, content_id)
        deadline = time.monotonic() + 15 * 60
        status = hdl.data_set_status(client, record, request_id)
        while not status.finished and time.monotonic() < deadline:
            time.sleep(10)
            status = hdl.data_set_status(client, record, request_id)
        assert status.finished, f"still {status.code} after 15 minutes (RequestId {request_id})"
        assert status.loaded + status.errors > 0, status
        # What the push does last, and the step a fake can only pretend at:
        # the pod's own account of the file, read the way the report is
        # built from it. A clean load answers with no messages at all, which
        # is a report saying so - not a failure.
        messages, truncated = hdl.data_set_messages(client, record, request_id)

    assert len(messages) >= status.errors, (
        f"Oracle reported {status.errors} record(s) in error but returned "
        f"{len(messages)} message(s) for RequestId {request_id}"
    )
    report = error_report.build(
        messages, business_object=dat.stem, request_id=request_id, truncated=truncated
    )
    assert report.rows == len(messages)
    assert report.data[:2] == b"PK", "the error report did not come out as a workbook"
    # Shown with pytest -s, so a run against a real pod says what it found.
    name = error_report.file_name(dat.stem, request_id)
    print(
        f"{report.rows} message(s), {report.errors} error(s), "
        f"{report.warnings} warning(s) -> {name}"
    )
