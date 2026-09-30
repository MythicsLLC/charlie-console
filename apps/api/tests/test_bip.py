"""The BI Publisher calls: which web service, which SOAP version, what is sent,
and what the error says when the pod refuses. No real pod: recorded shapes."""

import base64
from typing import Any

import httpx2 as httpx
import pytest

from charlie.oracle import bip
from charlie.oracle.client import OracleClient

PASSWORD = "S3cr&t<pw>"
POD = "https://acme.fa.oraclecloud.com"


def report_answer(data: bytes, soap12: bool) -> str:
    env = (
        "http://www.w3.org/2003/05/soap-envelope"
        if soap12
        else "http://schemas.xmlsoap.org/soap/envelope/"
    )
    return (
        f'<env:Envelope xmlns:env="{env}"><env:Body>'
        '<ns2:runReportResponse xmlns:ns2="http://xmlns.oracle.com/oxp/service/PublicReportService">'
        "<ns2:runReportReturn><ns2:reportBytes>"
        + base64.b64encode(data).decode()
        + "</ns2:reportBytes></ns2:runReportReturn></ns2:runReportResponse>"
        "</env:Body></env:Envelope>"
    )


FAULT_12 = (
    '<env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope"><env:Body><env:Fault>'
    "<env:Code><env:Value>env:Receiver</env:Value></env:Code><env:Reason><env:Text>"
    "oracle.xdo.webservice.exception.OperationFailedException: PublicReportService::"
    "executeReport failure: Report /x.xdo not found</env:Text></env:Reason></env:Fault>"
    "</env:Body></env:Envelope>"
)
ACCESS_DENIED_11 = (
    '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body><env:Fault>'
    "<faultcode>env:Server</faultcode><faultstring>oracle.xdo.webservice.exception."
    "AccessDeniedException: PublicReportService::executeRunReport Failure: User SVC does not "
    "have access to this report</faultstring></env:Fault></env:Body></env:Envelope>"
)


class Pod:
    """Answers each BI Publisher service with its own scripted reply."""

    def __init__(self, **answers: tuple[int, str, dict[str, str]]) -> None:
        self.answers = answers
        self.sent: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.sent.append(request)
        key = request.url.path.rsplit("/", 1)[-1]
        status, body, headers = self.answers[key]
        return httpx.Response(status, text=body, headers=headers)

    def client(self) -> OracleClient:
        return OracleClient(POD, "SVC", PASSWORD, transport=httpx.MockTransport(self))


def ok(data: bytes, soap12: bool) -> tuple[int, str, dict[str, str]]:
    kind = "application/soap+xml" if soap12 else "text/xml"
    return (200, report_answer(data, soap12), {"Content-Type": kind})


REFUSED = (401, "", {"WWW-Authenticate": 'Basic realm="owsm"'})


# ---------------------------------------------- 1. ExternalReportWSSService
def test_the_first_try_is_soap12_publicreportservice_with_basic_auth() -> None:
    pod = Pod(ExternalReportWSSService=ok(b"A\n1\n", True))
    data = bip.run_report(
        pod.client(), "SVC", PASSWORD, "/Custom/Legislations.xdo", {"P_ACTIVE": "Y"}, "csv"
    )
    assert data == b"A\n1\n"
    sent = pod.sent[0]
    body = sent.content.decode()
    assert sent.url.path == "/xmlpserver/services/ExternalReportWSSService"
    assert sent.headers["content-type"].startswith("application/soap+xml")
    assert sent.headers["authorization"].startswith("Basic ")
    assert 'xmlns:soap="http://www.w3.org/2003/05/soap-envelope"' in body
    assert 'xmlns:pub="http://xmlns.oracle.com/oxp/service/PublicReportService"' in body
    assert "<pub:reportAbsolutePath>/Custom/Legislations.xdo</pub:reportAbsolutePath>" in body
    assert "<pub:attributeFormat>csv</pub:attributeFormat>" in body
    assert "<pub:name>P_ACTIVE</pub:name>" in body and "<pub:item>Y</pub:item>" in body
    assert "wsse" not in body and PASSWORD not in body  # Basic auth carries it, not the body
    assert len(pod.sent) == 1


def test_the_envelope_is_the_one_the_pod_accepts() -> None:
    """Byte for byte the request Oracle's own tooling sends: a SOAP 1.2
    envelope whose runReport carries reportRequest and nothing else. An empty
    <pub:appParams> was sent alongside it once; a pod's working request has no
    such element, and the report is asked for in one chunk (-1)."""
    pod = Pod(ExternalReportWSSService=ok(b"A\n", True))
    path = "/Custom/Human Capital Management/HDL Tool Reports/HDL_BO_LKP_VS_SETUPS_Report V2.xdo"
    bip.run_report(pod.client(), "SVC", PASSWORD, path, {}, "xlsx")
    assert pod.sent[0].content.decode() == (
        '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"'
        ' xmlns:pub="http://xmlns.oracle.com/oxp/service/PublicReportService">'
        "<soap:Header/><soap:Body><pub:runReport><pub:reportRequest>"
        "<pub:attributeFormat>xlsx</pub:attributeFormat>"
        f"<pub:reportAbsolutePath>{path}</pub:reportAbsolutePath>"
        "<pub:sizeOfDataChunkDownload>-1</pub:sizeOfDataChunkDownload>"
        "</pub:reportRequest></pub:runReport></soap:Body></soap:Envelope>"
    )


def test_values_are_xml_escaped() -> None:
    pod = Pod(ExternalReportWSSService=ok(b"A\n", True))
    bip.run_report(pod.client(), "SVC", PASSWORD, "/a&b.xdo", {"P": "<x>"})
    body = pod.sent[0].content.decode()
    assert "/a&amp;b.xdo" in body and "&lt;x&gt;" in body


# ----------------------------------------------------- 2. v2/ReportService
def test_a_refusal_falls_back_to_the_v2_service_in_soap11() -> None:
    pod = Pod(ExternalReportWSSService=REFUSED, ReportService=ok(b"A\n2\n", False))
    assert bip.run_report(pod.client(), "SVC", PASSWORD, "/x.xdo", {}, "csv") == b"A\n2\n"
    second = pod.sent[1]
    body = second.content.decode()
    assert second.url.path == "/xmlpserver/services/v2/ReportService"
    assert second.headers["content-type"].startswith("text/xml")
    assert second.headers["soapaction"] == '""'
    assert 'xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"' in body
    assert "<v2:userID>SVC</v2:userID>" in body
    assert "<v2:password>S3cr&amp;t&lt;pw&gt;</v2:password>" in body


def test_both_refused_says_what_each_answered_and_what_to_grant() -> None:
    pod = Pod(ExternalReportWSSService=REFUSED, ReportService=(500, ACCESS_DENIED_11, {}))
    with pytest.raises(bip.BipError) as err:
        bip.run_report(pod.client(), "SVC", PASSWORD, "/Custom/x.xdo", {})
    message = str(err.value)
    assert "ExternalReportWSSService answered 401" in message
    assert "v2/ReportService: User SVC does not have access to this report" in message
    assert "BI Publisher role" in message and "/Custom/x.xdo" in message
    assert PASSWORD not in message


def test_a_report_fault_is_not_retried_elsewhere() -> None:
    pod = Pod(ExternalReportWSSService=(500, FAULT_12, {}))
    with pytest.raises(bip.BipError, match=r"Report /x.xdo not found"):
        bip.run_report(pod.client(), "SVC", PASSWORD, "/x.xdo", {})
    assert len(pod.sent) == 1


def test_a_missing_wss_service_falls_back_too() -> None:
    pod = Pod(
        ExternalReportWSSService=(404, "<html>no</html>", {}), ReportService=ok(b"A\n", False)
    )
    assert bip.run_report(pod.client(), "SVC", PASSWORD, "/x.xdo", {}) == b"A\n"


@pytest.mark.parametrize("answer", [(200, "not xml", {}), (200, report_answer(b"", True), {})])
def test_an_answer_without_a_report_is_explained(answer: Any) -> None:
    pod = Pod(ExternalReportWSSService=answer)
    with pytest.raises(bip.BipError, match="no report"):
        bip.run_report(pod.client(), "SVC", PASSWORD, "/x.xdo", {})


def test_an_unknown_format_is_refused_before_calling() -> None:
    pod = Pod()
    with pytest.raises(bip.BipError, match="format"):
        bip.run_report(pod.client(), "SVC", PASSWORD, "/x.xdo", {}, "pdf")
    assert pod.sent == []


# ------------------------------------------------------------ the catalog
def test_the_catalog_is_asked_in_soap11() -> None:
    folder = (
        '<env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/"><env:Body>'
        '<ns2:getFolderContentsResponse xmlns:ns2="http://xmlns.oracle.com/oxp/service/v2">'
        "<ns2:getFolderContentsReturn><ns2:catalogContents><ns2:item>"
        "<ns2:absolutePath>/Custom/X.xdo</ns2:absolutePath><ns2:displayName>X</ns2:displayName>"
        "<ns2:type>Report</ns2:type></ns2:item></ns2:catalogContents>"
        "</ns2:getFolderContentsReturn></ns2:getFolderContentsResponse></env:Body></env:Envelope>"
    )
    pod = Pod(CatalogService=(200, folder, {}))
    items = bip.list_folder(pod.client(), "SVC", PASSWORD, "/Custom")
    assert [(i.name, i.kind) for i in items] == [("X", "report")]
    assert pod.sent[0].headers["content-type"].startswith("text/xml")
    assert pod.sent[0].headers["soapaction"] == '""'
