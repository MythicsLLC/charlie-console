"""Browsing a pod's BI Publisher catalog."""

from collections.abc import Callable

import httpx2 as httpx
import pytest
from sqlalchemy.orm import Session

from charlie.oracle import bip
from charlie.oracle.client import OracleClient
from charlie.routers import reports as reports_router
from tests.conftest import Api
from tests.test_journey import Ctx
from tests.test_reports import FakeBip, ctx  # noqa: F401 (fixture)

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
