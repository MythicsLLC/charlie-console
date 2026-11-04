"""Pods' miscellaneous setup, and browsing the BI Publisher catalog."""

from collections.abc import Callable
from typing import Any

import httpx2 as httpx
import pytest
from sqlalchemy.orm import Session

from charlie.oracle import bip
from charlie.oracle.client import OracleClient
from charlie.routers import reports as reports_router
from charlie.schemas.core import misc_summary
from tests.conftest import Api
from tests.test_journey import Ctx
from tests.test_reports import FakeBip, ctx  # noqa: F401 (fixture)

# The codes an instance uses are not one set for the whole pod: an employee is
# hired by HIRE and a contingent worker added by ADD_CWK, so they are held per
# assignment type and the types are the instance's own.
SETUP = {
    "version": 2,
    "actionCodes": {
        "e": {"hire": ["hire", " HIRE", "add_pen_wkr"], "termination": ["TERMINATION"]},
        "C": {"hire": ["add_cwk"], "termination": ["CWK_TERM"]},
    },
    "statusMapping": {
        "rules": [
            {"ifActionCodes": ["hire", "rehire"], "then": "ACTIVE"},
            {"ifActionCodes": [], "then": ""},  # blank rows are dropped
        ],
        "else": " INACTIVE ",
    },
}


def pod_id(admin: Api) -> int:
    return int(admin.get("/api/pods").json()[0]["id"])


def test_an_administrator_saves_the_setup_cleaned(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    saved = admin.send("PUT", f"/api/pods/{pod_id(admin)}/misc-setup", SETUP)
    assert saved.status_code == 200, saved.text
    setup = saved.json()["miscSetup"]
    # The type's own code is a code like any other: upper case, and each event
    # is answered for even where the instance has nothing for it.
    assert setup["actionCodes"] == {
        "E": {
            "hire": ["HIRE", "ADD_PEN_WKR"],
            "rehire": [],
            "termination": ["TERMINATION"],
            "globalTransfer": [],
        },
        "C": {
            "hire": ["ADD_CWK"],
            "rehire": [],
            "termination": ["CWK_TERM"],
            "globalTransfer": [],
        },
    }
    assert setup["statusMapping"] == {
        "rules": [{"ifActionCodes": ["HIRE", "REHIRE"], "then": "ACTIVE"}],
        "else": "INACTIVE",
    }
    assert setup["updatedBy"] == "admin" and setup["updatedAt"]
    assert saved.json()["miscSummary"] == "2 assignment types set · 1 rule · else → INACTIVE"


def test_a_setup_from_before_the_assignment_types_counts_none(login: Callable[[str], Api]) -> None:
    """Version 1 held one set of codes for the whole pod, which said nothing
    about which kind of assignment they were for. The summary says so rather
    than reading them as a type's."""
    admin = login("admin")
    flat = {"actionCodes": {"hire": ["HIRE"]}, "statusMapping": {"rules": [], "else": "INACTIVE"}}
    refused = admin.send("PUT", f"/api/pods/{pod_id(admin)}/misc-setup", {"version": 1, **flat})
    assert refused.status_code == 422 and "version must be 2" in refused.text
    assert misc_summary(flat) == "0 assignment types set · 0 rules · else → INACTIVE"


@pytest.mark.parametrize(
    ("change", "message"),
    [
        ({"version": 1}, "version must be 2"),
        ({"actionCodes": {" ": {"hire": ["X"]}}}, "An assignment type needs a code"),
        ({"actionCodes": {"E": ["HIRE"]}}, "must hold the action codes for each event"),
        ({"actionCodes": {str(n): {} for n in range(41)}}, "at most 40 assignment types"),
        (
            {"statusMapping": {"rules": [{"ifActionCodes": ["X"], "then": ""}]}},
            "Rule 1 has action codes but no result",
        ),
        (
            {"statusMapping": {"rules": [{"ifActionCodes": [], "then": "Y"}]}},
            "Rule 1 has a result value but no action codes",
        ),
        (
            {"statusMapping": {"rules": [{"ifActionCodes": ["X"], "then": "Y"}] * 21}},
            "at most 20 rules",
        ),
    ],
)
def test_a_bad_setup_is_explained(
    login: Callable[[str], Api], change: dict[str, Any], message: str
) -> None:
    admin = login("admin")
    refused = admin.send("PUT", f"/api/pods/{pod_id(admin)}/misc-setup", {**SETUP, **change})
    assert refused.status_code == 422
    assert message in refused.text


def test_only_administrators_change_it(login: Callable[[str], Api]) -> None:
    admin = login("admin")
    assert (
        login("user").send("PUT", f"/api/pods/{pod_id(admin)}/misc-setup", SETUP).status_code == 403
    )


# ------------------------------------------------------------ the catalog
FOLDER = (
    '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body>'
    '<ns2:getFolderContentsResponse xmlns:ns2="http://xmlns.oracle.com/oxp/service/v2">'
    "<ns2:getFolderContentsReturn><ns2:catalogContents>"
    "<ns2:item><ns2:absolutePath>/Custom/Charlie/Lookups</ns2:absolutePath>"
    "<ns2:displayName>Lookups</ns2:displayName><ns2:type>Folder</ns2:type></ns2:item>"
    "<ns2:item><ns2:absolutePath>/Custom/Charlie/Legislations.xdo</ns2:absolutePath>"
    "<ns2:displayName>Legislations</ns2:displayName><ns2:type>Report</ns2:type></ns2:item>"
    "<ns2:item><ns2:absolutePath>/Custom/Charlie/Legislations DM.xdm</ns2:absolutePath>"
    "<ns2:displayName>Legislations DM</ns2:displayName><ns2:type>Data Model</ns2:type></ns2:item>"
    "</ns2:catalogContents></ns2:getFolderContentsReturn>"
    "</ns2:getFolderContentsResponse></env:Body></env:Envelope>"
)


def test_list_folder_reads_folders_and_reports() -> None:
    fake = FakeBip(FOLDER)
    client = OracleClient(
        "https://acme.fa.oraclecloud.com", "SVC", "pw", transport=httpx.MockTransport(fake)
    )
    items = bip.list_folder(client, "SVC", "pw", "/Custom/Charlie")
    assert [(i.name, i.path, i.kind) for i in items] == [
        ("Lookups", "/Custom/Charlie/Lookups", "folder"),
        ("Legislations", "/Custom/Charlie/Legislations.xdo", "report"),
    ]
    sent = fake.bodies[0].decode()
    assert "<v2:folderAbsolutePath>/Custom/Charlie</v2:folderAbsolutePath>" in sent
    assert "http://schemas.xmlsoap.org/soap/envelope/" in sent
    assert fake.headers[0]["Content-Type"].startswith("text/xml;")
    assert fake.headers[0]["Accept"] == "text/xml"
    assert fake.headers[0]["SOAPAction"] == '""'


def test_administrators_browse_a_pods_catalog(
    login: Callable[[str], Api],
    ctx: Ctx,  # noqa: F811 (the fixture)
    monkeypatch: pytest.MonkeyPatch,
    app_db: Session,
) -> None:
    monkeypatch.setattr(reports_router, "connect", FakeBip(FOLDER).connect)
    admin = login("admin")
    path = f"/api/reports/catalog?podId={ctx.workspace['podId']}&path=/Custom/Charlie"
    listed = admin.get(path)
    assert listed.status_code == 200, listed.text
    assert [i["kind"] for i in listed.json()] == ["folder", "report"]
    assert login("user").get(path).status_code == 403
