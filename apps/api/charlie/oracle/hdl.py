"""The three HCM Data Loader REST calls a push makes (plan §5.1 steps 2–4):

    POST dataLoadDataSets/action/uploadFile        the zipped .dat -> ContentId
    POST dataLoadDataSets/action/createFileDataSet ContentId       -> RequestId
    GET  dataLoadDataSets/{RequestId}              import and load progress

Each call is reported to a Recorder (method, path, status, summary, latency)
for the Logs page. Bodies, the file and credentials are never reported.
Oracle's answers differ between releases (`result` is a bare value on some,
an object on others), so they are read tolerantly; anything this module does
not recognise as finished is treated as still running, never as success.
"""

import base64
import io
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import httpx2 as httpx

from charlie.oracle.client import HDL_DATASETS, OracleClient, OracleError, Reply
from charlie.oracle.net import UnsafeTarget

# Oracle ADF REST custom actions take this media type, not application/json.
ACTION = "application/vnd.oracle.adf.action+json"

Recorder = Callable[[str, str, int | None, str, int], None]

# DataSetStatusCode values that mean Oracle has finished with the data set.
FINISHED_CODES = {"ORA_SUCCESS", "ORA_ERROR", "ORA_WARNING", "ORA_STOPPED", "ORA_CANCELLED"}


class HdlError(Exception):
    def __init__(self, message: str, *, retryable: bool) -> None:
        super().__init__(message)
        self.retryable = retryable


@dataclass(frozen=True)
class DataSetStatus:
    code: str
    finished: bool
    import_percent: int
    load_percent: int
    imported: int
    loaded: int
    errors: int


def zip_dat(file_name: str, data: bytes) -> bytes:
    """The zip HDL expects, holding the .dat. Fixed timestamp: same input,
    same bytes."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as z:
        info = zipfile.ZipInfo(file_name, date_time=(2000, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, data)
    return buffer.getvalue()


def _call(record: Recorder, method: str, path: str, send: Callable[[], Reply]) -> Reply:
    try:
        reply = send()
    except UnsafeTarget as err:
        record(method, path, None, str(err), 0)
        raise HdlError(str(err), retryable=False) from err
    except OracleError as err:
        record(method, path, None, str(err), 0)
        raise HdlError(str(err), retryable=False) from err
    except httpx.TimeoutException as err:
        record(method, path, None, "No answer in time", 0)
        raise HdlError("The pod did not answer in time", retryable=True) from err
    except httpx.TransportError as err:
        record(method, path, None, "Could not connect", 0)
        raise HdlError("Could not connect to the pod", retryable=True) from err
    if reply.status >= 400:
        record(method, path, reply.status, f"{reply.status} from the pod", reply.elapsed_ms)
        retryable = reply.status == 429 or reply.status >= 500
        raise HdlError(f"The pod answered {reply.status}", retryable=retryable)
    return reply


def _result(reply: Reply, key: str) -> str:
    payload = reply.json()
    value: Any = payload.get("result", payload) if isinstance(payload, dict) else None
    if isinstance(value, dict):
        value = value.get(key) or value.get(key[0].lower() + key[1:])
    if isinstance(value, (str, int)) and str(value).strip():
        return str(value).strip()
    raise HdlError(f"The pod's answer had no {key}", retryable=False)


def upload_file(client: OracleClient, record: Recorder, zip_name: str, zipped: bytes) -> str:
    path = f"{HDL_DATASETS}/action/uploadFile"
    body = {"content": base64.b64encode(zipped).decode(), "fileName": zip_name}
    reply = _call(record, "POST", path, lambda: client.post_action(path, body, ACTION))
    content_id = _result(reply, "ContentId")
    record("POST", path, reply.status, f"ContentId {content_id}", reply.elapsed_ms)
    return content_id


def create_data_set(client: OracleClient, record: Recorder, content_id: str) -> str:
    path = f"{HDL_DATASETS}/action/createFileDataSet"
    body = {"contentId": content_id, "fileAction": "IMPORT_AND_LOAD"}
    reply = _call(record, "POST", path, lambda: client.post_action(path, body, ACTION))
    request_id = _result(reply, "RequestId")
    record(
        "POST", path, reply.status, f"RequestId {request_id} · IMPORT_AND_LOAD", reply.elapsed_ms
    )
    return request_id


def _int(payload: dict[str, Any], key: str) -> int:
    value = payload.get(key)
    try:
        return int(value) if value is not None else 0
    except (TypeError, ValueError):
        return 0


def data_set_status(client: OracleClient, record: Recorder, request_id: str) -> DataSetStatus:
    path = f"{HDL_DATASETS}/{request_id}"
    reply = _call(record, "GET", path, lambda: client.get(path, {"onlyData": "true"}))
    payload = reply.json()
    payload = payload if isinstance(payload, dict) else {}
    code = str(payload.get("DataSetStatusCode") or "")
    status = DataSetStatus(
        code=code,
        finished=code in FINISHED_CODES,
        import_percent=_int(payload, "ImportPercentageComplete"),
        load_percent=_int(payload, "LoadPercentageComplete"),
        imported=_int(payload, "ImportSuccessCount"),
        loaded=_int(payload, "LoadSuccessCount"),
        errors=_int(payload, "LoadErrorCount") + _int(payload, "ImportErrorCount"),
    )
    summary = f"DataSetStatusCode {code or 'unknown'}"
    if status.finished:
        summary += f" · LoadSuccessCount {status.loaded} · errors {status.errors}"
    else:
        summary += f" · import {status.import_percent}% · load {status.load_percent}%"
    record("GET", path, reply.status, summary, reply.elapsed_ms)
    return status
