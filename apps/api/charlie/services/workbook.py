"""Reading Customer Data workbooks (.xlsx), and writing cells back safely.

Customer workbooks hold personal data from outside Mythics, so they are
treated as untrusted:
- the file must really be an .xlsx (a zip with the workbook part), within
  size and expansion limits (no zip bombs);
- XML is parsed through defusedxml (openpyxl uses it when installed);
- only the shape of each sheet is stored in the database (name, headers,
  row count), never cell values, and nothing here logs contents.

The column names are found by looking for the component's attribute names
rather than by taking the top row: a customer data template carries a title, a
description and a row of hints above them, so they sit on row 4, while an
extract has them on row 1 (`_header_row`).
"""

import io
import re
import zipfile
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any

import defusedxml  # noqa: F401  (openpyxl hardens its XML parsing when this is importable)
from fastapi import HTTPException, status
from openpyxl import load_workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE

MAX_UPLOAD_BYTES = 25 * 1024 * 1024
MAX_EXPANDED_BYTES = 250 * 1024 * 1024
MAX_ZIP_ENTRIES = 2_000
MAX_ROWS = 200_000
MAX_COLUMNS = 500
# How far down a sheet the attribute names are looked for. A customer data
# template carries a title, a description and a hint row above them, so they
# land on row 4; a plain extract puts them on row 1. Ten is well past both and
# short of anywhere a header row could sensibly hide.
SCAN_ROWS = 10


def bad(message: str) -> HTTPException:
    return HTTPException(status.HTTP_400_BAD_REQUEST, message)


def printable(value: Any) -> Any:
    """Text with the characters the .xlsx format has no place for taken out.

    Excel's XML cannot hold most control characters, and openpyxl refuses the
    whole cell rather than write one: `IllegalCharacterError`, raised while
    the workbook is being built, which fails the request that was building
    it. One stray character in one rule's description is therefore not a
    worse-looking cell - it is an export that answers 500 and a browser that
    says "Failed", with nothing to say which of four hundred rules carries
    it.

    They arrive by the usual road: text pasted out of a PDF, an email, a Word
    document or a terminal, which is how every rule's SQL and reason is
    written. Tab, newline and carriage return are not among them - the format
    takes all three, and a reason typed on three lines must stay on three.

    Replaced with a space rather than dropped: `SELECT 1<VT>FROM dual` is two
    words with a break between them, and deleting the break welds them into
    `1FROM`.
    """
    return ILLEGAL_CHARACTERS_RE.sub(" ", value) if isinstance(value, str) else value


def cell(sheet: Any, value: Any = None) -> Any:
    """A cell for a write-only sheet that Excel will not run as a formula.

    openpyxl reads a leading `=` as the author's intent and writes the cell
    as `<f>`, which Excel evaluates on open. Every workbook this server
    builds is made of values that came from a customer's own spreadsheet -
    the failed records, the transformed sheet, the transformation template,
    the error report - and all four are downloaded and sent back to that
    customer. A cell holding `=cmd|' /C calc'!A0` therefore arrived as text
    and left as a live formula, in a file carrying Mythics' name.

    The value is kept exactly as it was typed and the cell is declared a
    string, so the customer still reads what they wrote. CSV exports take
    the same care in `charlie.routers.audit`, where a leading apostrophe is
    the only way to say it.
    """
    made = WriteOnlyCell(sheet, value=printable(value))
    if made.data_type == "f":
        made.data_type = "s"
    return made


def row(sheet: Any, values: Iterable[Any]) -> list[Any]:
    """One row of such cells, for `sheet.append`."""
    return [cell(sheet, value) for value in values]


def normalize(name: str) -> str:
    """Compare names loosely: case, spaces, underscores and dashes don't matter.

    For the HDL templates Oracle ships, where a block's component is written
    the way that file writes it. The customer's own workbook is matched
    exactly instead (`exact`).
    """
    return re.sub(r"[\s_\-]+", "", str(name or "")).lower()


def exact(name: Any) -> str:
    """A name as written, for matching that has to be exact.

    A sheet fills a component and a column fills an attribute when the names
    are the same name - not when they look alike. Matching loosely meant
    `Person Number` filled `PersonNumber`, which is kind until two columns
    differ only by a space and one silently takes the other's place; and the
    customer data template carries the attribute names on row 3 exactly as
    the catalog spells them, so there is nothing to be kind about.

    Surrounding whitespace is still trimmed. A trailing space in a
    spreadsheet cell is invisible to whoever typed it and is not a different
    name; a space in the middle of one is.
    """
    return str(name if name is not None else "").strip()


def check_zip(data: bytes) -> None:
    if not zipfile.is_zipfile(io.BytesIO(data)):
        raise bad(
            "That is not an .xlsx workbook (older .xls files aren't supported; save as .xlsx)"
        )
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > MAX_ZIP_ENTRIES:
            raise bad("The workbook has too many parts to be a normal spreadsheet")
        if sum(e.file_size for e in entries) > MAX_EXPANDED_BYTES:
            raise bad("The workbook expands to more than 250 MB; split it up")
        names = {e.filename for e in entries}
        if "xl/workbook.xml" not in names:
            raise bad("That is not an .xlsx workbook")


@dataclass
class Sheet:
    name: str
    headers: list[str]
    rows: int

    def as_json(self) -> dict[str, Any]:
        return {"name": self.name, "columns": self.headers, "rows": self.rows}


@dataclass
class SheetData:
    headers: list[str]
    rows: list[list[Any]] = field(default_factory=list)


def _header(values: tuple[Any, ...]) -> list[str]:
    return [str(v).strip() if v is not None else "" for v in values][:MAX_COLUMNS]


def _open(data: bytes) -> Any:
    check_zip(data)
    try:
        return load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as err:  # openpyxl raises many types for malformed files
        raise bad("The workbook could not be read; open and save it again in Excel") from err


def _header_row(ws: Any, wanted: set[str] | None, label: str = "") -> tuple[int, list[str]]:
    """Where the sheet's column names are, and what they say.

    The names are looked for rather than assumed to be at the top. A customer
    data template opens with a title, a description and a row of hints, and
    the exact attribute names are on row 4; an extract someone pasted together
    has them on row 1. Matching them against the attributes the component
    actually has finds either, and finds it for a reason - a positional rule
    would read a template's title row, or an extract's fourth record, as the
    column names and load nonsense from then on.

    `wanted` is those attribute names, as written. Without them - a sheet that
    belongs to no component, a workbook that is not customer data - the first
    non-empty row is the header, which is what this always did.
    """
    rows = []
    for index, row in enumerate(ws.iter_rows(values_only=True)):
        if index >= SCAN_ROWS:
            break
        if any(v not in (None, "") for v in row):
            rows.append((index, row))
    if not rows:
        return -1, []
    if not wanted:
        return rows[0][0], _header(rows[0][1])

    def score(row: tuple[Any, ...]) -> int:
        return sum(1 for value in row if value not in (None, "") and exact(value) in wanted)

    index, row = max(rows, key=lambda pair: (score(pair[1]), -pair[0]))
    if not score(row):
        found = ", ".join(c for c in _header(rows[0][1])[:6] if c) or "nothing"
        raise bad(
            f"No row in the first {SCAN_ROWS} of the {label or ws.title} sheet holds its "
            f"attribute names. The topmost row holds: {found}."
        )
    return index, _header(row)


def read_shapes(data: bytes, attributes: dict[str, set[str]] | None = None) -> list[Sheet]:
    """Every sheet's name, column names and row count.

    `attributes` is what each component is known to have, by sheet name as
    written, so the column names can be found rather than assumed
    (`_header_row`).
    """
    book = _open(data)
    wanted = attributes or {}
    try:
        sheets: list[Sheet] = []
        for ws in book.worksheets:
            start, headers = _header_row(ws, wanted.get(exact(ws.title)), str(ws.title))
            rows = 0
            if start >= 0:
                for index, row in enumerate(ws.iter_rows(values_only=True)):
                    if index > start and any(v not in (None, "") for v in row):
                        rows += 1
                        if rows > MAX_ROWS:
                            raise bad(f"Sheet {ws.title} has more than {MAX_ROWS} rows")
            sheets.append(Sheet(name=str(ws.title), headers=[h for h in headers if h], rows=rows))
        if not sheets:
            raise bad("The workbook has no sheets")
        return sheets
    finally:
        book.close()


def read_sheet(data: bytes, sheet_name: str, attributes: set[str] | None = None) -> SheetData:
    """One sheet's column names and the rows under them. `attributes` is what
    the component has, so the header row is found and not assumed."""
    book = _open(data)
    try:
        ws = next((w for w in book.worksheets if w.title == sheet_name), None)
        if ws is None:
            raise bad(f"The workbook no longer has a sheet named {sheet_name}")
        start, headers = _header_row(ws, attributes, sheet_name)
        out = SheetData(headers=headers)
        for index, row in enumerate(ws.iter_rows(values_only=True)):
            if index > start and any(v not in (None, "") for v in row):
                out.rows.append(list(row[: len(headers)]))
        return out
    finally:
        book.close()


def match_sheet(component: str, sheets: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The sheet for a component: the same name, exactly."""
    wanted = exact(component)
    return next((s for s in sheets if exact(s.get("name", "")) == wanted), None)
