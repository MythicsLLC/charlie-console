"""Phase 5: customers see their pods' pushes; the audit trail and its export."""

import csv
import io
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import (
    AuditEvent,
    CatalogBusinessObject,
    CustomerPod,
    DatFile,
    Pod,
    Upload,
    UploadStatus,
    User,
    Workspace,
)
from tests.conftest import Api

T0 = datetime(2026, 9, 29, 9, 0, tzinfo=UTC)


def customer_pods(app_db: Session, username_id: int) -> set[int]:
    return set(app_db.scalars(select(CustomerPod.pod_id).where(CustomerPod.user_id == username_id)))


def push_into(
    app_db: Session,
    pod: Pod,
    status: UploadStatus,
    by: str = "user",
    file: str = "Worker.dat",
    minutes: int = 0,
    loaded: int = 5,
    errors: int = 0,
) -> Upload:
    """An upload row straight in the database: only scoping is under test."""
    workspace = app_db.scalars(select(Workspace)).first()
    bo = app_db.scalars(select(CatalogBusinessObject)).first()
    assert workspace is not None and bo is not None
    dat = DatFile(
        workspace_id=workspace.id,
        business_object_id=bo.id,
        file_name=file,
        file_key="k",
        size=1,
        sha256="0" * 64,
        records=5,
        components=[],
        skipped=[],
        created_by=by,
    )
    app_db.add(dat)
    app_db.flush()
    upload = Upload(
        workspace_id=workspace.id,
        business_object_id=bo.id,
        dat_file_id=dat.id,
        pod_id=pod.id,
        file_name=file,
        status=status,
        started_by=by,
        started_at=T0 + timedelta(minutes=minutes),
        records=5,
        loaded=loaded,
        errors=errors,
        phase_times={},
        finished_at=T0 + timedelta(minutes=minutes + 1)
        if status is not UploadStatus.in_progress
        else None,
    )
    app_db.add(upload)
    app_db.commit()
    return upload


def setup(app_db: Session, identity_db: Session) -> dict[str, Any]:
    customer = identity_db.scalar(select(User).where(User.username == "acme.customer"))
    assert customer is not None
    mine = customer_pods(app_db, customer.id)
    pods = list(app_db.scalars(select(Pod).order_by(Pod.id)))
    theirs = next(p for p in pods if p.id not in mine)
    ours = next(p for p in pods if p.id in mine)
    return {
        "ours_ok": push_into(app_db, ours, UploadStatus.succeeded, minutes=1),
        "ours_bad": push_into(
            app_db, ours, UploadStatus.completed_with_errors, minutes=2, errors=2
        ),
        "theirs": push_into(app_db, theirs, UploadStatus.failed, minutes=3),
        "ours": ours,
        "theirs_pod": theirs,
        "mine": mine,
    }


# ------------------------------------------------------------ customers
def test_a_customer_sees_only_pushes_into_their_pods(
    login: Callable[[str], Api], app_db: Session, identity_db: Session
) -> None:
    s = setup(app_db, identity_db)
    customer = login("acme.customer")
    listed = customer.get("/api/uploads")
    assert listed.status_code == 200
    assert {u["id"] for u in listed.json()} == {s["ours_ok"].id, s["ours_bad"].id}
    assert customer.get(f"/api/uploads/{s['ours_ok'].id}").status_code == 200
    assert customer.get(f"/api/uploads/{s['theirs'].id}").status_code == 404


def test_a_customer_only_reads(
    login: Callable[[str], Api], app_db: Session, identity_db: Session
) -> None:
    s = setup(app_db, identity_db)
    customer = login("acme.customer")
    assert customer.get("/api/logs").status_code == 403
    assert (
        customer.send("POST", "/api/uploads", {"workspaceId": 1, "businessObjectId": 1}).status_code
        == 403
    )
    assert customer.send("POST", f"/api/uploads/{s['ours_ok'].id}/cancel").status_code == 403
    assert customer.get("/api/audit/events").status_code == 403


def test_the_dashboard_counts_each_pod(
    login: Callable[[str], Api], app_db: Session, identity_db: Session
) -> None:
    s = setup(app_db, identity_db)
    board = login("acme.customer").get("/api/dashboard").json()
    assert {p["id"] for p in board["pods"]} == s["mine"]
    ours = next(p for p in board["pods"] if p["id"] == s["ours"].id)
    assert (ours["pushes"], ours["succeeded"], ours["withErrors"], ours["failed"]) == (2, 1, 1, 0)
    assert ours["lastPushAt"]
    assert "baseUrl" not in ours and "serviceAccount" not in ours  # nothing about credentials
    assert [u["id"] for u in board["uploads"]] == [s["ours_bad"].id, s["ours_ok"].id]
    # Each push names its business object's module, for the dashboard's "Core HR, Worker".
    bo = app_db.get(CatalogBusinessObject, s["ours_ok"].business_object_id)
    assert bo is not None
    assert {u["module"] for u in board["uploads"]} == {bo.module.name}


# --------------------------------------------------------------- export
def rows(response: Any) -> list[list[str]]:
    text = response.content.decode("utf-8")
    assert text.startswith("﻿")  # Excel reads UTF-8 with the BOM
    return list(csv.reader(io.StringIO(text[1:])))


def test_exporting_pushes_follows_the_same_scope(
    login: Callable[[str], Api], app_db: Session, identity_db: Session
) -> None:
    s = setup(app_db, identity_db)
    admin_rows = rows(login("admin").get("/api/audit/uploads.csv"))
    assert admin_rows[0][:4] == ["Upload", "Started", "Finished", "Status"]
    assert len(admin_rows) == 4
    customer = login("acme.customer").get("/api/audit/uploads.csv")
    assert customer.headers["content-type"].startswith("text/csv")
    assert "attachment" in customer.headers["content-disposition"]
    assert {r[0] for r in rows(customer)[1:]} == {str(s["ours_ok"].id), str(s["ours_bad"].id)}
    only_bad = rows(login("admin").get("/api/audit/uploads.csv?status=Failed"))
    assert [r[0] for r in only_bad[1:]] == [str(s["theirs"].id)]


def test_spreadsheet_formulas_are_neutralised(login: Callable[[str], Api], app_db: Session) -> None:
    pod = app_db.scalars(select(Pod)).first()
    assert pod is not None
    push_into(app_db, pod, UploadStatus.succeeded, by='=HYPERLINK("http://x")', file="+x.dat")
    exported = rows(login("admin").get("/api/audit/uploads.csv"))
    cells = [c for r in exported[1:] for c in r]
    assert '\'=HYPERLINK("http://x")' in cells and "'+x.dat" in cells


def test_exports_are_audited(login: Callable[[str], Api], app_db: Session) -> None:
    login("admin").get("/api/audit/uploads.csv")
    assert app_db.scalars(select(AuditEvent).where(AuditEvent.action == "export")).first()


# ------------------------------------------------------------- activity
def test_administrators_read_and_filter_the_activity_trail(
    login: Callable[[str], Api], app_db: Session
) -> None:
    admin = login("admin")
    admin.send("POST", "/api/pods", {"name": "AUDIT-X", "customer": "Audit", "env": "UAT"})
    events = admin.get("/api/audit/events?entity=pod").json()
    assert events and all(e["entity"] == "pod" for e in events)
    created = next(e for e in events if e["action"] == "create" and e["after"]["name"] == "AUDIT-X")
    assert created["actorName"] == "admin"
    by_actor = admin.get("/api/audit/events?actor=nobody").json()
    assert by_actor == []
    exported = rows(admin.get("/api/audit/events.csv?entity=pod"))
    assert exported[0][:4] == ["When", "Who", "Action", "Entity"]
    assert any("AUDIT-X" in c for r in exported for c in r)
    assert login("user").get("/api/audit/events").status_code == 403


# ------------------------------------------------------- worker health
def test_the_worker_check_reports_stalled_pushes(
    login: Callable[[str], Api], app_db: Session, identity_db: Session
) -> None:
    anon = login("admin").client  # the check needs no sign-in, like the other health checks
    assert anon.get("/api/health/worker").json() == {"status": "ok", "overdue": 0}
    s = setup(app_db, identity_db)
    stuck = s["ours_ok"]
    stuck.status = UploadStatus.in_progress
    stuck.next_poll_at = datetime.now(UTC) - timedelta(minutes=10)
    app_db.commit()
    answer = anon.get("/api/health/worker")
    assert answer.status_code == 503
    assert answer.json()["detail"] == "1 push has waited over 5 minutes for the worker"
