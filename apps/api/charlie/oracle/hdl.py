"""The HCM Data Loader REST calls a push makes (plan §5.1 steps 2-5):

    POST dataLoadDataSets/action/uploadFile        the zipped .dat -> ContentId
    POST dataLoadDataSets/action/createFileDataSet ContentId       -> RequestId
    POST dataLoadDataSets/{RequestId}/action/submit   load what was imported
    GET  dataLoadDataSets/{RequestId}              import and load progress
    GET  dataLoadDataSets/{RequestId}/child/messages  what Oracle made of it

The `submit` call is only made for a file that was sent IMPORT_ONLY: the pod
has it in its staging tables and has been asked for nothing else, so the load
is a second submission against the data set rather than a second upload of
the file. Oracle takes LOAD or ROLLBACK there; this sends only LOAD.

Each call is reported to a Recorder - method, path, status, summary, latency,
and what the pod answered - for the Logs page. The answer is carried whole, at
every step and whatever the status, because the summary is this module's
reading of it and a reading is no use when the question is why Oracle said
what it said: "the pod answered 404" on its own has sent more than one person
to read a worker log. `_why` below still reduces an error to one line for the
summary; the line no longer stands in for the body behind it.

What is never reported is the request. The body sent to `uploadFile` is the
customer's .dat in base64 and the Authorization header is the pod's password,
and neither has any business in a log.
Oracle's answers differ between releases (`result` is a bare value on some,
an object on others), so they are read tolerantly; anything this module does
not recognise as finished is treated as still running, never as success.

The counts are read tolerantly for a second reason. Oracle documents
`FileLineImportSuccessCount`, `FileLineImportErrorCount`, `ObjectSuccessCount`
and `ObjectLoadErrorCount` on the data set, and those are what a current pod
answers with; releases have also answered with `ImportSuccessCount`,
`LoadSuccessCount` and their error counterparts. Each count accepts both
spellings, so a pod is never reported as having loaded nothing merely because
it named the field differently.

The messages are the error report (`charlie.services.error_report`). Oracle
can also write the failed lines back as a .dat of their own
(`action/generateFailedLinesFile`), but that file is delivered to the
WebCenter account `hcm$/dataloader$/export$`, needs "Enable Oracle WebCenter
Content Access to Error Files" set on the pod, and Oracle documents no way to
fetch it back by content id. The messages endpoint needs no pod
configuration and carries what the report has to say - the line, the object,
the key and the text - so that is what is asked for.
"""

import base64
import io
import re
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from functools import partial
from typing import Any

import httpx2 as httpx

from charlie.oracle.client import HDL_DATASETS, OracleClient, OracleError, Reply
from charlie.oracle.net import UnsafeTarget

# Oracle ADF REST custom actions take this media type, not application/json.
ACTION = "application/vnd.oracle.adf.action+json"

# What one answer takes in the log. Characters, not bytes: the cut is made
# after decoding so it can never land inside a character. A pod may answer up
# to OracleClient.MAX_BYTES (5 MB), which is a great deal of log for the
# hundredth poll of one data set; this keeps the whole of everything a push
# normally sees and the head of the rare answer that is enormous.
RESPONSE_LIMIT = 256 * 1024


@dataclass(frozen=True)
class Answer:
    """What the pod said, for the log: the text, what it called it, and how
    much of it there was before `RESPONSE_LIMIT` took any of it off."""

    text: str
    content_type: str
    size: int

    @property
    def cut(self) -> bool:
        return len(self.text) < self.size


def answer_of(reply: Reply) -> Answer:
    """`reply` as it goes into the log. Decoded with replacement, so a pod
    answering something that is not UTF-8 is still readable rather than an
    exception in the middle of a push."""
    return Answer(
        text=reply.body.decode("utf-8", "replace")[:RESPONSE_LIMIT],
        content_type=reply.headers.get("content-type", "")[:100],
        size=len(reply.body),
    )


# method, path, status, summary, latency, and the answer - None when there
# was no answer at all (nothing connected, nothing arrived in time).
Recorder = Callable[[str, str, int | None, str, int, "Answer | None"], None]

# DataSetStatusCode values that mean Oracle has finished with the data set.
# ORA_IN_ERROR reads like a state and is a verdict: Oracle's own REST tutorial
# shows it on a finished data set, meaning "Error". Leaving it out was a load
# that polled a finished data set until the six-hour watch gave up on it.
FINISHED_CODES = {
    "ORA_SUCCESS",
    "ORA_ERROR",
    "ORA_IN_ERROR",
    "ORA_WARNING",
    "ORA_STOPPED",
    "ORA_CANCELLED",
}


class HdlError(Exception):
    """Something the pod said or did that stops the step.

    `status` is what the pod answered, or None when nothing arrived at all.
    `retryable` is whether trying the same call again could work - a timeout,
    a 429, a 5xx. A caller that knows more about its own step than this module
    does can read `status` and decide for itself: `charlie.services.push`
    waits out a 404 on a data set Oracle has only just been given.
    """

    def __init__(self, message: str, *, retryable: bool, status: int | None = None) -> None:
        super().__init__(message)
        self.retryable = retryable
        self.status = status


# The message fields the error report is built from, in Oracle's own names.
# Asked for by name rather than taking the whole row: a message carries the
# customer's key and nothing else of their data is wanted here.
MESSAGE_FIELDS = (
    "DatFileName",
    "BusinessObjectDiscriminator",
    "OriginatingProcessCode",
    "FileLine",
    "ConcatenatedUserKey",
    "SourceSystemOwner",
    "SourceSystemId",
    "MessageTypeCode",
    "MessageText",
    "MessageUserDetails",
)
# A page of messages, and the most the report will hold. The client caps a
# reply at 5 MB (`OracleClient.MAX_BYTES`), which a page of this size is
# comfortably under even when every message is long.
MESSAGE_PAGE = 200
MAX_MESSAGES = 5_000
ERROR_CODES = {"ERROR", "ORA_ERROR", "FAILURE"}
WARNING_CODES = {"WARNING", "ORA_WARNING", "WARN"}


@dataclass(frozen=True)
class DataSetStatus:
    code: str
    finished: bool
    import_percent: int
    load_percent: int
    imported: int
    loaded: int
    errors: int
    # The import's own errors, apart from the load's. What tells "nothing
    # imported, so nothing can load" from "still importing".
    import_errors: int = 0
    # Set when the counts said it was over and the status code did not, so
    # the Logs page says which decided it and an unrecognised code is seen
    # rather than waited on.
    finished_by_counts: bool = False


@dataclass(frozen=True)
class Message:
    """One thing Oracle has to say about one line of the file."""

    dat_file: str
    business_object: str
    process: str
    line: int
    user_key: str
    source_system_owner: str
    source_system_id: str
    kind: str  # MessageTypeCode: ERROR, WARNING, INFORMATION, ...
    text: str
    details: str

    @property
    def is_error(self) -> bool:
        return self.kind.strip().upper() in ERROR_CODES

    @property
    def is_warning(self) -> bool:
        return self.kind.strip().upper() in WARNING_CODES


def zip_dat(file_name: str, data: bytes) -> bytes:
    """The zip HDL expects, holding the .dat. Fixed timestamp: same input,
    same bytes."""
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as z:
        info = zipfile.ZipInfo(file_name, date_time=(2000, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        z.writestr(info, data)
    return buffer.getvalue()


# How much of Oracle's reason is carried into the message and the log. Long
# enough for a sentence and a code, short enough that a stack trace in a body
# does not become the error.
WHY_LIMIT = 300
# Where Oracle ADF REST puts its sentence, best first: `detail` is the one
# that says something, and `title` is usually only the HTTP reason again.
WHY_FIELDS = ("detail", "message", "title")


def _flat(value: object) -> str:
    return " ".join(str(value).split())


def _why(reply: Reply) -> str:
    """What the pod said was wrong, in one line, or "" if it said nothing.

    Read field by field rather than passed through whole: an error body is
    the one body worth reporting, and it is still a body. One sentence, then
    anything Oracle listed under it, then its error code - a code is worth
    carrying because it is what an Oracle support note is indexed by.

    A reply that is not JSON contributes its text, flattened and trimmed the
    same way: some pods answer a 401 with an HTML sign-in page, and the
    sentence in that is more use than none of it.
    """
    payload = reply.json()
    if not isinstance(payload, dict):
        # `json()` gives None for a body that is not JSON at all; a body that
        # is JSON but not an object says nothing this knows how to read.
        if payload is not None:
            return ""
        # Not JSON: a pod answering with its sign-in page is the common one.
        # The tags are dropped so what is left is the sentence in it.
        text = _flat(re.sub(r"<[^>]*>", " ", reply.body.decode("utf-8", "replace")))
        return text[: WHY_LIMIT - 1] + "…" if len(text) > WHY_LIMIT else text

    said: list[str] = []
    for field in WHY_FIELDS:
        value = payload.get(field)
        if isinstance(value, (str, int)) and _flat(value):
            said.append(_flat(value))
            break
    # Several things wrong with one request arrive as a list of them.
    details = payload.get("o:errorDetails")
    if isinstance(details, list):
        said.extend(
            _flat(item["detail"])
            for item in details
            if isinstance(item, dict) and _flat(item.get("detail", ""))
        )
    code = payload.get("o:errorCode")
    if isinstance(code, (str, int)) and _flat(code):
        said.append(_flat(code))

    seen: list[str] = []
    for line in said:  # `title` can repeat `detail`, and a list can repeat both
        if line not in seen:
            seen.append(line)
    why = " · ".join(seen)
    return why[: WHY_LIMIT - 1] + "…" if len(why) > WHY_LIMIT else why


def _call(record: Recorder, method: str, path: str, send: Callable[[], Reply]) -> Reply:
    try:
        reply = send()
    except UnsafeTarget as err:
        record(method, path, None, str(err), 0, None)
        raise HdlError(str(err), retryable=False) from err
    except OracleError as err:
        record(method, path, None, str(err), 0, None)
        raise HdlError(str(err), retryable=False) from err
    except httpx.TimeoutException as err:
        record(method, path, None, "No answer in time", 0, None)
        raise HdlError("The pod did not answer in time", retryable=True) from err
    except httpx.TransportError as err:
        record(method, path, None, "Could not connect", 0, None)
        raise HdlError("Could not connect to the pod", retryable=True) from err
    if reply.status >= 400:
        why = _why(reply)
        said = f"{reply.status} from the pod" + (f": {why}" if why else "")
        record(method, path, reply.status, said, reply.elapsed_ms, answer_of(reply))
        retryable = reply.status == 429 or reply.status >= 500
        raise HdlError(
            f"The pod answered {reply.status}" + (f" — {why}" if why else ""),
            retryable=retryable,
            status=reply.status,
        )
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
    record(
        "POST", path, reply.status, f"ContentId {content_id}", reply.elapsed_ms, answer_of(reply)
    )
    return content_id


def create_data_set(
    client: OracleClient,
    record: Recorder,
    content_id: str,
    file_action: str = "IMPORT_AND_LOAD",
) -> str:
    """The data set for a file already in UCM, and what Oracle should do with it.

    `file_action` is HDL's own parameter: IMPORT_AND_LOAD imports the file and
    loads it, IMPORT_ONLY stops at the pod's staging tables. It goes in the
    log line as well as the body, because which of the two was asked for is
    the first thing anybody reading a data set afterwards needs to know.
    """
    path = f"{HDL_DATASETS}/action/createFileDataSet"
    body = {"contentId": content_id, "fileAction": file_action}
    reply = _call(record, "POST", path, lambda: client.post_action(path, body, ACTION))
    request_id = _result(reply, "RequestId")
    record(
        "POST",
        path,
        reply.status,
        f"RequestId {request_id} · {file_action}",
        reply.elapsed_ms,
        answer_of(reply),
    )
    return request_id


def submit_load(client: OracleClient, record: Recorder, request_id: str) -> None:
    """Load a data set the pod has already imported.

    The second half of an IMPORT_ONLY push. The file is in the staging tables
    and Oracle has said what it makes of every line of it, so this needs no
    file and no second upload - only the data set's own id.

    Oracle documents `fileAction` here as LOAD or ROLLBACK. Only LOAD is ever
    sent: a rollback undoes records that are already in the application, and
    that does not belong behind a button on the same card as a load.

    The answer carries a RequestId of its own - the process this started -
    which is not kept. The data set goes on being polled by the id it was
    created with, which is the id its messages and its progress hang off.
    """
    path = f"{HDL_DATASETS}/{request_id}/action/submit"
    body = {"fileAction": "LOAD"}
    reply = _call(record, "POST", path, lambda: client.post_action(path, body, ACTION))
    record(
        "POST",
        path,
        reply.status,
        f"RequestId {request_id} · LOAD",
        reply.elapsed_ms,
        answer_of(reply),
    )


def _int(payload: dict[str, Any], *keys: str) -> int:
    """The first of these fields the pod answered with, as a number.

    Several names per count on purpose: see the module docstring. A field
    that is present but not a number is passed over rather than read as zero,
    so a release that answers "12 of 40" in one field and 12 in another is
    read from the one that means it.
    """
    for key in keys:
        value = payload.get(key)
        if value is None:
            continue
        try:
            return int(value)
        except (TypeError, ValueError):
            continue
    return 0


def _text(payload: dict[str, Any], key: str) -> str:
    value = payload.get(key)
    return "" if value is None else str(value).strip()


def data_set_status(client: OracleClient, record: Recorder, request_id: str) -> DataSetStatus:
    path = f"{HDL_DATASETS}/{request_id}"
    reply = _call(record, "GET", path, lambda: client.get(path, {"onlyData": "true"}))
    payload = reply.json()
    payload = payload if isinstance(payload, dict) else {}
    code = str(payload.get("DataSetStatusCode") or "")
    import_percent = _int(payload, "ImportPercentageComplete")
    imported = _int(payload, "FileLineImportSuccessCount", "ImportSuccessCount")
    import_errors = _int(payload, "FileLineImportErrorCount", "ImportErrorCount")
    # A file whose every line failed to import has nothing left that could
    # load, whatever the status code says. The codes are an allow-list on
    # purpose - a data set wrongly called finished is one whose customer
    # records get wiped while Oracle is still loading them - so this is the
    # one case that does not need the list to be right, because there is
    # provably nothing left to wait for.
    spent = import_percent >= 100 and imported == 0 and import_errors > 0
    status = DataSetStatus(
        code=code,
        finished=code in FINISHED_CODES or spent,
        import_percent=import_percent,
        load_percent=_int(payload, "LoadPercentageComplete"),
        imported=imported,
        loaded=_int(payload, "ObjectSuccessCount", "LoadSuccessCount"),
        errors=_int(payload, "ObjectLoadErrorCount", "LoadErrorCount") + import_errors,
        import_errors=import_errors,
        finished_by_counts=spent and code not in FINISHED_CODES,
    )
    summary = f"DataSetStatusCode {code or 'unknown'}"
    if status.finished_by_counts:
        summary += (
            f" · not a finished code, but {import_errors} of {import_errors} lines failed to import"
        )
    if status.finished:
        summary += f" · LoadSuccessCount {status.loaded} · errors {status.errors}"
    else:
        summary += f" · import {status.import_percent}% · load {status.load_percent}%"
    record("GET", path, reply.status, summary, reply.elapsed_ms, answer_of(reply))
    return status


def _message(row: dict[str, Any]) -> Message:
    return Message(
        dat_file=_text(row, "DatFileName"),
        business_object=_text(row, "BusinessObjectDiscriminator"),
        process=_text(row, "OriginatingProcessCode"),
        line=_int(row, "FileLine"),
        user_key=_text(row, "ConcatenatedUserKey"),
        source_system_owner=_text(row, "SourceSystemOwner"),
        source_system_id=_text(row, "SourceSystemId"),
        kind=_text(row, "MessageTypeCode"),
        text=_text(row, "MessageText"),
        details=_text(row, "MessageUserDetails"),
    )


def data_set_messages(
    client: OracleClient,
    record: Recorder,
    request_id: str,
    *,
    limit: int = MAX_MESSAGES,
) -> tuple[list[Message], bool]:
    """Everything Oracle had to say about this data set, and whether there was
    more of it than `limit`.

    A page at a time, in file order, until the pod says there is no more or
    the cap is reached. Each page is one recorded call, so the Logs page shows
    what was asked for and how long it took, the way every other HDL call
    does.

    A pod that answers something this cannot read is not an error: a load is
    not undone by an unreadable report. The rows that did read come back, and
    `charlie.services.push` says in the step's detail what happened.
    """
    path = f"{HDL_DATASETS}/{request_id}/child/messages"
    found: list[Message] = []
    truncated = False
    while len(found) < limit:
        page = min(MESSAGE_PAGE, limit - len(found))
        params = {
            "onlyData": "true",
            "orderBy": "DatFileName,FileLine",
            "fields": ",".join(MESSAGE_FIELDS),
            "limit": str(page),
            "offset": str(len(found)),
        }
        # partial, not a closure: the params are this page's, and a lambda
        # would read whatever the variable held by the time it ran.
        reply = _call(record, "GET", path, partial(client.get, path, params))
        payload = reply.json()
        payload = payload if isinstance(payload, dict) else {}
        items = payload.get("items")
        rows = [row for row in items if isinstance(row, dict)] if isinstance(items, list) else []
        found.extend(_message(row) for row in rows)
        more = bool(payload.get("hasMore")) and bool(rows)
        record(
            "GET",
            path,
            reply.status,
            f"{len(rows)} message(s){' · more to come' if more else ''}",
            reply.elapsed_ms,
            answer_of(reply),
        )
        if not more:
            break
        truncated = len(found) >= limit
    return found, truncated
