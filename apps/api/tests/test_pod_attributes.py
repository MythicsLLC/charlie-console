"""The two reports projected into what the pod says about an attribute.

Headers and row shapes here are the ones a real instance returned: the lookup
report's twelve columns and the mandatory-fields report's seven.
"""

from typing import Any

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.models import Pod, PodAttributeLookup
from charlie.services import pod_attributes

LOOKUP_HEADERS = [
    "LOV_Type",
    "BO_NAME",
    "COMP_NAME",
    "HDL_Attribute_Name",
    "CODE_Name",
    "Value",
    "Meaning",
    "Description",
    "Enabled_Flag",
    "Effective_Date",
    "Country",
    "DFF_Name",
]
METADATA_HEADERS = [
    "BO HDL File Name",
    "Component Name",
    "HDL Attribute Name",
    "Required",
    "User Key Names",
    "Data Type",
    "Helper_Text",
]


def columns_for(headers: list[str]) -> list[dict[str, str]]:
    """Columns as `reports.Fitted.stored()` hands them over."""
    from charlie.services.rule_schema import snake

    return [{"name": snake(h), "type": "varchar(240)", "source": h} for h in headers]


def rows_for(headers: list[str], values: list[list[str]]) -> list[dict[str, Any]]:
    from charlie.services.rule_schema import snake

    names = [snake(h) for h in headers]
    return [dict(zip(names, row, strict=False)) for row in values]


# ------------------------------------------------------------- recognizing it
def test_the_lookup_report_is_recognized_by_its_columns() -> None:
    assert pod_attributes.recognize(columns_for(LOOKUP_HEADERS)) == "lookup"


def test_the_mandatory_fields_report_is_recognized_by_its_columns() -> None:
    assert pod_attributes.recognize(columns_for(METADATA_HEADERS)) == "metadata"


def test_any_other_report_is_recognized_as_neither() -> None:
    assert pod_attributes.recognize(columns_for(["Person Number", "Full Name"])) is None


def test_the_two_reports_cannot_be_mistaken_for_each_other() -> None:
    """Each needs a column the other does not have, so neither is ambiguous."""
    assert pod_attributes.recognize(columns_for(LOOKUP_HEADERS)) != "metadata"
    assert pod_attributes.recognize(columns_for(METADATA_HEADERS)) != "lookup"


@pytest.mark.parametrize(
    "spelling",
    ["HDL_Attribute_Name", "HDL Attribute Name", "hdlattributename", "HDL ATTRIBUTE_NAME"],
)
def test_a_header_is_matched_however_the_instance_spells_it(spelling: str) -> None:
    headers = ["LOV_Type", "CODE_Name", "Value", spelling]
    assert pod_attributes.recognize(columns_for(headers)) == "lookup"


# ------------------------------------------------------------------- lookups
def test_a_component_scoped_lookup_keeps_its_business_object_and_component() -> None:
    rows = rows_for(
        LOOKUP_HEADERS,
        [
            [
                "Manage Common Lookup",
                "Worker",
                "PersonName",
                "LegislationCode",
                "legislation_code",
                "US",
                "United States",
                "",
                "Y",
                "0001/01/01",
                "",
                "",
            ]
        ],
    )
    (row,) = pod_attributes.lookup_rows(columns_for(LOOKUP_HEADERS), rows)
    assert row["bo_name"] == "Worker"
    assert row["component_name"] == "PersonName"
    assert row["code_name"] == "legislation_code"
    assert row["value"] == "US"
    assert row["meaning"] == "United States"
    assert row["enabled_flag"] == "Y"


def test_a_pod_wide_setup_names_no_component() -> None:
    """The fifteen setup types leave both blank; that is what marks them."""
    rows = rows_for(
        LOOKUP_HEADERS,
        [
            [
                "Manage City",
                "",
                "",
                "TownOrCity",
                "TownOrCity",
                "Reston",
                "Reston",
                "",
                "",
                "",
                "US",
                "",
            ]
        ],
    )
    (row,) = pod_attributes.lookup_rows(columns_for(LOOKUP_HEADERS), rows)
    assert row["bo_name"] == ""
    assert row["component_name"] == ""
    assert row["attribute_name"] == "TownOrCity"
    assert row["country"] == "US"


def test_a_lookup_row_naming_no_lookup_or_attribute_is_dropped() -> None:
    rows = rows_for(
        LOOKUP_HEADERS,
        [
            ["Manage City", "", "", "TownOrCity", "", "Reston", "", "", "", "", "", ""],
            ["Manage City", "", "", "", "TownOrCity", "Reston", "", "", "", "", "", ""],
        ],
    )
    assert pod_attributes.lookup_rows(columns_for(LOOKUP_HEADERS), rows) == []


def test_a_value_longer_than_its_column_is_cut_rather_than_failing_the_load() -> None:
    long_meaning = "x" * 400
    rows = rows_for(
        LOOKUP_HEADERS,
        [
            [
                "Manage City",
                "",
                "",
                "TownOrCity",
                "TownOrCity",
                "R",
                long_meaning,
                "",
                "",
                "",
                "",
                "",
            ]
        ],
    )
    (row,) = pod_attributes.lookup_rows(columns_for(LOOKUP_HEADERS), rows)
    assert len(row["meaning"]) == 240


# ------------------------------------------------------------------ metadata
def test_the_user_keys_of_one_attribute_collapse_into_one_row() -> None:
    """The report spends a row per user key; the workspace wants one row."""
    rows = rows_for(
        METADATA_HEADERS,
        [
            ["ACAOverride", "ACAOverride", "AcaReportingId", "Yes", "PersonNumber", "NUMBER", ""],
            [
                "ACAOverride",
                "ACAOverride",
                "AcaReportingId",
                "Yes",
                "LegalEntityName",
                "NUMBER",
                "",
            ],
            ["ACAOverride", "ACAOverride", "AcaReportingId", "Yes", "PersonNumber", "NUMBER", ""],
        ],
    )
    (row,) = pod_attributes.metadata_rows(columns_for(METADATA_HEADERS), rows)
    assert row["attribute_name"] == "AcaReportingId"
    assert row["user_key_names"] == ["PersonNumber", "LegalEntityName"]
    assert row["required"] is True
    assert row["data_type"] == "NUMBER"
    assert row["data_type_ambiguous"] is False


def test_required_wins_on_any_yes() -> None:
    """A false mandatory costs a glance; a missed one costs a failed load."""
    rows = rows_for(
        METADATA_HEADERS,
        [
            ["Worker", "PersonName", "LastName", "No", "", "VARCHAR", ""],
            ["Worker", "PersonName", "LastName", "Yes", "PersonNumber", "VARCHAR", ""],
        ],
    )
    (row,) = pod_attributes.metadata_rows(columns_for(METADATA_HEADERS), rows)
    assert row["required"] is True


def test_a_disagreement_about_the_data_type_is_kept_and_flagged() -> None:
    rows = rows_for(
        METADATA_HEADERS,
        [
            ["CommonNote", "CommonNote", "ObjectId", "No", "", "NUMBER", ""],
            ["CommonNote", "CommonNote", "ObjectId", "No", "", "NUMBER", ""],
            ["CommonNote", "CommonNote", "ObjectId", "No", "", "VARCHAR", ""],
        ],
    )
    (row,) = pod_attributes.metadata_rows(columns_for(METADATA_HEADERS), rows)
    assert row["data_type"] == "NUMBER", "the most frequent wins"
    assert sorted(row["data_types"]) == ["NUMBER", "VARCHAR"]
    assert row["data_type_ambiguous"] is True


def test_a_blank_data_type_stays_blank_and_is_not_a_disagreement() -> None:
    """4790 rows in one instance's report give no type at all."""
    rows = rows_for(METADATA_HEADERS, [["Worker", "PersonName", "Oddity", "No", "", "", ""]])
    (row,) = pod_attributes.metadata_rows(columns_for(METADATA_HEADERS), rows)
    assert row["data_type"] == ""
    assert row["data_types"] == []
    assert row["data_type_ambiguous"] is False


def test_attributes_of_different_components_stay_apart() -> None:
    rows = rows_for(
        METADATA_HEADERS,
        [
            ["Worker", "PersonName", "EffectiveStartDate", "Yes", "", "DATE", ""],
            ["Worker", "PersonAddress", "EffectiveStartDate", "No", "", "DATE", ""],
        ],
    )
    built = pod_attributes.metadata_rows(columns_for(METADATA_HEADERS), rows)
    assert len(built) == 2
    assert {r["component_name"]: r["required"] for r in built} == {
        "PersonName": True,
        "PersonAddress": False,
    }


def test_the_first_helper_text_is_kept() -> None:
    rows = rows_for(
        METADATA_HEADERS,
        [
            ["Worker", "PersonName", "LastName", "Yes", "", "VARCHAR", ""],
            ["Worker", "PersonName", "LastName", "Yes", "", "VARCHAR", "For new records"],
        ],
    )
    (row,) = pod_attributes.metadata_rows(columns_for(METADATA_HEADERS), rows)
    assert row["helper_text"] == "For new records"


# -------------------------------------------------------- keeping it per report
def test_reloading_one_report_replaces_only_its_own_rows(app_db: Session, seeded: None) -> None:
    """A customer may hold several reports of a shape. Reloading one must not
    empty another's rows, so the projection is keyed by the report's table."""
    pod_id = app_db.scalars(select(Pod.id).order_by(Pod.id)).first()
    assert pod_id is not None
    columns = columns_for(LOOKUP_HEADERS)

    def row(code: str, value: str) -> list[str]:
        return [
            "Manage Common Lookup",
            "Worker",
            "PersonName",
            "LegislationCode",
            code,
            value,
            value,
            "",
            "Y",
            "",
            "",
            "",
        ]

    first = pod_attributes.project(
        app_db,
        pod_id,
        "rpt_lookups",
        columns,
        rows_for(LOOKUP_HEADERS, [row("a", "US"), row("a", "GB")]),
    )
    second = pod_attributes.project(
        app_db, pod_id, "rpt_other_lookups", columns, rows_for(LOOKUP_HEADERS, [row("b", "FR")])
    )
    assert first == ("lookup", 2)
    assert second == ("lookup", 1)

    # The first report comes back with one row instead of two.
    again = pod_attributes.project(
        app_db, pod_id, "rpt_lookups", columns, rows_for(LOOKUP_HEADERS, [row("a", "US")])
    )
    assert again == ("lookup", 1)

    kept = app_db.scalars(
        select(PodAttributeLookup.table_name).where(PodAttributeLookup.pod_id == pod_id)
    ).all()
    assert sorted(kept) == ["rpt_lookups", "rpt_other_lookups"]


def test_a_report_of_neither_shape_projects_nothing(app_db: Session, seeded: None) -> None:
    pod_id = app_db.scalars(select(Pod.id).order_by(Pod.id)).first()
    assert pod_id is not None
    columns = columns_for(["Person Number", "Full Name"])
    rows = rows_for(["Person Number", "Full Name"], [["1", "Ada"]])
    assert pod_attributes.project(app_db, pod_id, "rpt_workers", columns, rows) is None
    assert app_db.scalars(select(PodAttributeLookup.id)).all() == []
