"""Phase 4.4: BI Publisher reports fill a pod's reference tables, and
Validate runs the rules that read them. The pod answers through
httpx2.MockTransport with recorded SOAP shapes."""

import base64
import io
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import httpx2 as httpx
import pytest
from openpyxl import Workbook
from sqlalchemy.orm import Session

from charlie.config import get_settings
from charlie.models import Pod, PodEnv, PodStatus, Report, ReportCategory
from charlie.oracle.client import OracleClient
from charlie.routers import reports as reports_router
from charlie.services import reports, secrets
from charlie.services.rule_schema import REFERENCE_TABLES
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


# --------------------------------------------------------------- the call
# The BI Publisher request itself is covered in test_bip.py.


def test_headers_match_columns_loosely_and_values_get_their_types() -> None:
    fitted = reports.fit(
        LEGISLATION,
        ["Legislation Code", "NAME", "Active", "Extra"],
        [
            ["GB", "United Kingdom", "Y", "x"],
            ["US", "United States", "N", "y"],
        ],
    )
    assert [c.name for c in fitted.table.columns] == ["legislation_code", "name", "active"]
    assert fitted.rows == [
        {"legislation_code": "GB", "name": "United Kingdom", "active": True},
        {"legislation_code": "US", "name": "United States", "active": False},
    ]


def test_a_missing_column_is_named() -> None:
    with pytest.raises(reports.ReportError, match="missing: active"):
        reports.fit(LEGISLATION, ["legislation_code", "name"], [["GB", "UK"]])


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
        "targetTable": "ref_legislation",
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
    login: Callable[[str], Api], ctx: Ctx, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin, analyst = login("admin"), login("user")
    report = legislation_report(admin)
    pod_id = ctx.workspace["podId"]
    assert validate_legislation(analyst, ctx)["status"] == "Skipped"

    fake = FakeBip(
        envelope(xlsx_bytes(["LEGISLATION_CODE", "NAME", "ACTIVE"], [["US", "United States", "Y"]]))
    )
    monkeypatch.setattr(reports_router, "connect", fake.connect)
    loaded = admin.send("POST", f"/api/pods/{pod_id}/reference/{report['id']}")
    assert loaded.status_code == 200, loaded.text
    assert loaded.json()["rows"] == 1 and loaded.json()["table"] == "ref_legislation"
    check = validate_legislation(analyst, ctx)
    assert check["status"] == "Failed" and check["findings"] == 2  # GB is not a loaded code

    fake.answer = envelope(
        xlsx_bytes(
            ["LEGISLATION_CODE", "NAME", "ACTIVE"],
            [["GB", "United Kingdom", "Y"], ["US", "United States", "Y"]],
        )
    )
    admin.send("POST", f"/api/pods/{pod_id}/reference/{report['id']}")
    assert validate_legislation(analyst, ctx)["status"] == "Passed"
    listed = admin.get(f"/api/pods/{pod_id}/reference").json()
    assert [(r["table"], r["rows"], r["loadedBy"]) for r in listed] == [
        ("ref_legislation", 2, "admin")
    ]


def test_csv_format_is_saved_sent_and_parsed(
    login: Callable[[str], Api], ctx: Ctx, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = login("admin")
    report = legislation_report(admin, "csv")
    assert report["attributeFormat"] == "csv"
    fake = FakeBip(envelope(b"LEGISLATION_CODE,NAME,ACTIVE\nGB,UK,Y\n", "text/csv"))
    monkeypatch.setattr(reports_router, "connect", fake.connect)

    loaded = admin.send("POST", f"/api/pods/{ctx.workspace['podId']}/reference/{report['id']}")

    assert loaded.status_code == 200, loaded.text
    assert loaded.json()["rows"] == 1
    assert "<pub:attributeFormat>csv</pub:attributeFormat>" in fake.bodies[0].decode()


def test_a_failed_load_keeps_the_old_data(
    login: Callable[[str], Api], ctx: Ctx, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = login("admin")
    report = legislation_report(admin)
    pod_id = ctx.workspace["podId"]
    data = xlsx_bytes(["LEGISLATION_CODE", "NAME", "ACTIVE"], [["GB", "UK", "Y"]])
    fake = FakeBip(envelope(data))
    monkeypatch.setattr(reports_router, "connect", fake.connect)
    admin.send("POST", f"/api/pods/{pod_id}/reference/{report['id']}")
    fake.answer, fake.status = FAULT, 500
    failed = admin.send("POST", f"/api/pods/{pod_id}/reference/{report['id']}")
    assert failed.status_code == 409 and "Report not found" in failed.json()["detail"]
    assert admin.get(f"/api/pods/{pod_id}/reference").json()[0]["rows"] == 1


def test_try_previews_without_storing(
    login: Callable[[str], Api], ctx: Ctx, monkeypatch: pytest.MonkeyPatch
) -> None:
    admin = login("admin")
    report = legislation_report(admin)
    monkeypatch.setattr(
        reports_router,
        "connect",
        FakeBip(
            envelope(xlsx_bytes(["LEGISLATION_CODE", "NAME", "ACTIVE"], [["GB", "UK", "Y"]]))
        ).connect,
    )
    tried = admin.send(
        "POST", f"/api/reports/{report['id']}/try", {"podId": ctx.workspace["podId"]}
    ).json()
    assert tried["columns"] == ["legislation_code", "name", "active"] and tried["rows"] == [
        ["GB", "UK", "True"]
    ]
    assert admin.get(f"/api/pods/{ctx.workspace['podId']}/reference").json() == []


# --------------------------------- a custom report, filling no reference table
def custom_report(admin: Api) -> dict[str, Any]:
    """A report a consultant wrote for themselves: run it and read it, nothing
    in Charlie's schema to fit it to."""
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


def test_a_report_may_fill_no_reference_table(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    report = custom_report(admin)
    assert report["targetTable"] is None
    assert admin.get("/api/reports").json()[0]["targetTable"] is None


def test_trying_a_custom_report_shows_the_columns_it_returned(
    login: Callable[[str], Api], ctx: Ctx, monkeypatch: pytest.MonkeyPatch
) -> None:
    """With no table to fit, the report's own columns come back as they are."""
    admin = login("admin")
    report = custom_report(admin)
    monkeypatch.setattr(
        reports_router,
        "connect",
        FakeBip(
            envelope(
                xlsx_bytes(
                    ["Business Object", "Lookup Type", "On the pod"],
                    [["Worker", "SEX", "Y"], ["Worker", "MAR_STATUS", ""]],
                )
            )
        ).connect,
    )
    tried = admin.send(
        "POST", f"/api/reports/{report['id']}/try", {"podId": ctx.workspace["podId"]}
    )
    assert tried.status_code == 200, tried.text
    assert tried.json() == {
        "columns": ["Business Object", "Lookup Type", "On the pod"],
        "rows": [["Worker", "SEX", "Y"], ["Worker", "MAR_STATUS", ""]],
        "total": 2,
    }


def test_a_custom_report_cannot_load_reference_data(login: Callable[[str], Api], ctx: Ctx) -> None:
    admin = login("admin")
    report = custom_report(admin)
    refused = admin.send("POST", f"/api/pods/{ctx.workspace['podId']}/reference/{report['id']}")
    assert refused.status_code == 409
    assert "fills no reference table" in refused.json()["detail"]


def test_a_reference_table_can_be_taken_off_a_report(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    report = legislation_report(admin)
    patched = admin.send("PATCH", f"/api/reports/{report['id']}", {"targetTable": None})
    assert patched.status_code == 200, patched.text
    assert patched.json()["targetTable"] is None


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
                "targetTable": "ref_lookup",
            },
        ).status_code
        == 403
    )
    assert analyst.send("DELETE", f"/api/reports/{report['id']}").status_code == 403
    assert customer.get("/api/reports").status_code == 403
    targets = admin.get("/api/reports/targets").json()
    assert "ref_legislation" in [t["name"] for t in targets]
    assert (
        admin.send(
            "POST",
            "/api/reports",
            {
                "name": "bad",
                "catalogPath": "/x.xdo",
                "category": "lookup",
                "targetTable": "not_a_table",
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
