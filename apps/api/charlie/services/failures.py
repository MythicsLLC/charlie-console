"""The records a validation flagged, as a workbook to send back.

A run says how many records failed and shows the first of them. What happens
next is that someone has to tell the customer which records to fix, and
reading them off a screen is not that. This builds the file instead: the
record exactly as the customer sent it, with the reason appended to it.

Two shapes, from the same rows. One component's failures as a single sheet,
and a whole business object's as one sheet per component - the same tabs, in
the same order, as the Customer Data workbook they came from, so the file
that goes back is laid out like the file that came in.

A record that fails two rules is on one line, with both reasons on it. The
sheet is the customer's data with the verdict appended, so a record appears
exactly once and whoever is fixing it sees everything wrong with it at once
rather than meeting the same row again further down.

The reasons go in two columns, one for the errors and one for the warnings,
because the two ask different things of the customer: an error has to be
fixed before the record will load, a warning is worth a look. A record that
collected both has text in both.

Each reason names the rule that gave it, so there is no column of rule names
to read across to, and a record that collected several carries them one to a
line in the one cell:

    Lookup Validation - (Invalid lookup value for PersonType) - CONTRACTR
    Required Values - ('LastName' is required and cannot be empty) - (blank)
"""

import io
import re
from dataclasses import dataclass, field
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment
from openpyxl.utils import get_column_letter
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import CatalogComponent, CheckStatus, Run, RunKind, RunResult
from charlie.services import reasons, rule_schema, staging, workbook

# Appended after the record's own columns, so what comes first is the sheet
# the customer sent and what follows is what the console has to say about it.
TRAILER = ("Line", "Validation type", "Error reason", "Warning reason")
# Between the reasons of one record: a line each. A record that failed three
# rules has three sentences to read, and read end to end on one line they are
# a paragraph nobody finishes - the rule names that tell them apart are
# buried in the middle of it.
JOIN = "\n"
# How many of the trailing columns hold reasons, counted from the end: the
# ones that are set to wrap.
REASONS = 2
# Wide enough that a reason reads as a sentence rather than as a column of
# single words. The record's own columns are left alone - they are the
# customer's sheet, and this file is read against the one they sent.
REASON_WIDTH = 60
# Excel shows a newline inside a cell only where the cell is set to wrap, so
# the join above and this go together. Everything else on the row is topped
# with it, so a record reads against the first line of its reasons rather
# than sitting at the foot of a cell four lines deep.
WRAPPED = Alignment(wrap_text=True, vertical="top")
TOP = Alignment(vertical="top")
SHEET = re.compile(r"[\[\]:*?/\\]")


@dataclass
class Failure:
    """One record, and everything its validation had to say about it."""

    line: int
    row: list[str]
    # The reasons, kept apart by what the rule that gave them does to the
    # record: an error stops it loading, a warning lets it through. They are
    # two columns because a record can collect both, and the two mean
    # different things to whoever is fixing it - one must be fixed before the
    # load, the other is worth a look. Either column is empty when nothing of
    # that kind was said, so a record is read by which column has text in it.
    #
    # Each one names the rule that gave it, so there is no separate column of
    # rule names to read across to: a record that failed three rules has
    # three sentences, each saying which rule, what is wrong, and the value
    # that is wrong.
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)

    @property
    def stopped(self) -> bool:
        """Something about this record stops it loading."""
        return bool(self.errors)

    @property
    def severity(self) -> str:
        """Exactly what the record collected, not the worst of it: a record
        with both says both, because the columns beside it hold both and a
        line that said only "Error" would read as though the warning had been
        dropped."""
        if self.errors and self.warnings:
            return "Error and warning"
        return "Error" if self.errors else "Warning"

    def cells(self) -> list[Any]:
        # The line as a number: a spreadsheet sorts and filters on it, and as
        # text it would sort 10 before 2.
        return [
            *self.row,
            self.line,
            self.severity,
            JOIN.join(self.errors),
            JOIN.join(self.warnings),
        ]


@dataclass
class Sheet:
    """One component's failures, ready to be written."""

    component: str
    headers: list[str]
    failures: list[Failure] = field(default_factory=list)
    # Checks that flagged records the run could not name - more than the cap,
    # or SQL that returns no line_number - so the sheet is short and says so
    # rather than reading as the whole story.
    partial: list[str] = field(default_factory=list)

    @property
    def empty(self) -> bool:
        return not self.failures and not self.partial


def _reason(check: RunResult, headers: list[str], row: list[str], schema: rule_schema.Table) -> str:
    """What one check says about one record, with the rule in front of it.

        Lookup Validation - (Invalid lookup value for PersonType) - CONTRACTR

    The rule's name, then its reason rendered against this record. The
    bracketed sentence and the value after it are the reason's own wording,
    so a rule author writes the line they want the customer to read and the
    only thing added here is which rule said it.
    """
    said = reasons.render(check.reason, headers, row, schema) if check.reason else check.message
    return f"{check.name} - {said}" if said else check.name


def latest_run(db: Session, workspace_id: int, component_id: int) -> Run | None:
    """The Validate run the component stands on, whatever it said."""
    return db.scalar(
        select(Run)
        .where(
            Run.workspace_id == workspace_id,
            Run.component_id == component_id,
            Run.kind == RunKind.validate,
        )
        .order_by(Run.started_at.desc(), Run.id.desc())
        .limit(1)
    )


def _failing(run: Run) -> list[RunResult]:
    return [
        result
        for result in run.results
        if result.status in (CheckStatus.failed, CheckStatus.warned) and result.findings
    ]


def sheet_for(
    db: Session, workspace_id: int, component: CatalogComponent, schema: rule_schema.Table
) -> Sheet:
    """Every record the component's last validation flagged, once per rule.

    The rows come from the staging table rather than from the run, so what the
    customer gets back is the record as it stands now, and the reason is
    rendered against that record rather than against the fifty the run kept.
    """
    run = latest_run(db, workspace_id, component.id)
    if run is None:
        return Sheet(component.name, [])
    checks = _failing(run)
    wanted = {int(line) for check in checks for line in check.flagged or []}
    headers, rows = staging.rows_at(db, workspace_id, component, wanted)
    if not headers:
        return Sheet(component.name, [])
    by_line = dict(rows)

    sheet = Sheet(component.name, [*headers, *TRAILER])
    # One entry per record, gathering every check that flagged it: the sheet
    # is the customer's data with the verdict appended, and a record it holds
    # twice is a record someone has to reconcile by eye.
    found: dict[int, Failure] = {}
    for check in checks:
        lines = [int(line) for line in check.flagged or []]
        if len(lines) < check.findings:
            sheet.partial.append(check.name)
        for line in lines:
            row = by_line.get(line)
            if row is None:
                continue  # the rows moved under the run; it is stale, not wrong
            failure = found.setdefault(line, Failure(line=line, row=row))
            # Into the column the rule's severity calls for. A rule with no
            # reason of its own lends the check's own message, so a record is
            # never flagged into an empty cell.
            said = failure.warnings if check.status is CheckStatus.warned else failure.errors
            said.append(_reason(check, headers, row, schema))
    # In file order, so the sheet reads against the one it came from.
    sheet.failures = [found[line] for line in sorted(found)]
    return sheet


def _row(tab: Any, values: list[Any], wrap_from: int) -> list[Any]:
    """One record's cells, with its reasons set to wrap.

    Without the wrap the newlines between a record's reasons do not show at
    all: Excel keeps them in the cell and draws one long line that runs out
    under the columns beside it.
    """
    cells = []
    for at, value in enumerate(values):
        # The cells before `wrap_from` are the customer's own, so they go in
        # as values and never as formulas (`charlie.services.workbook.cell`).
        made = workbook.cell(tab, value)
        made.alignment = WRAPPED if at >= wrap_from else TOP
        cells.append(made)
    return cells


def book(sheets: list[Sheet]) -> bytes:
    """The workbook: a tab per component, named as the Customer Data one is."""
    out = Workbook(write_only=True)
    for sheet in sheets:
        title = SHEET.sub("_", sheet.component)[:31] or "Sheet1"
        tab = out.create_sheet(title=title)
        if sheet.empty:
            tab.append(workbook.row(tab, ["Nothing was flagged for this component."]))
            continue
        # A width belongs to the sheet rather than to a cell, and a
        # write-only sheet takes one only before its first row is written.
        reasons_at = len(sheet.headers) - REASONS
        for at in range(reasons_at, len(sheet.headers)):
            tab.column_dimensions[get_column_letter(at + 1)].width = REASON_WIDTH
        tab.append(workbook.row(tab, sheet.headers))
        for failure in sheet.failures:
            tab.append(_row(tab, failure.cells(), reasons_at))
        for name in sheet.partial:
            tab.append(workbook.row(tab, [f"{name} flagged more records than this file can name."]))
    if not out.sheetnames:
        out.create_sheet(title="Sheet1").append(["Nothing was flagged."])
    buffer = io.BytesIO()
    out.save(buffer)
    return buffer.getvalue()
