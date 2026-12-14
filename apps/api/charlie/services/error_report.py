"""Oracle's own account of a load, as a workbook: the error report.

The console already builds one error report, before the file is sent: the
records a validation flagged, so the customer can fix them
(`charlie.services.failures`). This is the other half, after the file is
sent: what HCM Data Loader itself made of each line - the lines that would not
import, the objects that would not load, and the message Oracle raised for
each one.

It is built here rather than asked of Oracle as a file on purpose. Oracle can
write the failed lines back as a .dat
(`dataLoadDataSets/{id}/action/generateFailedLinesFile`), but it leaves the
result in the WebCenter account `hcm$/dataloader$/export$` and documents no
way to fetch it back by content id, so the console would be telling an
analyst about a file nobody here can open. The messages endpoint needs no pod
configuration, and a workbook built from it opens in the thing every analyst
on this project already has open.

One sheet, in file order within each .dat, with the errors ahead of the
warnings: whoever opens this is looking for what stopped the load, and should
not have to filter for it.
"""

import io
from dataclasses import dataclass

from openpyxl import Workbook

from charlie.oracle.hdl import Message
from charlie.services import workbook

SHEET = "Load messages"
HEADERS = (
    "File",
    "Line",
    "Business object",
    "Message type",
    "Message",
    "Details",
    "User key",
    "Source system owner",
    "Source system ID",
    "Raised by",
)


@dataclass(frozen=True)
class Report:
    data: bytes
    rows: int
    errors: int
    warnings: int


def _order(message: Message) -> tuple[str, int, int]:
    """Errors before warnings before the rest, and by line within each."""
    rank = 0 if message.is_error else 1 if message.is_warning else 2
    return message.dat_file, rank, message.line


def build(
    messages: list[Message],
    *,
    business_object: str,
    request_id: str,
    truncated: bool = False,
) -> Report:
    """The messages as an .xlsx, and what they add up to.

    An empty list is still a report. A load that finished clean has nothing to
    say and the file says so, which is a different thing from no report
    having been fetched - that is `LoadArchive.report_error`.

    `truncated` says Oracle had more messages than `hdl.MAX_MESSAGES`. The
    file says so on its last line, because the one place a reader can be
    told they are not looking at all of it is the file itself.
    """
    book = Workbook(write_only=True)
    sheet = book.create_sheet(title=SHEET)
    # Oracle quotes the customer's own keys back in these messages, so the
    # rows go in as values and never as formulas (`workbook.cell`).
    sheet.append(workbook.row(sheet, [f"{business_object} · HDL data set {request_id}"]))
    sheet.append([])
    sheet.append(workbook.row(sheet, HEADERS))

    errors = warnings = 0
    for message in sorted(messages, key=_order):
        errors += 1 if message.is_error else 0
        warnings += 1 if message.is_warning else 0
        sheet.append(
            workbook.row(
                sheet,
                [
                    message.dat_file,
                    message.line or "",
                    message.business_object,
                    message.kind,
                    message.text,
                    message.details,
                    message.user_key,
                    message.source_system_owner,
                    message.source_system_id,
                    message.process,
                ],
            )
        )
    if not messages:
        sheet.append(["Oracle raised no messages for this data set."])
    if truncated:
        sheet.append([])
        sheet.append(
            [
                f"Oracle had more than {len(messages)} messages for this data set; "
                "these are the first of them. The rest are on the data set in the pod."
            ]
        )

    buffer = io.BytesIO()
    book.save(buffer)
    return Report(data=buffer.getvalue(), rows=len(messages), errors=errors, warnings=warnings)


def file_name(business_object: str, request_id: str) -> str:
    """`Worker_300101_errors.xlsx`: the object, the data set, and what it is."""
    stem = business_object.replace(" ", "") or "load"
    return f"{stem}_{request_id or 'dataset'}_errors.xlsx"
