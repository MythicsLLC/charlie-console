"""Running a BI Publisher report on a pod (plan §5.2): SOAP 1.2
PublicReportService.runReport. The pinned OracleClient sends Basic auth.
Answers are parsed with defusedxml: the pod's XML is untrusted input.
"""

import base64
import binascii
from dataclasses import dataclass
from xml.sax.saxutils import escape

import httpx2 as httpx
from defusedxml import ElementTree

from charlie.oracle.client import OracleClient, OracleError
from charlie.oracle.net import UnsafeTarget

SERVICE = "/xmlpserver/services/ExternalReportWSSService"
CATALOG = "/xmlpserver/services/v2/CatalogService"
SOAP = "application/soap+xml; charset=UTF-8"
PUBLIC_REPORT = "http://xmlns.oracle.com/oxp/service/PublicReportService"


class BipError(Exception):
    """Why a report could not be run, in a sentence."""


def _report_envelope(path: str, params: dict[str, str], attribute_format: str) -> bytes:
    items = "".join(
        f"<ns1:item><ns1:name>{escape(name)}</ns1:name>"
        f"<ns1:values><ns1:item>{escape(str(value))}</ns1:item></ns1:values></ns1:item>"
        for name, value in params.items()
    )
    parameter_values = (
        f"<ns1:parameterNameValues><ns1:listOfParamNameValues>{items}"
        "</ns1:listOfParamNameValues></ns1:parameterNameValues>"
        if params
        else ""
    )
    return (
        '<ns0:Envelope xmlns:ns0="http://www.w3.org/2003/05/soap-envelope" '
        f'xmlns:ns1="{PUBLIC_REPORT}" '
        'xmlns:soap="http://www.w3.org/2003/05/soap-envelope" '
        f'xmlns:pub="{PUBLIC_REPORT}">'
        "<ns0:Header/><ns0:Body><ns1:runReport><ns1:reportRequest>"
        f"<ns1:attributeFormat>{attribute_format}</ns1:attributeFormat>"
        f"{parameter_values}"
        f"<ns1:reportAbsolutePath>{escape(path)}</ns1:reportAbsolutePath>"
        "<ns1:sizeOfDataChunkDownload>-1</ns1:sizeOfDataChunkDownload>"
        "</ns1:reportRequest></ns1:runReport></ns0:Body></ns0:Envelope>"
    ).encode()


def _find(root: object, local: str) -> str | None:
    for element in root.iter():  # type: ignore[attr-defined]
        if element.tag.rsplit("}", 1)[-1] == local and element.text:
            return str(element.text).strip()
    return None


@dataclass(frozen=True)
class CatalogItem:
    name: str
    path: str
    kind: str  # folder | report


def _post(client: OracleClient, service: str, body: bytes) -> object:
    """Sends a SOAP call; the parsed answer, or BipError with the reason."""
    try:
        reply = client.post(service, body, SOAP)
    except (UnsafeTarget, OracleError) as err:
        raise BipError(str(err)) from err
    except httpx.TimeoutException as err:
        raise BipError("The pod did not answer in time") from err
    except httpx.TransportError as err:
        raise BipError(f"Could not connect to {client.host}") from err
    try:
        root = ElementTree.fromstring(reply.body)
    except ElementTree.ParseError:
        root = None
    if root is not None:
        fault = _find(root, "Text") or _find(root, "faultstring")
        if fault:
            raise BipError(f"BI Publisher: {fault.rsplit(': ', 1)[-1]}")
    if reply.status == 401:
        raise BipError(
            "BI Publisher authentication failed (HTTP 401); "
            "check the service account credentials"
        )
    if reply.status == 403:
        raise BipError(
            "BI Publisher access was denied (HTTP 403); "
            "check the account's report permissions"
        )
    if reply.status >= 400:
        raise BipError(f"The pod answered {reply.status}")
    if root is not None:
        return root
    raise BipError("There was no report in the pod's answer")


def list_folder(
    client: OracleClient, username: str, password: str, folder: str
) -> list[CatalogItem]:
    """The folders and reports in a catalog folder (data models and the rest
    are left out: only reports can be run)."""
    body = (
        '<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope" '
        'xmlns:v2="http://xmlns.oracle.com/oxp/service/v2"><soap:Body><v2:getFolderContents>'
        f"<v2:folderAbsolutePath>{escape(folder)}</v2:folderAbsolutePath>"
        f"<v2:userID>{escape(username)}</v2:userID><v2:password>{escape(password)}</v2:password>"
        "</v2:getFolderContents></soap:Body></soap:Envelope>"
    ).encode()
    root = _post(client, CATALOG, body)
    items = []
    for element in root.iter():  # type: ignore[attr-defined]
        if element.tag.rsplit("}", 1)[-1] != "item":
            continue
        fields = {c.tag.rsplit("}", 1)[-1]: (c.text or "").strip() for c in element}
        kind = fields.get("type", "").lower()
        if kind in ("folder", "report") and fields.get("absolutePath"):
            name = fields.get("displayName") or fields["absolutePath"]
            items.append(CatalogItem(name, fields["absolutePath"], kind))
    return items


def run_report(
    client: OracleClient,
    username: str,
    password: str,
    path: str,
    params: dict[str, str],
    attribute_format: str = "xlsx",
) -> bytes:
    """The report's output bytes in the requested format."""
    if attribute_format not in ("xlsx", "csv"):
        raise BipError(f"Unsupported report attribute format: {attribute_format}")
    root = _post(client, SERVICE, _report_envelope(path, params, attribute_format))
    data = _find(root, "reportBytes")
    if not data:
        raise BipError("There was no report in the pod's answer")
    try:
        return base64.b64decode(data)
    except binascii.Error as err:
        raise BipError("The report's output could not be read") from err
