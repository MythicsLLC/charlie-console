"""Phase 4.4: BI Publisher reports fill their tables, and Validate runs the
rules that read them. A report's columns are whatever it returns, so each
report has a table of its own; one pointed at a built-in reference table
fills that instead. The pod answers through httpx2.MockTransport with
recorded SOAP shapes."""

import base64
import io
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx2 as httpx
import pytest
from openpyxl import Workbook
from sqlalchemy.orm import Session, sessionmaker

from charlie import workers
from charlie.config import Settings, get_settings
from charlie.models import Pod, PodEnv, PodReferenceData, PodStatus, Report, ReportCategory
from charlie.oracle.client import OracleClient
from charlie.services import reports, secrets
from charlie.services.rule_schema import ATTRIBUTE_LOOKUPS, REFERENCE_TABLES
from charlie.services.secrets import DEV_KEYRING, Keyring
from tests.conftest import Api
from tests.test_journey import PERSON_ROWS, Ctx
from tests.test_runs import transformed

PASSWORD = "Bip-Pässword"
LEGISLATION = next(t for _, t in REFERENCE_TABLES if t.name == "ref_legislation")
XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@pytest.fixture(autouse=True)
def files_dir(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setenv("FILES_DIR", str(tmp_path / "files"))
    get_settings.cache_clear()
    yield tmp_path / "files"
    get_settings.cache_clear()


def xlsx_bytes(headers: list[str], rows: list[list[Any]]) -> bytes:
    workbook = Workbook()
    sheet = workbook.active
    sheet.append(headers)
    for row in rows:
        sheet.append(row)
    output = io.BytesIO()
    workbook.save(output)
    return output.getvalue()


def envelope(data: bytes, content_type: str = XLSX_CONTENT_TYPE) -> str:
    encoded = base64.b64encode(data).decode()
    return (
        '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/">'
        '<env:Body><ns2:runReportResponse xmlns:ns2="http://xmlns.oracle.com/oxp/service/v2">'
        "<ns2:runReportReturn><ns2:reportBytes>" + encoded + "</ns2:reportBytes>"
        f"<ns2:reportContentType>{content_type}</ns2:reportContentType>"
        "</ns2:runReportReturn></ns2:runReportResponse></env:Body></env:Envelope>"
    )


FAULT = (
    '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body>'
    "<env:Fault><faultcode>env:Server</faultcode>"
    "<faultstring>oracle.xdo.webservice.exception.OperationFailedException: "
    "PublicReportService::executeReport failure: Report not found</faultstring>"
    "</env:Fault></env:Body></env:Envelope>"
)


class FakeBip:
    def __init__(self, answer: str, status: int = 200) -> None:
        self.answer, self.status = answer, status
        self.bodies: list[bytes] = []
        self.headers: list[httpx.Headers] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.bodies.append(request.content)
        self.headers.append(request.headers)
        return httpx.Response(
            self.status, text=self.answer, headers={"Content-Type": "text/xml; charset=UTF-8"}
        )

    def connect(self, pod: Pod, password: str) -> OracleClient:
        return OracleClient(
            pod.base_url, pod.service_account, password, transport=httpx.MockTransport(self)
        )

    def dial(self, run: reports.RunRequest, read_seconds: float) -> OracleClient:
        """How the worker opens a client for a report run."""
        return OracleClient(
            run.base_url,
            run.username,
            run.password,
            transport=httpx.MockTransport(self),
            read_seconds=read_seconds,
        )


# Reports run in the worker, not in the request (ADR 0008): one takes ten to
# fifteen minutes. These three do what the browser's polling does - queue the
# work, let the worker finish it, read the batch - so a test can still read
# as one act.
def drain(app_db: Session, fake: FakeBip, limit: int = 20) -> None:
    maker = sessionmaker(bind=app_db.get_bind(), expire_on_commit=False)
    for _ in range(limit):
        if not workers.reports_once(maker, Settings(env="test"), fake.dial):
            return
    raise AssertionError("the reference-load queue never emptied")


def load_now(
    admin: Api, app_db: Session, pod_id: int, report_id: int, fake: FakeBip
) -> dict[str, Any]:
    """Queue one report, run it, and return the finished batch."""
    queued = admin.send("POST", f"/api/pods/{pod_id}/reference/{report_id}")
    assert queued.status_code == 202, queued.text
    drain(app_db, fake)
    done: dict[str, Any] = admin.get(
        f"/api/pods/{pod_id}/reference/loads/{queued.json()['id']}"
    ).json()
    return done


def try_now(
    admin: Api, app_db: Session, pod_id: int, report_id: int, fake: FakeBip
) -> dict[str, Any]:
    queued = admin.send("POST", f"/api/reports/{report_id}/try", {"podId": pod_id})
    assert queued.status_code == 202, queued.text
    drain(app_db, fake)
    done: dict[str, Any] = admin.get(
        f"/api/pods/{pod_id}/reference/loads/{queued.json()['id']}"
    ).json()
    return done


def only(load: dict[str, Any]) -> dict[str, Any]:
    """The one report in a batch of one."""
    item: dict[str, Any] = load["items"][0]
    return item


# --------------------------------------------------------------- the call
# The BI Publisher request itself is covered in test_bip.py.


def fitted_legislation(headers: list[str], rows: list[list[str]]) -> reports.Fitted:
    return reports.fit(LEGISLATION.name, "Legislations", headers, rows)


def test_headers_match_columns_loosely_and_values_get_their_types() -> None:
    fitted = fitted_legislation(
        ["LegislationCode", "NAME", "Active", "Extra"],
        [
            ["GB", "United Kingdom", "Y", "x"],
            ["US", "United States", "N", "y"],
        ],
    )
    # A built-in table keeps its columns and their types; a column the report
    # returned on top of them is kept too, typed from its own values.
    assert [c.name for c in fitted.table.columns] == [
        "legislation_code",
        "name",
        "active",
        "extra",
    ]
    assert fitted.rows == [
        {"legislation_code": "GB", "name": "United Kingdom", "active": True, "extra": "x"},
        {"legislation_code": "US", "name": "United States", "active": False, "extra": "y"},
    ]


def test_a_column_the_report_left_out_comes_back_empty() -> None:
    """What used to fail the load: the report is the customer's, and its
    columns are theirs. A built-in column it does not return is still there,
    so a rule written against the table still runs."""
    fitted = fitted_legislation(["legislation_code", "name"], [["GB", "UK"]])
    assert fitted.rows == [{"legislation_code": "GB", "name": "UK", "active": None}]


def test_a_report_of_its_own_is_shaped_by_what_it_returned() -> None:
    fitted = reports.fit(
        "rpt_lookups",
        "Lookups",
        ["Lookup Type", "Lookup Code", "Start Date", "Enabled"],
        [["SEX", "M", "2020-01-01", "Y"], ["SEX", "F", "2021-06-30", "N"]],
    )
    assert [(c.name, c.type) for c in fitted.table.columns] == [
        ("lookup_type", "varchar(30)"),
        ("lookup_code", "varchar(30)"),
        ("start_date", "date"),
        ("enabled", "varchar(30)"),  # a flag stays the Y the report sent
    ]
    assert fitted.rows[0] == {
        "lookup_type": "SEX",
        "lookup_code": "M",
        "start_date": "2020-01-01",
        "enabled": "Y",
    }
    # The header it came back under is kept, for the columns it had to rename.
    assert fitted.stored()[0] == {
        "name": "lookup_type",
        "type": "varchar(30)",
        "source": "Lookup Type",
    }


def test_numbers_stay_text_so_leading_zeros_survive() -> None:
    fitted = reports.fit("rpt_people", "People", ["PersonNumber"], [["00123"], ["4567"]])
    assert fitted.table.columns[0].type == "varchar(30)"
    assert fitted.rows == [{"person_number": "00123"}, {"person_number": "4567"}]


def test_two_headers_that_read_the_same_become_one_column() -> None:
    fitted = reports.fit("rpt_dupes", "Dupes", ["Lookup Type", "LOOKUP_TYPE"], [["a", "b"]])
    assert [c.name for c in fitted.table.columns] == ["lookup_type"]


def test_a_table_is_named_after_its_report() -> None:
    assert reports.table_name_for("Lookup values") == "rpt_lookup_values"
    assert reports.table_name_for("Lookup values", {"rpt_lookup_values"}) == "rpt_lookup_values_2"


def test_too_many_rows_is_refused() -> None:
    with pytest.raises(reports.ReportError, match="at most"):
        reports.fit("rpt_big", "Big", ["a"], [["x"]] * (reports.MAX_ROWS + 1))


# ------------------------------------------------------------ end to end
@pytest.fixture
def ctx(login: Callable[[str], Api], app_db: Session) -> Ctx:
    ctx = Ctx(login("admin"))
    pod = app_db.get(Pod, ctx.workspace["podId"])
    assert pod is not None
    pod.env, pod.status, pod.service_account = PodEnv.uat, PodStatus.connected, "SVC_BIP"
    secrets.store(app_db, Keyring.parse(DEV_KEYRING), pod, PASSWORD, "admin")
    app_db.commit()
    return ctx


def legislation_report(admin: Api, attribute_format: str | None = None) -> dict[str, Any]:
    body: dict[str, Any] = {
        "name": "Legislations",
        "catalogPath": "/Custom/Charlie/Legislations.xdo",
        "category": "lookup",
        "tableName": "ref_legislation",
        "params": {"P_ACTIVE": "Y"},
    }
    if attribute_format is not None:
        body["attributeFormat"] = attribute_format
    made = admin.send(
        "POST",
        "/api/reports",
        body,
    )
    assert made.status_code == 201, made.text
    report: dict[str, Any] = made.json()
    return report


def validate_legislation(api: Api, ctx: Ctx) -> dict[str, Any]:
    transformed(api, ctx, PERSON_ROWS)
    run = api.send("POST", f"{ctx.base}/components/{ctx.person}/validate").json()
    check: dict[str, Any] = next(
        c for c in run["results"] if c["name"] == "Legislation Code Must Exist"
    )
    return check


def test_loaded_reference_data_makes_the_rule_run(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin, analyst = login("admin"), login("user")
    report = legislation_report(admin)
    pod_id = ctx.workspace["podId"]
    assert validate_legislation(analyst, ctx)["status"] == "Skipped"

    fake = FakeBip(
        envelope(xlsx_bytes(["LEGISLATION_CODE", "NAME", "ACTIVE"], [["US", "United States", "Y"]]))
    )
    done = load_now(admin, app_db, pod_id, report["id"], fake)
    assert done["status"] == "Succeeded", done
    assert done["rows"] == 1 and only(done)["tableName"] == "ref_legislation"
    check = validate_legislation(analyst, ctx)
    assert check["status"] == "Failed" and check["findings"] == 2  # GB is not a loaded code

    fake.answer = envelope(
        xlsx_bytes(
            ["LEGISLATION_CODE", "NAME", "ACTIVE"],
            [["GB", "United Kingdom", "Y"], ["US", "United States", "Y"]],
        )
    )
    load_now(admin, app_db, pod_id, report["id"], fake)
    assert validate_legislation(analyst, ctx)["status"] == "Passed"
    listed = admin.get(f"/api/pods/{pod_id}/reference").json()
    assert [(r["table"], r["rows"], r["loadedBy"]) for r in listed] == [
        ("ref_legislation", 2, "admin")
    ]


def test_a_report_that_returns_fewer_columns_still_loads_and_runs(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The load that used to be refused outright: the customer's report does
    not return `active`, and the rule that reads the table still runs."""
    admin, analyst = login("admin"), login("user")
    report = legislation_report(admin)
    pod_id = ctx.workspace["podId"]
    fake = FakeBip(envelope(xlsx_bytes(["LEGISLATION_CODE", "NAME"], [["GB", "United Kingdom"]])))

    done = load_now(admin, app_db, pod_id, report["id"], fake)

    assert done["status"] == "Succeeded", done
    assert done["rows"] == 1
    # The built-in column it left out is still part of the table, and empty.
    assert [c["name"] for c in admin.get("/api/reports").json()[0]["columns"]] == [
        "legislation_code",
        "name",
        "active",
    ]
    shown = admin.get(f"/api/rules/schema?componentId={ctx.person}").json()["tables"]
    legislation = next(t for t in shown if t["name"] == "ref_legislation")
    assert "active" in [c["name"] for c in legislation["columns"]]
    assert validate_legislation(analyst, ctx)["status"] == "Failed"  # US is not loaded


def test_csv_format_is_saved_sent_and_parsed(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin = login("admin")
    report = legislation_report(admin, "csv")
    assert report["attributeFormat"] == "csv"
    fake = FakeBip(envelope(b"LEGISLATION_CODE,NAME,ACTIVE\nGB,UK,Y\n", "text/csv"))

    done = load_now(admin, app_db, ctx.workspace["podId"], report["id"], fake)

    assert done["status"] == "Succeeded", done
    assert done["rows"] == 1
    assert "<pub:attributeFormat>csv</pub:attributeFormat>" in fake.bodies[0].decode()


def test_a_failed_load_keeps_the_old_data(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The report fails in the worker now, so the batch carries the reason
    instead of the request. The rows the pod already had stay put."""
    admin = login("admin")
    report = legislation_report(admin)
    pod_id = ctx.workspace["podId"]
    data = xlsx_bytes(["LEGISLATION_CODE", "NAME", "ACTIVE"], [["GB", "UK", "Y"]])
    fake = FakeBip(envelope(data))
    load_now(admin, app_db, pod_id, report["id"], fake)

    fake.answer, fake.status = FAULT, 500
    failed = load_now(admin, app_db, pod_id, report["id"], fake)

    assert failed["status"] == "Failed"
    assert "Report not found" in only(failed)["error"]
    assert admin.get(f"/api/pods/{pod_id}/reference").json()[0]["rows"] == 1


def test_try_previews_without_storing(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin = login("admin")
    report = legislation_report(admin)
    fake = FakeBip(
        envelope(xlsx_bytes(["LEGISLATION_CODE", "NAME", "ACTIVE"], [["GB", "UK", "Y"]]))
    )
    done = try_now(admin, app_db, ctx.workspace["podId"], report["id"], fake)
    assert done["status"] == "Succeeded", done
    tried = done["preview"]
    assert [c["name"] for c in tried["columns"]] == ["legislation_code", "name", "active"]
    assert tried["table"] == "ref_legislation" and tried["rows"] == [["GB", "UK", "True"]]
    assert admin.get(f"/api/pods/{ctx.workspace['podId']}/reference").json() == []
    # No rows were kept, but the shape the pod returned was.
    assert [c["name"] for c in admin.get("/api/reports").json()[0]["columns"]] == [
        "legislation_code",
        "name",
        "active",
    ]


# ------------------------------- a report with columns of its own
def custom_report(admin: Api) -> dict[str, Any]:
    """A report a consultant wrote for themselves: its columns are its own,
    and no built-in table describes them."""
    made = admin.send(
        "POST",
        "/api/reports",
        {
            "name": "HDL BO lookups against setups",
            "catalogPath": "/Custom/Human Capital Management/HDL_BO_LKP_VS_SETUPS.xdo",
            "category": "validation",
        },
    )
    assert made.status_code == 201, made.text
    report: dict[str, Any] = made.json()
    return report


CUSTOM_XLSX = xlsx_bytes(
    ["Business Object", "Lookup Type", "On the pod"],
    [["Worker", "SEX", "Y"], ["Worker", "MAR_STATUS", ""]],
)


def test_a_report_is_given_a_table_named_after_itself(
    login: Callable[[str], Api], app_db: Session
) -> None:
    admin = login("admin")
    report = custom_report(admin)
    assert report["tableName"] == "rpt_hdl_bo_lookups_against_setups"
    assert report["columns"] == [] and report["columnsAt"] is None
    # Kept on the report itself, not worked out again wherever it is needed.
    stored = app_db.get(Report, report["id"])
    assert stored is not None and stored.table_name == report["tableName"]
    assert admin.get("/api/reports").json()[0]["tableName"] == report["tableName"]


def test_two_reports_never_share_a_table(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    custom_report(admin)
    same = admin.send(
        "POST",
        "/api/reports",
        {
            "name": "HDL BO lookups against setups (UAT)",
            "catalogPath": "/Custom/HDL_BO_LKP_VS_SETUPS.xdo",
            "category": "validation",
            "tableName": "rpt_hdl_bo_lookups_against_setups",
        },
    )
    assert same.status_code == 409 and "already filled" in same.json()["detail"]


def test_trying_a_custom_report_shows_the_table_it_fills(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """Its own columns, named as the table holds them."""
    admin = login("admin")
    report = custom_report(admin)
    done = try_now(
        admin, app_db, ctx.workspace["podId"], report["id"], FakeBip(envelope(CUSTOM_XLSX))
    )
    assert done["status"] == "Succeeded", done
    assert done["preview"] == {
        "table": "rpt_hdl_bo_lookups_against_setups",
        "columns": [
            {"name": "business_object", "type": "varchar(30)", "source": "Business Object"},
            {"name": "lookup_type", "type": "varchar(30)", "source": "Lookup Type"},
            {"name": "on_the_pod", "type": "varchar(30)", "source": "On the pod"},
        ],
        "rows": [["Worker", "SEX", "Y"], ["Worker", "MAR_STATUS", ""]],
        "total": 2,
    }


def test_a_custom_report_loads_into_its_own_table(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin = login("admin")
    report = custom_report(admin)
    pod_id = ctx.workspace["podId"]

    done = load_now(admin, app_db, pod_id, report["id"], FakeBip(envelope(CUSTOM_XLSX)))

    assert done["status"] == "Succeeded", done
    assert only(done)["tableName"] == "rpt_hdl_bo_lookups_against_setups"
    assert done["rows"] == 2
    kept = app_db.get(PodReferenceData, (pod_id, "rpt_hdl_bo_lookups_against_setups"))
    assert kept is not None
    assert [c["name"] for c in kept.columns] == ["business_object", "lookup_type", "on_the_pod"]
    assert kept.rows[0]["lookup_type"] == "SEX"


def test_a_rule_may_read_a_report_table(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """The table the report filled is in the schema rules are written
    against, by the name stored on the report."""
    admin = login("admin")
    report = custom_report(admin)
    load_now(admin, app_db, ctx.workspace["podId"], report["id"], FakeBip(envelope(CUSTOM_XLSX)))

    schema = admin.get(f"/api/rules/schema?componentId={ctx.person}").json()
    table = next(t for t in schema["tables"] if t["name"] == "rpt_hdl_bo_lookups_against_setups")
    # The header a column came back under is worth reading; its own name isn't.
    assert {"name": "lookup_type", "type": "varchar(30)", "note": "Lookup Type"}.items() <= next(
        c for c in table["columns"] if c["name"] == "lookup_type"
    ).items()
    verdict = admin.send(
        "POST",
        "/api/rules/verify",
        {
            "componentId": ctx.person,
            "sql": (
                'SELECT s.line_number FROM "PersonName" s '
                "LEFT JOIN rpt_hdl_bo_lookups_against_setups r "
                'ON r.lookup_type = s."LastName" '
                "WHERE r.lookup_type IS NULL"
            ),
        },
    ).json()
    assert verdict["ok"] and verdict["warnings"] == []
    assert "rpt_hdl_bo_lookups_against_setups" in verdict["tables"]


def test_a_report_can_be_pointed_at_another_table_taking_its_rows(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin = login("admin")
    report = custom_report(admin)
    pod_id = ctx.workspace["podId"]
    load_now(admin, app_db, pod_id, report["id"], FakeBip(envelope(CUSTOM_XLSX)))

    moved = admin.send("PATCH", f"/api/reports/{report['id']}", {"tableName": "rpt_bo_lookups"})

    assert moved.status_code == 200, moved.text
    assert moved.json()["tableName"] == "rpt_bo_lookups"
    listed = admin.get(f"/api/pods/{pod_id}/reference").json()
    assert [(r["table"], r["rows"]) for r in listed] == [("rpt_bo_lookups", 2)]


def test_deleting_a_report_takes_the_rows_pods_loaded_with_it(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    admin = login("admin")
    report = custom_report(admin)
    pod_id = ctx.workspace["podId"]
    load_now(admin, app_db, pod_id, report["id"], FakeBip(envelope(CUSTOM_XLSX)))

    assert admin.send("DELETE", f"/api/reports/{report['id']}").status_code == 204

    assert admin.get(f"/api/pods/{pod_id}/reference").json() == []
    assert app_db.get(PodReferenceData, (pod_id, "rpt_hdl_bo_lookups_against_setups")) is None


def test_a_report_the_previous_build_wrote_is_given_a_table_on_first_use(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """a0014 leaves `table_name` nullable so a build one release back can
    still add a report. The first run names one, clear of the others."""
    admin = login("admin")
    report = custom_report(admin)
    stored = app_db.get(Report, report["id"])
    assert stored is not None
    stored.table_name = None  # as that build would have left it
    app_db.commit()

    done = load_now(
        admin, app_db, ctx.workspace["podId"], report["id"], FakeBip(envelope(CUSTOM_XLSX))
    )

    assert done["status"] == "Succeeded", done
    assert only(done)["tableName"] == "rpt_hdl_bo_lookups_against_setups"
    app_db.expire_all()
    assert app_db.get(Report, report["id"]).table_name == "rpt_hdl_bo_lookups_against_setups"  # type: ignore[union-attr]


def test_a_catalog_path_is_made_absolute(login: Callable[[str], Api]) -> None:
    """A path pasted without its leading slash is the path it plainly is, not
    a mistake to refuse."""
    admin = login("admin")
    made = admin.send(
        "POST",
        "/api/reports",
        {
            "name": "Pasted",
            "catalogPath": " Custom//Charlie/Lookups.xdo/ ",
            "category": "lookup",
        },
    )
    assert made.status_code == 201, made.text
    assert made.json()["catalogPath"] == "/Custom/Charlie/Lookups.xdo"
    edited = admin.send(
        "PATCH", f"/api/reports/{made.json()['id']}", {"catalogPath": "Custom/Other.xdo"}
    )
    assert edited.status_code == 200, edited.text
    assert edited.json()["catalogPath"] == "/Custom/Other.xdo"


def test_a_pasted_address_is_refused_with_what_to_paste(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    refused = admin.send(
        "POST",
        "/api/reports",
        {
            "name": "From the address bar",
            "catalogPath": "https://pod.fa.us6.oraclecloud.com/xmlpserver/Custom/Lookups.xdo",
            "category": "lookup",
        },
    )
    assert refused.status_code == 422
    assert "path" in refused.json()["detail"][0]["msg"]


def test_a_report_cannot_take_the_name_the_loaded_rows_answer_to(
    login: Callable[[str], Api],
) -> None:
    """`staging` is the rows being validated, under the name a rule past one
    component reads them by, and `component` is the wildcard's own word. A
    component's own table is named after the component and cannot collide
    with a report's, which is lower case and `rpt_`-prefixed."""
    admin = login("admin")
    for name in ("staging", "component"):
        refused = admin.send(
            "POST",
            "/api/reports",
            {
                "name": "Sneaky",
                "catalogPath": "/x.xdo",
                "category": "lookup",
                "tableName": name,
            },
        )
        assert refused.status_code == 422, name


def test_who_may_do_what(login: Callable[[str], Api], ctx: Ctx, app_db: Session) -> None:
    admin, analyst, customer = login("admin"), login("user"), login("acme.customer")
    report = legislation_report(admin)
    assert analyst.get("/api/reports").status_code == 200
    assert (
        analyst.send(
            "POST",
            "/api/reports",
            {
                "name": "x",
                "catalogPath": "/x.xdo",
                "category": "lookup",
                "tableName": "ref_lookup",
            },
        ).status_code
        == 403
    )
    assert analyst.send("DELETE", f"/api/reports/{report['id']}").status_code == 403
    assert customer.get("/api/reports").status_code == 403
    targets = admin.get("/api/reports/targets").json()
    assert "ref_legislation" in [t["name"] for t in targets]
    # A table name is an identifier: rules read the table by it.
    assert (
        admin.send(
            "POST",
            "/api/reports",
            {
                "name": "bad",
                "catalogPath": "/x.xdo",
                "category": "lookup",
                "tableName": "Not A Table",
            },
        ).status_code
        == 422
    )
    assert app_db.get(Report, report["id"]).category is ReportCategory.lookup  # type: ignore[union-attr]
    edited = admin.send("PATCH", f"/api/reports/{report['id']}", {"params": {}}).json()
    assert edited["params"] == {}
    assert admin.send("DELETE", f"/api/reports/{report['id']}").status_code == 204


def test_loading_needs_a_ready_pod(login: Callable[[str], Api], ctx: Ctx, app_db: Session) -> None:
    admin = login("admin")
    report = legislation_report(admin)
    pod = app_db.get(Pod, ctx.workspace["podId"])
    assert pod is not None
    pod.status = PodStatus.rejected
    app_db.commit()
    refused = admin.send("POST", f"/api/pods/{pod.id}/reference/{report['id']}")
    assert refused.status_code == 409 and refused.json()["detail"].startswith("Test ")


def test_the_lookup_table_is_in_the_schema_and_a_rule_may_read_it(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """Every lookup report a pod has loaded is one table for a rule author.

    The reports themselves disagree about their headers - that is the whole
    reason this table exists - so a lookup rule that had to name them would
    reconcile those headers itself, in every rule, and be skipped unless all
    of them were loaded. It reads this instead, which is why it is offered in
    the schema and accepted by `verify`.
    """
    admin = login("admin")
    schema = admin.get(f"/api/rules/schema?componentId={ctx.person}").json()
    table = next(t for t in schema["tables"] if t["name"] == ATTRIBUTE_LOOKUPS.name)
    assert table["reference"] is True
    # The pod's own row, not just the two the built-in check reads.
    assert {"attribute_name", "value", "code_name", "meaning", "enabled_flag", "table_name"} <= {
        c["name"] for c in table["columns"]
    }

    verdict = admin.send(
        "POST",
        "/api/rules/verify",
        {
            "componentId": ctx.person,
            "sql": (
                'SELECT s.line_number FROM "PersonName" s '
                "WHERE NOT EXISTS (SELECT 1 FROM ref_attribute_lookup l "
                "WHERE l.attribute_name = 'LastName' AND l.enabled_flag = 'Y' "
                'AND l.value = s."LastName")'
            ),
        },
    ).json()
    assert verdict["ok"], verdict
    assert verdict["warnings"] == []
    # It is a reference table, so a run still checks the pod has loaded it.
    assert ATTRIBUTE_LOOKUPS.name in verdict["tables"]


def test_no_report_may_take_the_lookup_table_s_name(login: Callable[[str], Api]) -> None:
    """A report pointed at it would be staged over the top of the table a run
    builds from every lookup report."""
    admin = login("admin")
    refused = admin.send(
        "POST",
        "/api/reports",
        {
            "name": "Impostor",
            "catalogPath": "/Custom/X.xdo",
            "category": "lookup",
            "tableName": ATTRIBUTE_LOOKUPS.name,
            "params": {},
        },
    )
    assert refused.status_code == 422, refused.text


def test_the_schema_says_what_the_chosen_workspace_s_pod_has_loaded(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """A run skips a rule reading an unloaded reference table outright, so the
    editor answers that question before the rule is written rather than after
    it has been saved and run."""
    admin = login("admin")
    workspace_id, pod_id = ctx.workspace["id"], ctx.workspace["podId"]

    # Without a workspace nobody has named a pod, so nothing is claimed.
    bare = admin.get(f"/api/rules/schema?componentId={ctx.person}").json()
    assert bare["podId"] is None and bare["podName"] == ""
    assert all(t["loaded"] is None for t in bare["tables"])

    # With one, every reference table answers - and says no, until it is loaded.
    before = admin.get(
        f"/api/rules/schema?componentId={ctx.person}&workspaceId={workspace_id}"
    ).json()
    assert before["podId"] == pod_id and before["podName"]
    assert (
        next(t for t in before["tables"] if t["name"] == ATTRIBUTE_LOOKUPS.name)["loaded"] is False
    )
    # The rows being validated are not the pod's, so they are not asked about.
    assert next(t for t in before["tables"] if not t["reference"])["loaded"] is None

    report = legislation_report(admin)
    fake = FakeBip(
        envelope(xlsx_bytes(["LEGISLATION_CODE", "NAME", "ACTIVE"], [["US", "United States", "Y"]]))
    )
    load_now(admin, app_db, pod_id, report["id"], fake)
    after = admin.get(
        f"/api/rules/schema?componentId={ctx.person}&workspaceId={workspace_id}"
    ).json()
    filled = next(t for t in after["tables"] if t["name"] == "ref_legislation")
    assert filled["loaded"] is True
    assert filled["rowCount"] > 0 and filled["loadedAt"]
    # And it names the report to go and load, for one still empty.
    assert filled["report"] == report["name"]
