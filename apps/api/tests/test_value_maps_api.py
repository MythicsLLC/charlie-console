"""Step 4's four sub-steps: template, file, transform, download."""

import io
from collections.abc import Callable
from typing import Any

from openpyxl import load_workbook
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import PodTransformation
from charlie.services import value_maps
from tests.conftest import Api, Ctx, upload, xlsx

# A month-first date is no date at all to the step; mapped, it becomes one.
SHEET = {
    "PersonName": [
        ["PersonNumber", "LastName", "EffectiveStartDate"],
        ["1001", "Ayers", "01/15/2024"],
        ["1002", "Bello", "01/16/2024"],
    ]
}


def _upload_workbook(ctx: Ctx, api: Api) -> Any:
    return upload(
        api, f"{ctx.base}/business-objects/{ctx.worker['id']}/workbook", xlsx(SHEET), "w.xlsx"
    )


def _rows(data: bytes) -> list[list[Any]]:
    book = load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    sheet = book[value_maps.SHEET]
    return [["" if c is None else c for c in row] for row in sheet.iter_rows(values_only=True)]


def _template(api: Api, ctx: Ctx) -> Any:
    return api.get(f"{ctx.base}/components/{ctx.person}/transformation-template")


def test_the_template_needs_a_workbook_first(login: Callable[[str], Api], ctx: Ctx) -> None:
    """There are no values to map until the customer's data is here."""
    assert _template(login("user"), ctx).status_code == 409


def test_the_template_lists_what_the_component_holds(login: Callable[[str], Api], ctx: Ctx) -> None:
    analyst = login("user")
    _upload_workbook(ctx, analyst)
    answer = _template(analyst, ctx)
    assert answer.status_code == 200
    rows = _rows(answer.content)
    assert rows[0] == list(value_maps.HEADERS)
    body = [r for r in rows[1:]]
    assert ["Worker", "PersonName", "EffectiveStartDate", "01/15/2024", ""] in body
    assert ["Worker", "PersonName", "LastName", "Ayers", ""] in body


def test_the_four_sub_steps_in_order(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """Download the template, fill it, upload it, transform, download."""
    analyst = login("user")
    _upload_workbook(ctx, analyst)
    assert _template(analyst, ctx).status_code == 200

    filled = {
        value_maps.SHEET: [
            list(value_maps.HEADERS),
            ["Worker", "PersonName", "EffectiveStartDate", "01/15/2024", "2024-01-15"],
            ["Worker", "PersonName", "EffectiveStartDate", "01/16/2024", "2024-01-16"],
            # Nothing to map to: loaded unchanged, not blanked.
            ["Worker", "PersonName", "LastName", "Ayers", ""],
        ]
    }
    sent = upload(
        analyst,
        f"{ctx.base}/components/{ctx.person}/transformation-file",
        xlsx(filled),
        "maps.xlsx",
    )
    assert sent.status_code == 200, sent.text
    body = sent.json()
    assert body["components"] == ["PersonName"]
    assert body["stored"] == 2
    assert body["skipped"] == 1
    assert body["mappings"] == 2

    done = analyst.send("POST", f"{ctx.base}/components/{ctx.person}/transform")
    assert done.status_code == 200, done.text
    # The month-first dates were unreadable before; mapped, they are dates.
    assert not any("could not be read as a date" in n for n in done.json()["notes"])

    out = analyst.get(f"{ctx.base}/components/{ctx.person}/transformed")
    assert out.status_code == 200
    book = load_workbook(io.BytesIO(out.content), read_only=True, data_only=True)
    sheet = book[book.sheetnames[0]]
    rows = [list(r) for r in sheet.iter_rows(values_only=True)]
    at = rows[0].index("EffectiveStartDate")
    assert [r[at] for r in rows[1:]] == ["2024-01-15", "2024-01-16"]
    last = rows[0].index("LastName")
    assert [r[last] for r in rows[1:]] == ["Ayers", "Bello"], "unmapped values load unchanged"

    kept = app_db.scalars(select(PodTransformation.legacy_value)).all()
    assert sorted(kept) == ["01/15/2024", "01/16/2024"]


def test_a_file_missing_a_column_is_refused(login: Callable[[str], Api], ctx: Ctx) -> None:
    analyst = login("user")
    _upload_workbook(ctx, analyst)
    broken = {
        value_maps.SHEET: [["BO Name", "Component", "Attribute"], ["Worker", "PersonName", "X"]]
    }
    sent = upload(
        analyst,
        f"{ctx.base}/components/{ctx.person}/transformation-file",
        xlsx(broken),
        "maps.xlsx",
    )
    assert sent.status_code == 400
    assert "Legacy Value" in sent.json()["detail"]


def test_uploading_replaces_only_the_components_the_file_names(
    login: Callable[[str], Api], ctx: Ctx, app_db: Session
) -> None:
    """A file is self-describing, so one component's upload leaves another's
    mappings standing."""
    analyst = login("user")
    _upload_workbook(ctx, analyst)

    def send(rows: list[list[Any]]) -> Any:
        return upload(
            analyst,
            f"{ctx.base}/components/{ctx.person}/transformation-file",
            xlsx({value_maps.SHEET: [list(value_maps.HEADERS), *rows]}),
            "maps.xlsx",
        )

    assert send([["Worker", "Assignment", "ActionCode", "HIRE_OLD", "HIRE"]]).status_code == 200
    assert send([["Worker", "PersonName", "LastName", "Ayers", "AYERS"]]).status_code == 200

    kept = {
        (row.component_name, row.legacy_value, row.transformed_value)
        for row in app_db.scalars(select(PodTransformation)).all()
    }
    assert ("Assignment", "HIRE_OLD", "HIRE") in kept, "another component's mappings survive"
    assert ("PersonName", "Ayers", "AYERS") in kept
