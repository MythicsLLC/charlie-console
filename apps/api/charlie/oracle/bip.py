"""BI Publisher on a pod (plan §5.2): running a report, and listing a catalog
folder. Answers are parsed with defusedxml: the pod's XML is untrusted input.

A report is asked for in the way Oracle documents for Fusion first:

1. ExternalReportWSSService — SOAP 1.2, the PublicReportService namespace,
   and HTTP Basic authentication (the pinned OracleClient sends it). No
   credentials in the envelope.

If that service refuses the account or is not there (401, 403, 404, or a
security fault), the older v2 service is tried:

2. v2/ReportService — SOAP 1.1 (text/xml + SOAPAction), the v2 namespace,
   with userID and password in the body.

A report fault (a missing report, a bad parameter) is not retried: the other
service would say the same. When both refuse, the error says what each one
answered and what the account needs; it never contains the password.
"""

import base64
import binascii
from dataclasses import dataclass
from xml.sax.saxutils import escape

import httpx2 as httpx
from defusedxml import ElementTree

from charlie.oracle.client import OracleClient, OracleError, Reply
from charlie.oracle.net import UnsafeTarget

WSS_SERVICE = "/xmlpserver/services/ExternalReportWSSService"
V2_SERVICE = "/xmlpserver/services/v2/ReportService"
CATALOG = "/xmlpserver/services/v2/CatalogService"
SOAP12 = "http://www.w3.org/2003/05/soap-envelope"
SOAP11 = "http://schemas.xmlsoap.org/soap/envelope/"
PUBLIC_REPORT = "http://xmlns.oracle.com/oxp/service/PublicReportService"
V2 = "http://xmlns.oracle.com/oxp/service/v2"
FORMATS = ("xlsx", "csv")
REFUSED = (401, 403, 404)
SECURITY_WORDS = ("security", "authenticat", "authoriz", "accessdenied", "not have access")


class BipError(Exception):
    """Why a report could not be run, in a sentence."""


class Refused(BipError):
    """The service turned the account (or the request) away; another may not."""


@dataclass(frozen=True)
class CatalogItem:
    name: str
    path: str
    kind: str  # folder | report


# ------------------------------------------------------------- envelopes
def _params(prefix: str, params: dict[str, str]) -> str:
    if not params:
        return ""
    items = "".join(
        f"<{prefix}:item><{prefix}:name>{escape(name)}</{prefix}:name>"
        f"<{prefix}:values><{prefix}:item>{escape(str(value))}</{prefix}:item></{prefix}:values>"
        f"</{prefix}:item>"
        for name, value in params.items()
    )
    return (
        f"<{prefix}:parameterNameValues><{prefix}:listOfParamNameValues>{items}"
        f"</{prefix}:listOfParamNameValues></{prefix}:parameterNameValues>"
    )


def _request(prefix: str, path: str, params: dict[str, str], fmt: str) -> str:
    return (
        f"<{prefix}:reportRequest>"
        f"<{prefix}:attributeFormat>{fmt}</{prefix}:attributeFormat>"
        f"{_params(prefix, params)}"
        f"<{prefix}:reportAbsolutePath>{escape(path)}</{prefix}:reportAbsolutePath>"
        f"<{prefix}:sizeOfDataChunkDownload>-1</{prefix}:sizeOfDataChunkDownload>"
        f"</{prefix}:reportRequest>"
    )


def _wss_envelope(path: str, params: dict[str, str], fmt: str) -> bytes:
    return (
        f'<soap:Envelope xmlns:soap="{SOAP12}" xmlns:pub="{PUBLIC_REPORT}">'
        "<soap:Header/><soap:Body><pub:runReport>"
        f"{_request('pub', path, params, fmt)}"
        "</pub:runReport></soap:Body></soap:Envelope>"
    ).encode()


def _v2_envelope(
    username: str, password: str, path: str, params: dict[str, str], fmt: str
) -> bytes:
    return (
        f'<soap:Envelope xmlns:soap="{SOAP11}" xmlns:v2="{V2}"><soap:Header/>'
        f"<soap:Body><v2:runReport>{_request('v2', path, params, fmt)}"
        f"<v2:userID>{escape(username)}</v2:userID><v2:password>{escape(password)}</v2:password>"
        "</v2:runReport></soap:Body></soap:Envelope>"
    ).encode()


# ---------------------------------------------------------------- answers
def _find(root: object, local: str) -> str | None:
    for element in root.iter():  # type: ignore[attr-defined]
        if element.tag.rsplit("}", 1)[-1] == local and element.text:
            return str(element.text).strip()
    return None


def _send(client: OracleClient, service: str, body: bytes, soap12: bool) -> Reply:
    if soap12:
        kind, headers = "application/soap+xml; charset=UTF-8", {"Accept": "application/soap+xml"}
    else:
        kind, headers = "text/xml; charset=UTF-8", {"SOAPAction": '""', "Accept": "text/xml"}
    try:
        return client.post(service, body, kind, headers=headers)
    except (UnsafeTarget, OracleError) as err:
        raise BipError(str(err)) from err
    except httpx.TimeoutException as err:
        minutes = client.read_seconds / 60
        waited = f"{minutes:g} minutes" if minutes >= 1 else f"{client.read_seconds:g} seconds"
        raise BipError(f"The pod was still running the report after {waited}") from err
    except httpx.TransportError as err:
        raise BipError(f"Could not connect to {client.host}") from err


def _answer(reply: Reply, service: str, secret: str) -> object:
    """The parsed answer; Refused or BipError with the pod's own reason."""
    name = service.rsplit("/services/", 1)[-1]
    try:
        root = ElementTree.fromstring(reply.body)
    except ElementTree.ParseError:
        root = None
    fault = (_find(root, "Text") or _find(root, "faultstring")) if root is not None else None
    if fault:
        reason = fault.rsplit(": ", 1)[-1]
        if secret:
            reason = reason.replace(secret, "***")
        if any(word in fault.lower() for word in SECURITY_WORDS):
            raise Refused(f"{name}: {reason}")
        raise BipError(f"BI Publisher: {reason}")
    if reply.status in REFUSED:
        challenge = reply.headers.get("www-authenticate", "")
        detail = f" ({challenge})" if challenge else ""
        raise Refused(f"{name} answered {reply.status}{detail}")
    if reply.status >= 400:
        raise BipError(f"BI Publisher {name} answered {reply.status}")
    if root is None:
        raise BipError("There was no report in the pod's answer (not SOAP)")
    return root


def _bytes(root: object) -> bytes:
    data = _find(root, "reportBytes")
    if not data:
        raise BipError("There was no report in the pod's answer")
    try:
        return base64.b64decode(data)
    except binascii.Error as err:
        raise BipError("The report's output could not be read") from err


# ------------------------------------------------------------------- calls
def run_report(
    client: OracleClient,
    username: str,
    password: str,
    path: str,
    params: dict[str, str],
    attribute_format: str = "xlsx",
) -> bytes:
    """The report's output in `attribute_format` (xlsx or csv)."""
    if attribute_format not in FORMATS:
        raise BipError(f"Unsupported report format: {attribute_format} (use xlsx or csv)")
    try:
        reply = _send(client, WSS_SERVICE, _wss_envelope(path, params, attribute_format), True)
        return _bytes(_answer(reply, WSS_SERVICE, password))
    except Refused as first:
        body = _v2_envelope(username, password, path, params, attribute_format)
        try:
            reply = _send(client, V2_SERVICE, body, False)
            return _bytes(_answer(reply, V2_SERVICE, password))
        except Refused as second:
            raise BipError(
                f"BI Publisher refused {username}: {first}; {second}. The account needs a "
                "BI Publisher role that can run reports (for example BI Consumer, or a role "
                f"with the Run Report privilege) and read access to {path}."
            ) from second


def list_folder(
    client: OracleClient, username: str, password: str, folder: str
) -> list[CatalogItem]:
    """The folders and reports in a catalog folder (data models and the rest
    are left out: only reports can be run). v2 CatalogService, SOAP 1.1."""
    body = (
        f'<soap:Envelope xmlns:soap="{SOAP11}" xmlns:v2="{V2}"><soap:Header/>'
        "<soap:Body><v2:getFolderContents>"
        f"<v2:folderAbsolutePath>{escape(folder)}</v2:folderAbsolutePath>"
        f"<v2:userID>{escape(username)}</v2:userID><v2:password>{escape(password)}</v2:password>"
        "</v2:getFolderContents></soap:Body></soap:Envelope>"
    ).encode()
    try:
        root = _answer(_send(client, CATALOG, body, False), CATALOG, password)
    except Refused as err:
        raise BipError(
            f"BI Publisher refused {username}: {err}. The account needs a BI Publisher role "
            "that can read the catalog."
        ) from err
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
