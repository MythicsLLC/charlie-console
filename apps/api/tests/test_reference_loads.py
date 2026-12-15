"""Reports run in the worker, in batches (Phase 4.4).

A lookups or mandatory-fields report takes ten to fifteen minutes, so the
request only queues a batch and the worker runs it. What these tests hold to:
the two categories are asked for together and land stamped with one moment,
a batch resumes rather than repeating itself, and a report that fails is
shown as failed without taking the rest of the batch with it.
"""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx2 as httpx
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session, sessionmaker

from charlie import workers
from charlie.config import Settings
from charlie.models import (
    ItemStatus,
    LoadStatus,
    PodReferenceData,
    ReferenceLoad,
    ReferenceLoadItem,
)
from charlie.oracle.client import OracleClient
from charlie.services import reference_loads, reports
from tests.conftest import Api
from tests.test_journey import Ctx
from tests.test_reports import (  # noqa: F401 (fixtures)
    FAULT,
    FakeBip,
    ctx,
    envelope,
    files_dir,
    xlsx_bytes,
)

T0 = datetime(2026, 10, 1, 9, 0, tzinfo=UTC)
LOOKUP = xlsx_bytes(["LEGISLATION_CODE", "NAME"], [["GB", "United Kingdom"]])
MANDATORY = xlsx_bytes(["ATTRIBUTE", "REQUIRED"], [["PersonNumber", "Y"], ["LastName", "Y"]])


class Pod:
    """A pod that answers every report, and remembers how it was dialled.

    Answers are scripted per catalog path, so a batch's reports can succeed
    and fail independently - which is the whole point of the batch.
    """

    def __init__(self, answers: dict[str, str]) -> None:
        self.answers = answers
        self.status: dict[str, int] = {}
        self.ran: list[str] = []
        self.read_seconds: list[float] = []
        self.before_each: Callable[[str], None] | None = None

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = request.content.decode()
        path = next((p for p in self.answers if f">{p}<" in body), "")
        self.ran.append(path)
        if self.before_each:
            self.before_each(path)
        return httpx.Response(
            self.status.get(path, 200),
            text=self.answers.get(path, FAULT),
            headers={"Content-Type": "text/xml; charset=UTF-8"},
        )

    def dial(self, run: reports.RunRequest, read_seconds: float) -> OracleClient:
        self.read_seconds.append(read_seconds)
        return OracleClient(
            run.base_url,
            run.username,
            run.password,
            transport=httpx.MockTransport(self),
            read_seconds=read_seconds,
        )


@pytest.fixture
def maker(app_db: Session) -> sessionmaker[Session]:
    return sessionmaker(bind=app_db.get_bind(), expire_on_commit=False)


def tick(
    maker: sessionmaker[Session],
    pod: Pod,
    settings: Settings | None = None,
    now: datetime | None = None,
) -> int:
    """One pass of the report queue: one report run, as the worker does it."""
    return workers.reports_once(maker, settings or Settings(env="test"), pod.dial, now)


def drain(maker: sessionmaker[Session], pod: Pod, limit: int = 20) -> None:
    for _ in range(limit):
        if not tick(maker, pod):
            return
    raise AssertionError("the queue never emptied")


def add_report(admin: Api, name: str, path: str, category: str, table: str) -> dict[str, Any]:
    made = admin.send(
        "POST",
        "/api/reports",
        {"name": name, "catalogPath": path, "category": category, "tableName": table},
    )
    assert made.status_code == 201, made.text
    return dict(made.json())


@pytest.fixture
def library(login: Callable[[str], Api]) -> dict[str, dict[str, Any]]:
    """One lookup report and one mandatory-fields report: the pair the batch
    exists to keep in step.

    Both are then given to every pod. A report in the library is not yet a
    report any pod runs - the pod is given the ones it loads from, and a
    batch is bounded by that - so adding them to the library alone would
    leave every pod here with nothing to run. This is the admin's second
    step, done once for all of these tests.
    """
    admin = login("admin")
    made = {
        "lookup": add_report(
            admin, "Legislations", "/Custom/Charlie/Legislations.xdo", "lookup", "ref_legislation"
        ),
        "mandatory": add_report(
            admin, "Mandatory fields", "/Custom/Charlie/Mandatory.xdo", "mandatory", "rpt_mandatory"
        ),
    }
    ids = [r["id"] for r in made.values()]
    for pod in admin.get("/api/pods").json():
        given = admin.send("PATCH", f"/api/pods/{pod['id']}", {"reportIds": ids})
        assert given.status_code == 200, given.text
    return made


def answering() -> Pod:
    return Pod(
        {
            "/Custom/Charlie/Legislations.xdo": envelope(LOOKUP),
            "/Custom/Charlie/Mandatory.xdo": envelope(MANDATORY),
        }
    )


# ------------------------------------------------- the two land in step
def test_lookups_and_mandatory_fields_load_as_one_batch_stamped_one_moment(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    app_db: Session,
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    """The point of the batch. Both categories are asked for in one go, they
    finish minutes apart, and both tables carry the same `batchAt` - so the
    pod's reference data is one load taken together, not two afternoons."""
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()

    queued = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {})
    assert queued.status_code == 202, queued.text
    assert queued.json()["total"] == 2 and queued.json()["done"] == 0
    # Lookups first, so the quick tiles fill while the long one is running.
    assert [i["category"] for i in queued.json()["items"]] == ["lookup", "mandatory"]

    assert tick(maker, pod) == 1  # one report per pass, not both
    midway = admin.get(f"/api/pods/{pod_id}/reference/loads/{queued.json()['id']}").json()
    assert midway["status"] == "In progress" and (midway["done"], midway["total"]) == (1, 2)

    drain(maker, pod)
    done = admin.get(f"/api/pods/{pod_id}/reference/loads/{queued.json()['id']}").json()
    assert done["status"] == "Succeeded" and done["finished"] is True
    assert (done["done"], done["total"], done["rows"]) == (2, 2, 3)

    listed = admin.get(f"/api/pods/{pod_id}/reference").json()
    assert sorted(r["table"] for r in listed) == ["ref_legislation", "rpt_mandatory"]
    stamps = {r["batchAt"] for r in listed}
    assert len(stamps) == 1 and stamps != {None}, listed
    assert {r["loadId"] for r in listed} == {queued.json()["id"]}


def test_a_batch_runs_the_report_with_the_long_timeout_and_nothing_else_does(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    """Fifteen minutes is for running a report. Browsing the catalog keeps
    the short interactive timeout, or a mistyped endpoint would hang."""
    admin = login("admin")
    pod = answering()
    admin.send("POST", f"/api/pods/{ctx.workspace['podId']}/reference/loads", {})
    drain(maker, pod)

    assert pod.read_seconds == [900.0, 900.0]
    assert OracleClient("https://pod.example.com", "u", "p").read_seconds == 30


def test_the_timeout_is_configurable_within_ten_to_fifteen_minutes() -> None:
    assert Settings(env="test").report_timeout_seconds == 900.0
    assert Settings(env="test", report_timeout_seconds=600).report_timeout_seconds == 600.0
    with pytest.raises(ValueError, match="less than or equal to 3600"):
        Settings(env="test", report_timeout_seconds=7_200)


# --------------------------------------------------- failure, one by one
def test_one_failing_report_does_not_take_the_batch_with_it(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()
    pod.answers["/Custom/Charlie/Mandatory.xdo"] = FAULT
    pod.status["/Custom/Charlie/Mandatory.xdo"] = 500

    load = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {}).json()
    drain(maker, pod)

    done = admin.get(f"/api/pods/{pod_id}/reference/loads/{load['id']}").json()
    assert done["status"] == "Completed with errors"
    by_name = {i["reportName"]: i for i in done["items"]}
    assert by_name["Legislations"]["status"] == "Succeeded"
    assert by_name["Mandatory fields"]["status"] == "Failed"
    assert "Report not found" in by_name["Mandatory fields"]["error"]
    # The one that worked is kept: a half-failed batch is not thrown away.
    assert [r["table"] for r in admin.get(f"/api/pods/{pod_id}/reference").json()] == [
        "ref_legislation"
    ]


def test_retry_runs_only_the_reports_that_failed(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    """A batch is retried as a unit without paying for the fifteen minutes
    that already worked."""
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()
    pod.answers["/Custom/Charlie/Mandatory.xdo"] = FAULT
    pod.status["/Custom/Charlie/Mandatory.xdo"] = 500
    load = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {}).json()
    drain(maker, pod)
    assert pod.ran == ["/Custom/Charlie/Legislations.xdo", "/Custom/Charlie/Mandatory.xdo"]

    pod.answers["/Custom/Charlie/Mandatory.xdo"] = envelope(MANDATORY)
    pod.status.clear()
    again = admin.send("POST", f"/api/pods/{pod_id}/reference/loads/{load['id']}/retry")
    assert again.status_code == 200, again.text
    drain(maker, pod)

    assert pod.ran[2:] == ["/Custom/Charlie/Mandatory.xdo"]  # the good one is not re-run
    done = admin.get(f"/api/pods/{pod_id}/reference/loads/{load['id']}").json()
    assert done["status"] == "Succeeded" and done["done"] == 2
    assert len(admin.get(f"/api/pods/{pod_id}/reference").json()) == 2


def test_retrying_a_batch_that_worked_is_refused(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()
    load = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {}).json()
    drain(maker, pod)

    refused = admin.send("POST", f"/api/pods/{pod_id}/reference/loads/{load['id']}/retry")
    assert refused.status_code == 409 and "nothing to retry" in refused.json()["detail"]


# ------------------------------------------------- restarts and leases
def test_a_restarted_worker_resumes_rather_than_running_the_finished_ones_again(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    """Each report is committed before the next starts, so fifteen minutes of
    work is never thrown away by a deploy."""
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()
    admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {})

    tick(maker, pod)  # the first report finishes, then "the worker is killed"
    assert pod.ran == ["/Custom/Charlie/Legislations.xdo"]

    drain(maker, pod)  # a fresh worker picks the batch back up
    assert pod.ran == ["/Custom/Charlie/Legislations.xdo", "/Custom/Charlie/Mandatory.xdo"]


def test_a_report_abandoned_mid_run_is_put_back_once_then_shown_as_failed(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    app_db: Session,
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    """A worker killed while a report was in flight leaves it Running. The
    next worker may only take it on once the lease has expired, and a report
    that keeps killing its worker is shown rather than spun on."""
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()
    load = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {}).json()

    lease = timedelta(seconds=900) + reference_loads.GRACE
    # As a killed worker leaves it: one report claimed and started, the batch
    # leased until that report's own deadline has passed.
    with maker() as db:
        row = db.get(ReferenceLoad, load["id"])
        assert row is not None
        row.status, row.next_poll_at = LoadStatus.in_progress, T0 + lease
        first = row.items[0]
        first.status, first.started_at = ItemStatus.running, T0
        db.commit()

    # Inside the lease nothing touches the batch: that report may really
    # still be running on the pod, and running it twice would be worse.
    assert tick(maker, pod, now=T0 + timedelta(minutes=5)) == 0
    assert pod.ran == []

    past_lease = T0 + lease + timedelta(seconds=1)
    assert tick(maker, pod, now=past_lease) == 1  # put back, and run
    assert pod.ran == ["/Custom/Charlie/Legislations.xdo"]

    # A second abandonment gives up on it rather than looping for ever.
    with maker() as db:
        row = db.get(ReferenceLoad, load["id"])
        assert row is not None
        stuck = row.items[1]
        stuck.status, stuck.started_at = ItemStatus.running, T0
        row.next_poll_at = T0
        db.commit()
    tick(maker, pod, now=past_lease)

    done = admin.get(f"/api/pods/{pod_id}/reference/loads/{load['id']}").json()
    failed = next(i for i in done["items"] if i["reportName"] == "Mandatory fields")
    assert failed["status"] == "Failed" and "Charlie stopped" in failed["error"]
    assert done["status"] == "Completed with errors" and done["finished"] is True


def test_two_batches_for_one_pod_at_once_are_refused(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    library: dict[str, dict[str, Any]],
) -> None:
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    assert admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {}).status_code == 202

    second = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {})
    assert second.status_code == 409 and "already loading" in second.json()["detail"]


def test_cancelling_stops_what_has_not_started(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()
    load = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {}).json()
    tick(maker, pod)  # the lookup report is done

    stopped = admin.send("POST", f"/api/pods/{pod_id}/reference/loads/{load['id']}/cancel")
    assert stopped.status_code == 200, stopped.text
    assert tick(maker, pod) == 0  # nothing else is started
    assert pod.ran == ["/Custom/Charlie/Legislations.xdo"]

    done = admin.get(f"/api/pods/{pod_id}/reference/loads/{load['id']}").json()
    assert done["finished"] is True
    assert [i["status"] for i in done["items"]] == ["Succeeded", "Cancelled"]
    # A cancelled batch may be picked up where it was left.
    assert (
        admin.send("POST", f"/api/pods/{pod_id}/reference/loads/{load['id']}/retry").status_code
        == 200
    )


def test_a_pod_that_loses_its_password_mid_batch_fails_the_rest_plainly(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    app_db: Session,
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()
    load = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {}).json()
    tick(maker, pod)

    assert admin.send("DELETE", f"/api/pods/{pod_id}/secret").status_code == 200
    drain(maker, pod)

    done = admin.get(f"/api/pods/{pod_id}/reference/loads/{load['id']}").json()
    assert done["status"] == "Completed with errors"
    stopped = next(i for i in done["items"] if i["reportName"] == "Mandatory fields")
    assert stopped["status"] == "Failed" and "service account and password" in stopped["error"]


# --------------------------------------------------------- the endpoints
def test_the_latest_batch_is_what_the_pod_page_shows(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    assert admin.get(f"/api/pods/{pod_id}/reference/loads/latest").json() is None

    pod = answering()
    load = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {}).json()
    drain(maker, pod)

    latest = admin.get(f"/api/pods/{pod_id}/reference/loads/latest").json()
    assert latest["id"] == load["id"] and latest["status"] == "Succeeded"


def test_a_batch_can_name_the_reports_to_run(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()

    load = admin.send(
        "POST", f"/api/pods/{pod_id}/reference/loads", {"reportIds": [library["lookup"]["id"]]}
    ).json()
    assert load["total"] == 1
    drain(maker, pod)
    assert pod.ran == ["/Custom/Charlie/Legislations.xdo"]

    missing = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {"reportIds": [9_999]})
    assert missing.status_code == 404 and "No such report" in missing.json()["detail"]


def test_a_batch_with_no_reports_says_so(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
) -> None:
    admin = login("admin")
    empty = admin.send("POST", f"/api/pods/{ctx.workspace['podId']}/reference/loads", {})
    assert empty.status_code == 409 and "no reports to load" in empty.json()["detail"]


def test_another_pods_batch_is_not_readable_through_this_one(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    library: dict[str, dict[str, Any]],
) -> None:
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    load = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {}).json()
    made = admin.send(
        "POST",
        "/api/pods",
        {
            "name": "OTHER",
            "customer": "Other",
            "env": "Test",
            "baseUrl": "https://other.example.com",
            "serviceAccount": "SVC",
        },
    )
    assert made.status_code == 201, made.text

    missing = admin.get(f"/api/pods/{made.json()['id']}/reference/loads/{load['id']}")
    assert missing.status_code == 404


def test_an_analyst_without_the_pod_cannot_start_a_batch(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    library: dict[str, dict[str, Any]],
) -> None:
    analyst = login("user")
    refused = analyst.send("POST", "/api/pods/9999/reference/loads", {})
    assert refused.status_code == 404


# ------------------------------------------------------ the rows written
def test_the_rows_a_batch_wrote_carry_the_batch_and_its_moment(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    app_db: Session,
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()
    load = admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {}).json()
    drain(maker, pod)

    app_db.expire_all()
    rows = list(app_db.scalars(select(PodReferenceData).where(PodReferenceData.pod_id == pod_id)))
    assert len(rows) == 2
    assert {r.load_id for r in rows} == {load["id"]}
    assert len({r.batch_at for r in rows}) == 1
    # Each report still records when it itself finished.
    assert all(r.loaded_at is not None for r in rows)
    items = list(
        app_db.scalars(select(ReferenceLoadItem).where(ReferenceLoadItem.load_id == load["id"]))
    )
    assert sorted(i.rows for i in items) == [1, 2]


# ------------------------------- throwing one pod's copy of a table away
def test_deleting_a_pods_reference_data_leaves_the_report_and_the_other_tables(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    """What the chooser's Delete does: the rows this pod holds from one
    report go, the report stays in the library, and the pod's other tables
    are untouched. Loading it again brings the rows back."""
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    pod = answering()
    admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {})
    drain(maker, pod)
    assert sorted(r["table"] for r in admin.get(f"/api/pods/{pod_id}/reference").json()) == [
        "ref_legislation",
        "rpt_mandatory",
    ]

    gone = admin.send("DELETE", f"/api/pods/{pod_id}/reference/{library['lookup']['id']}")
    assert gone.status_code == 204, gone.text
    assert [r["table"] for r in admin.get(f"/api/pods/{pod_id}/reference").json()] == [
        "rpt_mandatory"
    ]
    # The library is untouched, so the report can simply be loaded again.
    assert [r["name"] for r in admin.get("/api/reports").json()] == [
        "Legislations",
        "Mandatory fields",
    ]
    admin.send("POST", f"/api/pods/{pod_id}/reference/{library['lookup']['id']}")
    drain(maker, pod)
    assert sorted(r["table"] for r in admin.get(f"/api/pods/{pod_id}/reference").json()) == [
        "ref_legislation",
        "rpt_mandatory",
    ]


def test_deleting_reference_data_the_pod_does_not_hold_says_so(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    library: dict[str, dict[str, Any]],
) -> None:
    admin = login("admin")
    pod_id = ctx.workspace["podId"]
    refused = admin.send("DELETE", f"/api/pods/{pod_id}/reference/{library['lookup']['id']}")
    assert refused.status_code == 404
    assert "holds nothing from Legislations" in refused.text


def test_only_an_administrator_deletes_a_pods_reference_data(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811
    maker: sessionmaker[Session],
    library: dict[str, dict[str, Any]],
) -> None:
    """An analyst allowed to load may replace the rows; throwing them away
    and leaving the pod with none is the administrator's."""
    admin, analyst = login("admin"), login("user")
    pod_id = ctx.workspace["podId"]
    pod = answering()
    admin.send("POST", f"/api/pods/{pod_id}/reference/loads", {})
    drain(maker, pod)

    refused = analyst.send("DELETE", f"/api/pods/{pod_id}/reference/{library['lookup']['id']}")
    assert refused.status_code == 403, refused.text
    assert len(admin.get(f"/api/pods/{pod_id}/reference").json()) == 2
