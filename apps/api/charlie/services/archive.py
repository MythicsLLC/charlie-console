"""The three files one load leaves behind, and the only place they are named.

A load ends with the customer's records being taken out of the database
(`charlie.services.wipe`). Afterwards the question "what did we send, and what
came back" can only be answered by files, so a push opens an archive as soon
as it is queued and the load finishes it:

    source   the Customer Data workbook the rows came from
    dat      the file that was sent to the pod
    report   Oracle's messages for the data set, as a workbook

The messages behind that last file are kept as rows too (`LoadMessage`), so
the console can show what Oracle said about one record without anybody
opening a spreadsheet. Same messages, same order; the workbook is still what
gets sent on to a customer.

The workbook and the .dat are held by key rather than copied. Both files are
already on this server's disk and nothing deletes either - a new workbook does
not delete the one before it (`routers/journey`), and a .dat is kept per
Generate (`models.journey.DatFile`) - so a copy would be a second copy of
someone's personal data on disk and nothing else. The report is this row's own
file, because nothing else holds it.

An archive is per upload and lives as long as the upload does: deleting the
workspace takes its uploads, their archives and their pod logs with it, which
is what offboarding a customer has to mean.
"""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from charlie.models import CustomerWorkbook, DatFile, LoadArchive, LoadMessage, Upload
from charlie.models.base import utcnow
from charlie.oracle import hdl
from charlie.services import error_report, files, wipe
from charlie.services.dat_files import aware

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
DAT = "text/plain; charset=utf-8"


@dataclass(frozen=True)
class Part:
    """One archived file, as the console offers it."""

    kind: str  # source | dat | report
    label: str
    file_name: str
    size: int
    sha256: str
    detail: str
    available: bool


def current_workbook(db: Session, workspace_id: int, bo_id: int) -> CustomerWorkbook | None:
    """The workbook this business object's rows came from, newest first."""
    return db.scalar(
        select(CustomerWorkbook)
        .where(
            CustomerWorkbook.workspace_id == workspace_id,
            CustomerWorkbook.business_object_id == bo_id,
            CustomerWorkbook.current,
        )
        .order_by(CustomerWorkbook.id.desc())
        .limit(1)
    )


def of(db: Session, upload_id: int) -> LoadArchive | None:
    return db.get(LoadArchive, upload_id)


def open_for(db: Session, upload: Upload, dat: DatFile, by: str) -> LoadArchive:
    """Open the archive for a queued push: what is going, and where from.

    Written at the start rather than at the end so that a push which never
    finishes still says what it was sending - and so the workbook is named
    while it is still obvious which one it was.
    """
    book = current_workbook(db, upload.workspace_id, upload.business_object_id)
    archive = LoadArchive(
        upload_id=upload.id,
        workspace_id=upload.workspace_id,
        business_object_id=upload.business_object_id,
        source_file_name=book.file_name if book else "",
        source_file_key=book.file_key if book else "",
        source_size=book.size if book else 0,
        source_sha256=book.sha256 if book else "",
        source_uploaded_by=book.uploaded_by if book else "",
        source_uploaded_at=aware(book.created_at) if book else None,
        dat_file_name=dat.file_name,
        dat_file_key=dat.file_key,
        dat_size=dat.size,
        dat_sha256=dat.sha256,
        dat_records=dat.records,
        created_by=by,
        created_at=utcnow(),
    )
    db.add(archive)
    db.flush()
    return archive


def keep_messages(db: Session, upload_id: int, messages: list[hdl.Message]) -> None:
    """Oracle's messages as rows, in the order it sent them.

    `hdl.data_set_messages` has already capped how many were fetched, so there
    is no second cap here - what was asked for is what is kept, and the
    workbook holds exactly the same set.

    What was here before goes first. An import-only push reads its data set's
    messages when the import finishes and again when the load does
    (`charlie.services.push.load_now`), and Oracle answers the second time
    with the import's messages and the load's together. Appending would keep
    the import's twice and make the report disagree with itself; the later
    answer is the fuller account of the same data set, so it replaces.
    """
    db.execute(delete(LoadMessage).where(LoadMessage.upload_id == upload_id))
    db.add_all(
        LoadMessage(
            upload_id=upload_id,
            position=position,
            dat_file=message.dat_file,
            business_object=message.business_object,
            process=message.process,
            line=message.line,
            user_key=message.user_key,
            source_system_owner=message.source_system_owner,
            source_system_id=message.source_system_id,
            kind=message.kind,
            severity=("error" if message.is_error else "warning" if message.is_warning else "info"),
            text=message.text,
            details=message.details,
        )
        for position, message in enumerate(messages)
    )
    db.flush()


def keep_report(
    db: Session,
    archive: LoadArchive,
    report: error_report.Report,
    *,
    business_object: str,
    request_id: str,
    now: datetime,
) -> None:
    """Store Oracle's report and name it on the archive."""
    stored = files.save_bytes(
        report.data,
        f"archives/{archive.workspace_id}/{archive.business_object_id}",
        ".xlsx",
    )
    archive.report_file_name = error_report.file_name(business_object, request_id)
    archive.report_file_key, archive.report_size = stored.key, stored.size
    archive.report_rows = report.rows
    archive.report_errors, archive.report_warnings = report.errors, report.warnings
    archive.report_error, archive.report_at = "", now
    db.flush()


def no_report(archive: LoadArchive, why: str, now: datetime) -> None:
    """Why there is no report. Never fails the load: the file has already
    loaded by the time Oracle is asked about it."""
    archive.report_error, archive.report_at = why, now


def record_wipe(archive: LoadArchive, wiped: wipe.Wiped, now: datetime) -> None:
    archive.wiped_at, archive.wiped_rows = now, wiped.rows


def report_summary(archive: LoadArchive) -> str:
    """What the error report amounts to, in a phrase, or "" while there is
    nothing to say yet.

    The one place this sentence is written. The push's last step shows it
    (`charlie.services.push`) and so does the archive's own listing, and the
    two must not describe the same file differently.
    """
    if archive.report_error:
        return archive.report_error
    if not archive.report_at:
        return ""
    if not archive.report_rows:
        return "Oracle raised no messages"
    errors, warnings = archive.report_errors, archive.report_warnings
    said = [f"{errors} error{'' if errors == 1 else 's'}"] if errors else []
    if warnings:
        said.append(f"{warnings} warning{'' if warnings == 1 else 's'}")
    return " · ".join(said) or f"{archive.report_rows} message(s)"


def parts(archive: LoadArchive) -> list[Part]:
    """The three files, in the order the dialog lists them, each saying
    whether it can be downloaded and what it holds."""
    return [
        Part(
            kind="source",
            label="Source file",
            file_name=archive.source_file_name,
            size=archive.source_size,
            sha256=archive.source_sha256,
            detail=(
                f"Uploaded by {archive.source_uploaded_by}"
                if archive.source_uploaded_by
                else "No Customer Data workbook was uploaded for this load"
            ),
            available=bool(archive.source_file_key),
        ),
        Part(
            kind="dat",
            label="DAT file",
            file_name=archive.dat_file_name,
            size=archive.dat_size,
            sha256=archive.dat_sha256,
            detail=f"{archive.dat_records} record(s)",
            available=bool(archive.dat_file_key),
        ),
        Part(
            kind="report",
            label="Error report",
            file_name=archive.report_file_name,
            size=archive.report_size,
            sha256="",
            detail=report_summary(archive) or "Waiting for the load to finish",
            available=bool(archive.report_file_key),
        ),
    ]


def file_of(archive: LoadArchive, kind: str) -> tuple[str, str, str] | None:
    """The key, download name and media type of one archived file."""
    held = {
        "source": (archive.source_file_key, archive.source_file_name, XLSX),
        "dat": (archive.dat_file_key, archive.dat_file_name, DAT),
        "report": (archive.report_file_key, archive.report_file_name, XLSX),
    }.get(kind)
    if held is None or not held[0]:
        return None
    return held
