"""Reading Customer Data workbooks (.xlsx).

Customer workbooks hold personal data from outside Mythics, so they are
treated as untrusted:
- the file must really be an .xlsx (a zip with the workbook part), within
  size and expansion limits (no zip bombs);
- XML is parsed through defusedxml (openpyxl uses it when installed);
- only the shape of each sheet is stored in the database (name, headers,
  row count), never cell values, and nothing here logs contents.
"""

import io
import re
import zipfile
from dataclasses import dataclass, field
from typing import Any

import defusedxml  # noqa: F401  (openpyxl hardens its XML parsing when this is importable)
from fastapi import HTTPException, status
from openpyxl import load_workbook

MAX_UPLOAD_BYTES = 25 * 1024 * 1024
MAX_EXPANDED_BYTES = 250 * 1024 * 1024
MAX_ZIP_ENTRIES = 2_000
MAX_ROWS = 200_000
MAX_COLUMNS = 500


def bad(message: str) -> HTTPException:
    return HTTPException(status.HTTP_400_BAD_REQUEST, message)


def normalize(name: str) -> str:
    """Compare names loosely: case, spaces, underscores and dashes don't matter."""
    return re.sub(r"[\s_\-]+", "", str(name or "")).lower()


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


def _first_row_index(ws: Any) -> tuple[int, list[str]]:
    """The first non-empty row is the header row."""
    for index, row in enumerate(ws.iter_rows(values_only=True)):
        if any(v not in (None, "") for v in row):
            return index, _header(row)
    return -1, []


def read_shapes(data: bytes) -> list[Sheet]:
    book = _open(data)
    try:
        sheets: list[Sheet] = []
        for ws in book.worksheets:
            start, headers = _first_row_index(ws)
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


def read_sheet(data: bytes, sheet_name: str) -> SheetData:
    book = _open(data)
    try:
        ws = next((w for w in book.worksheets if w.title == sheet_name), None)
        if ws is None:
            raise bad(f"The workbook no longer has a sheet named {sheet_name}")
        start, headers = _first_row_index(ws)
        out = SheetData(headers=headers)
        for index, row in enumerate(ws.iter_rows(values_only=True)):
            if index > start and any(v not in (None, "") for v in row):
                out.rows.append(list(row[: len(headers)]))
        return out
    finally:
        book.close()


def match_sheet(component: str, sheets: list[dict[str, Any]]) -> dict[str, Any] | None:
    """The sheet for a component: same name, ignoring case, spaces and underscores."""
    wanted = normalize(component)
    return next((s for s in sheets if normalize(s.get("name", "")) == wanted), None)
