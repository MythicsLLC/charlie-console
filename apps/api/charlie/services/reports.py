"""Reference data from BI Publisher (Phase 4.4): run a library report on a
pod, keep the rows per pod, and stage them for Validate so rules that read
them run.

A report's columns are whatever the report returns - two customers' "lookups"
reports rarely agree - so a report is not squeezed into one of a handful of
built-in shapes. Each report fills a table of its own, `rpt_<report name>`
unless an administrator names it, and that name (kept on the report itself)
is what the rows are stored under, what rules read, and what Validate stages.
A report may still be pointed at a built-in reference table, and then the
built-in column types are kept and any column the report left out simply
comes back empty.
"""

import csv
import io
import re
from collections.abc import Callable, Collection, Iterable
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal, InvalidOperation
from typing import Any
from zipfile import BadZipFile

from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from charlie.config import Settings
from charlie.models import Pod, PodAttributeLookup, PodReferenceData, PodStatus, Report
from charlie.models.base import utcnow
from charlie.oracle import bip
from charlie.oracle.client import OracleClient
from charlie.services import pod_attributes, rule_schema, sandbox, secrets
from charlie.services.rule_schema import REFERENCE_BY_NAME, Column, RuleSchema, Table

MAX_ROWS = 200_000
MAX_COLUMNS = 200
TABLE_PREFIX = "rpt_"
TABLE_LIMIT = 60  # the column that holds it, and well inside PostgreSQL's 63
TABLE_NAME = re.compile(r"^[a-z][a-z0-9_]*$")
URL = re.compile(r"^[a-z][a-z0-9+.-]*://", re.IGNORECASE)
TARGETS: dict[str, Table] = dict(REFERENCE_BY_NAME)

# How a built-in table's boolean column reads what the report sent for it.
BOOLEANS = {
    "Y": True,
    "YES": True,
    "TRUE": True,
    "T": True,
    "N": False,
    "NO": False,
    "FALSE": False,
    "F": False,
}
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}([ T].*)?$")
VARCHAR_SIZES = (30, 60, 120, 240, 4000)
SAMPLE = 5_000  # rows looked at when deciding a column's type

Connect = Callable[[Pod, str], OracleClient]
# A report run is handed a client already decided on, because the worker runs
# it with no pod in hand: it read what it needed before closing its session.
OpenClient = Callable[[], OracleClient]


class ReportError(Exception):
    """Why a report could not be loaded, in a sentence for the UI."""


@dataclass(frozen=True)
class Fitted:
    """A report's output as the table it fills: the table's shape, and the
    rows keyed by column name."""

    table: Table
    rows: list[dict[str, Any]]

    @property
    def columns(self) -> list[str]:
        return [c.name for c in self.table.columns]

    def stored(self) -> list[dict[str, str]]:
        """The shape to keep on the report and with the rows."""
        return [
            {"name": c.name, "type": c.type, "source": c.note or c.name} for c in self.table.columns
        ]


def catalog_path(value: str) -> str:
    """A BI Publisher path as `reportAbsolutePath` wants it: absolute, with
    single separators and no trailing one.

    The catalog shows a path without its leading slash in places, and it is
    what people paste, so `Custom/Charlie/Lookups.xdo` is the same path as
    `/Custom/Charlie/Lookups.xdo` rather than a mistake to refuse. A pasted
    address is refused instead of being made into a path that looks right and
    fails only when the report is run.
    """
    text = value.strip()
    if URL.match(text):
        raise ValueError(
            "That is the address of a page, not a path in the catalog. "
            "Paste the report's path, such as /Custom/Charlie/Lookups.xdo."
        )
    cleaned = re.sub(r"/{2,}", "/", text)
    cleaned = cleaned if cleaned.startswith("/") else "/" + cleaned
    return cleaned.rstrip("/") or "/"


# ------------------------------------------------------------- naming a table
def table_name_for(name: str, taken: Collection[str] = ()) -> str:
    """The table a report fills, named after the report: `Lookup values` ->
    `rpt_lookup_values`. Deduplicated, because the name is an identifier."""
    stem = rule_schema.snake(name)[: TABLE_LIMIT - len(TABLE_PREFIX)].strip("_") or "report"
    base = TABLE_PREFIX + stem
    candidate, suffix = base, 2
    while candidate in taken:
        tail = f"_{suffix}"
        candidate, suffix = base[: TABLE_LIMIT - len(tail)] + tail, suffix + 1
    return candidate


def taken_tables(db: Session, besides: int | None = None) -> set[str]:
    """The table names already spoken for, so a new report gets its own."""
    query = select(Report.table_name)
    if besides is not None:
        query = query.where(Report.id != besides)
    return {t for t in db.scalars(query) if t}


def table_of(report: Report) -> str:
    """A report's table. Named on the spot for a row that arrived without
    one, which only a build one release back inserts."""
    return report.table_name or table_name_for(report.name)


def ensure_table(db: Session, report: Report) -> str:
    """The same, but kept and kept clear of the other reports' tables: what
    a report needs before its rows are stored under it."""
    if not report.table_name:
        report.table_name = table_name_for(report.name, taken_tables(db, report.id))
    return report.table_name


# ------------------------------------------------------- shaping what came back
def _key(name: str) -> str:
    return re.sub(r"[\s_]+", "", name).lower()


def _column_name(header: str, taken: set[str]) -> str:
    name = rule_schema.snake(header)[:60].strip("_")
    if not name or not TABLE_NAME.match(name):
        name = f"column_{len(taken) + 1}" if not name else f"c_{name}"[:60]
    candidate, suffix = name, 2
    while candidate in taken:
        tail = f"_{suffix}"
        candidate, suffix = name[: 60 - len(tail)] + tail, suffix + 1
    taken.add(candidate)
    return candidate


def _column_type(values: Iterable[str]) -> str:
    """A column's type from what the report put in it: a date when every
    value is plainly one, and text otherwise.

    Text is the safe reading, and the only guess worth making is the one that
    cannot be wrong. A person number read as a number loses its leading
    zeros, and a `Y` read as a flag stops being the `Y` the report sent - a
    rule can always cast. Built-in reference tables declare their own types,
    and keep them.
    """
    seen = [v.strip() for v in values if v and v.strip()]
    if not seen:
        return "varchar(240)"
    if all(ISO_DATE.match(v) for v in seen):
        return "date"
    longest = max(len(v) for v in seen)
    return f"varchar({next((s for s in VARCHAR_SIZES if longest <= s), VARCHAR_SIZES[-1])})"


def shape(
    headers: list[str], rows: list[list[str]], base: Table | None
) -> list[tuple[Column, int | None]]:
    """The table's columns, each with the header it reads - None for a
    built-in column this report did not return.

    Headers are matched ignoring case, spaces and underscores, so
    `LEGISLATION_CODE`, `Legislation Code` and `legislationcode` are one
    column. When the report fills a built-in reference table its columns come
    first, keeping their types; one it left out is kept and comes back empty
    rather than failing the load. Every other header becomes a column of its
    own, typed from the values underneath it.
    """
    where = {_key(h): i for i, h in enumerate(headers)}
    at: list[tuple[Column, int | None]] = []
    taken = {c.name for c in (base.columns if base else ())}
    covered: set[str] = set()
    for column in base.columns if base else ():
        covered.add(_key(column.name))
        at.append((column, where.get(_key(column.name))))
    sample = rows[:SAMPLE]
    for index, header in enumerate(headers):
        if _key(header) in covered:
            continue
        if len(at) >= MAX_COLUMNS:
            raise ReportError(
                f"The report returned {len(headers)} columns; at most {MAX_COLUMNS} are kept"
            )
        covered.add(_key(header))
        name = _column_name(header, taken)
        values = [row[index] for row in sample if index < len(row)]
        note = "" if name == header.strip() else header.strip()
        at.append((Column(name, _column_type(values), note=note), index))
    if not at:
        raise ReportError("The report returned no columns")
    return at


def _value(text: str, column_type: str) -> Any:
    text = text.strip()
    if not text:
        return None
    kind = column_type.lower()
    if kind == "boolean":
        return BOOLEANS.get(text.upper(), text.upper() in ("1", "TRUE"))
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


def fit(table_name: str, description: str, headers: list[str], rows: list[list[str]]) -> Fitted:
    """The report's output as the table it fills. Every column it returned is
    kept, so nothing about its columns can fail the load."""
    if len(rows) > MAX_ROWS:
        raise ReportError(f"The report returned {len(rows)} rows; at most {MAX_ROWS} are kept")
    base = TARGETS.get(table_name)
    at = shape(headers, rows, base)
    table = rule_schema.reference_table(
        table_name,
        base.description if base else description,
        tuple(column for column, _ in at),
    )
    return Fitted(
        table,
        [
            {
                c.name: _value(row[i], c.type) if i is not None and i < len(row) else None
                for c, i in at
            }
            for row in rows
        ],
    )


def table_for(report: Report) -> Table | None:
    """The table a report fills, as rules see it: the columns its last run
    returned, or a built-in's if it fills one and has not run yet.

    A report pointed at a built-in table always shows that table's columns,
    whether it has run yet or not, so a rule written against a built-in keeps
    running whatever this report has returned so far. It is the same shape a
    load produces.
    """
    name = table_of(report)
    base = TARGETS.get(name)
    stored = [c for c in (report.columns or []) if isinstance(c, dict) and c.get("name")]
    if not stored:
        return base
    columns = list(base.columns) if base else []
    known = {c.name for c in columns}
    columns.extend(_column(c) for c in stored if str(c["name"]) not in known)
    return rule_schema.reference_table(
        name,
        base.description if base else f"Rows {report.name} returned from the pod.",
        tuple(columns),
    )


def _column(stored: dict[str, Any]) -> Column:
    """One stored column back as the schema's; the header it came back under
    is worth reading in the DDL, unless it is the column name already."""
    name = str(stored["name"])
    source = str(stored.get("source") or "")
    return Column(
        name,
        str(stored.get("type") or "varchar(240)"),
        note="" if source == name else source,
    )


def report_tables(db: Session) -> tuple[Table, ...]:
    """Every library report's table, for the schema rules are written against."""
    tables = [table_for(r) for r in db.scalars(select(Report).order_by(Report.id))]
    return tuple(t for t in tables if t is not None)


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


def password_for(settings: Settings, pod: Pod) -> str:
    """The pod's service-account password, or ReportError saying what is
    missing. The one gate every call to a pod goes through."""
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
    password = password_for(settings, pod)
    try:
        with connect(pod, password) as client:
            return bip.list_folder(client, pod.service_account, password, folder)
    except bip.BipError as err:
        raise ReportError(str(err)) from err


def fetch(settings: Settings, pod: Pod, report: Report, connect: Connect) -> Fitted:
    """Runs the report on the pod and shapes its output. Stores nothing."""
    password = password_for(settings, pod)
    run = request_for(pod, report, password)
    return run_now(run, lambda: connect(pod, password))


@dataclass(frozen=True)
class RunRequest:
    """Everything one report run needs, with nothing attached to a session.

    A report runs for ten to fifteen minutes, so the worker must not hold a
    database transaction open while it waits: an idle transaction that long
    holds back vacuum and trips PostgreSQL's own idle timeouts. The worker
    reads these values in a short transaction, closes it, runs the report,
    and opens a second transaction to store what came back.
    """

    base_url: str
    username: str
    password: str
    catalog_path: str
    params: dict[str, str]
    attribute_format: str
    table_name: str
    report_name: str


def request_for(pod: Pod, report: Report, password: str) -> RunRequest:
    """One report run, read off a pod and a report while the session is open."""
    return RunRequest(
        base_url=pod.base_url,
        username=pod.service_account,
        password=password,
        catalog_path=report.catalog_path,
        params={k: str(v) for k, v in (report.params or {}).items()},
        attribute_format=report.attribute_format,
        table_name=table_of(report),
        report_name=report.name,
    )


def run_now(run: RunRequest, open_client: OpenClient) -> Fitted:
    """Runs one report and shapes its output. Touches no database, so the
    caller may hold no transaction while this waits on the pod."""
    try:
        with open_client() as client:
            data = bip.run_report(
                client,
                run.username,
                run.password,
                run.catalog_path,
                run.params,
                run.attribute_format,
            )
    except bip.BipError as err:
        raise ReportError(str(err)) from err
    headers, rows = parse_xlsx(data) if run.attribute_format == "xlsx" else parse_csv(data)
    return fit(run.table_name, f"Rows {run.report_name} returned from the pod.", headers, rows)


def remember(report: Report, fitted: Fitted) -> None:
    """Keep the shape the report came back in: it is the table rules read,
    so it is known as soon as the report has run once, loaded or only tried."""
    report.table_name = fitted.table.name
    report.columns, report.columns_at = fitted.stored(), utcnow()


def load(
    db: Session, settings: Settings, pod: Pod, report: Report, by: str, connect: Connect
) -> PodReferenceData:
    """Fetches and keeps the rows, replacing what the pod had for that table.
    On any failure the previous rows stay."""
    ensure_table(db, report)
    return store(db, pod.id, report, fetch(settings, pod, report, connect), by)


def store(
    db: Session,
    pod_id: int,
    report: Report,
    fitted: Fitted,
    by: str,
    *,
    load_id: int | None = None,
    batch_at: datetime | None = None,
) -> PodReferenceData:
    """Keeps what one report returned, replacing what the pod had for that
    table. `batch_at` is the moment the batch that fetched it was started:
    reports in one batch finish minutes apart, and this is what says they
    were asked for together."""
    table_name = fitted.table.name
    row = db.get(PodReferenceData, (pod_id, table_name))
    if row is None:
        row = PodReferenceData(pod_id=pod_id, table_name=table_name)
        db.add(row)
    row.report_id, row.rows, row.row_count = report.id, fitted.rows, len(fitted.rows)
    row.columns, row.loaded_by, row.loaded_at = fitted.stored(), by, utcnow()
    row.load_id, row.batch_at = load_id, batch_at
    remember(report, fitted)
    # A report whose columns say it carries what the pod knows about its
    # attributes is also projected into tables the workspace can search
    # (`services/pod_attributes`). Same transaction, so the rules' view and
    # the workspace's cannot drift. Any other report just stores its rows.
    pod_attributes.project(db, pod_id, table_name, row.columns, fitted.rows, batch_at)
    db.flush()
    return row


def rename_table(db: Session, report: Report, table_name: str) -> None:
    """Point a report at another table, taking the rows pods already loaded
    with it so none are orphaned under the old name."""
    old = report.table_name
    report.table_name = table_name
    if not old or old == table_name:
        return
    # Anything already under the new name belongs to no report (the caller
    # has checked that much), so this report's rows replace it.
    db.execute(delete(PodReferenceData).where(PodReferenceData.table_name == table_name))
    db.execute(
        update(PodReferenceData)
        .where(PodReferenceData.table_name == old, PodReferenceData.report_id == report.id)
        .values(table_name=table_name)
    )


@dataclass(frozen=True)
class Loaded:
    """What one pod holds for one reference table.

    An entry exists for every reference table in the schema, loaded or not:
    `held` is the answer, and the rest is what there is to say either way.
    A table nobody has loaded still knows which report fills it, which is the
    one thing an author who reads "not loaded" needs next.
    """

    held: bool
    rows: int = 0
    loaded_at: datetime | None = None
    # Which report fills it, where a report does. Empty for the lookup table
    # a run assembles from all of them, which no single report fills.
    report: str = ""


def loaded_tables(db: Session, pod_id: int | None, schema: RuleSchema) -> dict[str, Loaded]:
    """What the pod holds for each of the schema's reference tables, so the
    editor can say it while a rule is still being written.

    A run skips a rule outright when it reads a reference table the pod has
    not loaded (`charlie.services.validation`), and that skip is all or
    nothing: a rule reading two of them is skipped whole for either one. The
    skip is right - an empty reference table would call every value the rule
    checks wrong - but finding out after a run is a poor way to learn it, so
    the same question is answered here, up front, against the pod the chosen
    workspace loads into.

    `ATTRIBUTE_LOOKUPS` is not a report's table and so has no row in
    `pod_reference_data`: a run builds it from every lookup report the pod
    has loaded (`charlie.services.pod_attributes`), and it counts as loaded
    when any of them has been. Asked without a pod, nothing is loaded and
    nothing is claimed - the caller shows no state rather than "not loaded",
    which about a pod nobody named would be a different and wrong sentence.
    """
    if pod_id is None:
        return {}
    wanted = {t.name for t in schema.references}
    # Read once, not per row: a library holds a handful of reports and this
    # runs behind the editor's own schema request.
    fills = _report_names(db)
    found = {name: Loaded(False, report=fills.get(name, "")) for name in wanted}
    for row in db.scalars(
        select(PodReferenceData).where(
            PodReferenceData.pod_id == pod_id, PodReferenceData.table_name.in_(wanted)
        )
    ):
        found[row.table_name] = Loaded(
            True, row.row_count, row.loaded_at, fills.get(row.table_name, "")
        )
    if rule_schema.ATTRIBUTE_LOOKUPS.name in wanted:
        rows, loaded_at = db.execute(
            select(func.count(), func.max(PodAttributeLookup.batch_at)).where(
                PodAttributeLookup.pod_id == pod_id
            )
        ).one()
        found[rule_schema.ATTRIBUTE_LOOKUPS.name] = Loaded(bool(rows), rows or 0, loaded_at)
    return found


def _report_names(db: Session) -> dict[str, str]:
    """Which report fills each table, so a table the pod has not loaded can
    name the report to go and load."""
    return {t: n for t, n in db.execute(select(Report.table_name, Report.name)) if t}


def reference_names(db: Session, pod_id: int | None, schema: RuleSchema) -> set[str]:
    """Which of the schema's reference tables the pod has data for.

    The names alone, which is all it takes to decide whether a rule reading
    one of them can run. The rows are a JSON document per table and some of
    them are large, so they are fetched only for the tables a run turns out
    to read (`references_for`).
    """
    if pod_id is None:
        return set()
    names = {t.name for t in schema.references}
    return set(
        db.scalars(
            select(PodReferenceData.table_name).where(
                PodReferenceData.pod_id == pod_id, PodReferenceData.table_name.in_(names)
            )
        )
    )


def references_for(
    db: Session, pod_id: int | None, schema: RuleSchema, wanted: Collection[str] | None = None
) -> list[sandbox.Staged]:
    """The schema's reference tables the pod has data for, staged for a run.

    `wanted` names the few a run actually reads. Everything the pod held was
    once fetched and staged whichever tables the checks named, which on a pod
    with real reference data was a JSON document of every row read out of the
    database, turned into Python values and inserted into the run's schema -
    for tables nothing was going to look at.
    """
    if pod_id is None or (wanted is not None and not wanted):
        return []
    tables = {t.name: t for t in schema.references}
    if wanted is not None:
        tables = {name: t for name, t in tables.items() if name in wanted}
        if not tables:
            return []
    loaded = db.scalars(
        select(PodReferenceData).where(
            PodReferenceData.pod_id == pod_id, PodReferenceData.table_name.in_(tables)
        )
    )
    return [
        sandbox.Staged(tables[r.table_name], _typed_rows(tables[r.table_name], r.rows))
        for r in loaded
    ]


def _typed_rows(table: Table, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Rows as stored (JSON) back to Python types for the sandbox, as exactly
    the table's columns: the shape they were loaded in may have moved on."""
    kinds = {c.name: c.type.lower() for c in table.columns}
    out = []
    for row in rows:
        typed: dict[str, Any] = {}
        for name, kind in kinds.items():
            value = row.get(name) if isinstance(row, dict) else None
            if value is None:
                typed[name] = None
            elif kind == "date":
                typed[name] = _as_date(value)
            elif kind.startswith("numeric"):
                typed[name] = _as_number(value)
            else:
                typed[name] = value
        out.append(typed)
    return out


def _as_date(value: Any) -> date | None:
    if isinstance(value, date | datetime):
        return value if isinstance(value, date) else value.date()
    try:
        return date.fromisoformat(str(value)[:10])
    except ValueError:
        return None


def _as_number(value: Any) -> Decimal | None:
    try:
        return Decimal(str(value))
    except InvalidOperation:
        return None
