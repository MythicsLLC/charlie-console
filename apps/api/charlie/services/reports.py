"""Reference data from BI Publisher (Phase 4.4): run a library report on a
pod, fit its XLSX output to the reference table it fills, keep the rows per
pod, and stage them for Validate so rules that read ref_*/hcm_* tables run.
"""

import csv
import io
import re
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from typing import Any
from zipfile import BadZipFile

from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.config import Settings
from charlie.models import Pod, PodReferenceData, PodStatus, Report
from charlie.models.base import utcnow
from charlie.oracle import bip
from charlie.oracle.client import OracleClient
from charlie.services import sandbox, secrets
from charlie.services.rule_schema import REFERENCE_TABLES, RuleSchema, Table

MAX_ROWS = 200_000
TARGETS: dict[str, Table] = {t.name: t for _, t in REFERENCE_TABLES}

Connect = Callable[[Pod, str], OracleClient]


class ReportError(Exception):
    """Why a report could not be loaded, in a sentence for the UI."""


@dataclass(frozen=True)
class Fitted:
    """A report's output: fitted to a reference table, or as the pod returned
    it. `table` is None for a report that fills nothing."""

    table: Table | None
    columns: list[str]
    rows: list[dict[str, Any]]


def _key(name: str) -> str:
    return re.sub(r"[\s_]+", "", name).lower()


def _value(text: str, column_type: str) -> Any:
    text = text.strip()
    if not text:
        return None
    kind = column_type.lower()
    if kind == "boolean":
        return text.upper() in ("Y", "YES", "TRUE", "T", "1")
    if kind == "date":
        try:
            return date.fromisoformat(text[:10]).isoformat()
        except ValueError:
            return None
    if kind.startswith(("numeric", "integer", "int", "bigint")):
        try:
            number = Decimal(text.replace(",", ""))
        except InvalidOperation:
            return None
        return int(number) if kind.startswith(("integer", "int", "bigint")) else str(number)
    return text


def fit(table: Table, headers: list[str], rows: list[list[str]]) -> Fitted:
    """The rows as the table's columns (matched ignoring case, spaces and
    underscores); extra columns are dropped, a missing one is an error."""
    where = {_key(h): i for i, h in enumerate(headers)}
    missing = [c.name for c in table.columns if _key(c.name) not in where]
    if missing:
        raise ReportError(
            f"The report's columns don't fit {table.name}; missing: {', '.join(missing)}"
        )
    if len(rows) > MAX_ROWS:
        raise ReportError(f"The report returned {len(rows)} rows; at most {MAX_ROWS} are kept")
    out = [
        {
            c.name: _value(
                row[where[_key(c.name)]] if where[_key(c.name)] < len(row) else "", c.type
            )
            for c in table.columns
        }
        for row in rows
    ]
    return Fitted(table, [c.name for c in table.columns], out)


def as_returned(headers: list[str], rows: list[list[str]]) -> Fitted:
    """A report with no reference table: its own columns, left as text."""
    if len(rows) > MAX_ROWS:
        raise ReportError(f"The report returned {len(rows)} rows; at most {MAX_ROWS} are kept")
    columns = [header.strip() for header in headers]
    return Fitted(
        None,
        columns,
        [{name: row[i] if i < len(row) else "" for i, name in enumerate(columns)} for row in rows],
    )


def parse_xlsx(data: bytes) -> tuple[list[str], list[list[str]]]:
    try:
        workbook = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except (BadZipFile, EOFError, InvalidFileException, OSError, ValueError) as err:
        raise ReportError("The report did not return a readable XLSX workbook") from err
    try:
        if not workbook.worksheets:
            raise ReportError("The report returned nothing")
        rows = [
            ["" if value is None else str(value) for value in row]
            for row in workbook.worksheets[0].iter_rows(values_only=True)
        ]
    finally:
        workbook.close()
    rows = [row for row in rows if any(cell.strip() for cell in row)]
    if not rows:
        raise ReportError("The report returned nothing")
    return rows[0], rows[1:]


def parse_csv(data: bytes) -> tuple[list[str], list[list[str]]]:
    text = data.decode("utf-8-sig", errors="replace")
    rows = [row for row in csv.reader(io.StringIO(text)) if any(cell.strip() for cell in row)]
    if not rows:
        raise ReportError("The report returned nothing")
    return rows[0], rows[1:]


def pod_problem(pod: Pod) -> str | None:
    if not pod.service_account or pod.secret is None:
        return f"Set {pod.name}'s service account and password first"
    if pod.status is not PodStatus.connected:
        return f"Test {pod.name} first: its last Test was not Connected"
    return None


def _password(settings: Settings, pod: Pod) -> str:
    problem = pod_problem(pod)
    if problem:
        raise ReportError(problem)
    try:
        password = secrets.reveal(secrets.get_keyring(settings), pod)
    except secrets.SecretError as err:
        raise ReportError(f"Cannot open {pod.name}'s password ({err})") from err
    if password is None:
        raise ReportError(f"Set {pod.name}'s service account and password first")
    return password


def browse(settings: Settings, pod: Pod, folder: str, connect: Connect) -> list[bip.CatalogItem]:
    """The folders and reports in one of the pod's catalog folders."""
    password = _password(settings, pod)
    try:
        with connect(pod, password) as client:
            return bip.list_folder(client, pod.service_account, password, folder)
    except bip.BipError as err:
        raise ReportError(str(err)) from err


def fetch(settings: Settings, pod: Pod, report: Report, connect: Connect) -> Fitted:
    """Runs the report on the pod and fits its output. Stores nothing."""
    table = TARGETS.get(report.target_table) if report.target_table else None
    if report.target_table and table is None:
        raise ReportError(f"{report.target_table} is not a reference table")
    password = _password(settings, pod)
    params = {k: str(v) for k, v in (report.params or {}).items()}
    try:
        with connect(pod, password) as client:
            data = bip.run_report(
                client,
                pod.service_account,
                password,
                report.catalog_path,
                params,
                report.attribute_format,
            )
    except bip.BipError as err:
        raise ReportError(str(err)) from err
    parsed = parse_xlsx(data) if report.attribute_format == "xlsx" else parse_csv(data)
    return fit(table, *parsed) if table is not None else as_returned(*parsed)


def load(
    db: Session, settings: Settings, pod: Pod, report: Report, by: str, connect: Connect
) -> PodReferenceData:
    """Fetches and keeps the rows, replacing what the pod had for that table.
    On any failure the previous rows stay."""
    table_name = report.target_table
    if not table_name:
        raise ReportError(f"{report.name} fills no reference table, so there is nothing to load")
    fitted = fetch(settings, pod, report, connect)
    row = db.get(PodReferenceData, (pod.id, table_name))
    if row is None:
        row = PodReferenceData(pod_id=pod.id, table_name=table_name)
        db.add(row)
    row.report_id, row.rows, row.row_count = report.id, fitted.rows, len(fitted.rows)
    row.loaded_by, row.loaded_at = by, utcnow()
    db.flush()
    return row


def references_for(db: Session, pod_id: int | None, schema: RuleSchema) -> list[sandbox.Staged]:
    """The schema's reference tables the pod has data for, staged for a run."""
    if pod_id is None:
        return []
    wanted = {t.name: t for t in schema.references}
    loaded = db.scalars(
        select(PodReferenceData).where(
            PodReferenceData.pod_id == pod_id, PodReferenceData.table_name.in_(wanted)
        )
    )
    return [
        sandbox.Staged(wanted[r.table_name], _typed_rows(wanted[r.table_name], r.rows))
        for r in loaded
    ]


def _typed_rows(table: Table, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Rows as stored (JSON) back to Python types for the sandbox."""
    kinds = {c.name: c.type.lower() for c in table.columns}
    out = []
    for row in rows:
        typed = dict(row)
        for name, kind in kinds.items():
            value = typed.get(name)
            if value is None:
                continue
            if kind == "date":
                typed[name] = date.fromisoformat(value)
            elif kind.startswith("numeric"):
                typed[name] = Decimal(value)
        out.append(typed)
    return out
