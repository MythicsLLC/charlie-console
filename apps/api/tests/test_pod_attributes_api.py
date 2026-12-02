"""The workspace grid over the pod's own facts, and the lookup popup."""

from collections.abc import Callable
from typing import Any

from sqlalchemy.orm import Session, sessionmaker

from charlie.models import PodAttributeLookup, PodAttributeMetadata
from charlie.models.base import utcnow
from charlie.services import transform
from tests.conftest import Api, Ctx


def seed_pod(
    maker: sessionmaker[Session],
    pod_id: int,
    *,
    lookups: list[dict[str, Any]] | None = None,
    metadata: list[dict[str, Any]] | None = None,
) -> None:
    """Put what a pod returned straight into the projected tables."""
    with maker() as db:
        for row in lookups or []:
            db.add(
                PodAttributeLookup(
                    pod_id=pod_id,
                    table_name="rpt_lookups",
                    lov_type=row.get("lov_type", "Manage Common Lookup"),
                    bo_name=row.get("bo_name", "Worker"),
                    component_name=row.get("component_name", "PersonName"),
                    attribute_name=row["attribute_name"],
                    code_name=row["code_name"],
                    value=row.get("value", ""),
                    meaning=row.get("meaning", ""),
                    description="",
                    enabled_flag=row.get("enabled_flag", "Y"),
                    effective_date=row.get("effective_date", ""),
                    country="",
                    dff_name="",
                    batch_at=utcnow(),
                )
            )
        for row in metadata or []:
            db.add(
                PodAttributeMetadata(
                    pod_id=pod_id,
                    table_name="rpt_mandatory",
                    bo_name=row.get("bo_name", "Worker"),
                    component_name=row.get("component_name", "PersonName"),
                    attribute_name=row["attribute_name"],
                    required=row.get("required", False),
                    data_type=row.get("data_type", ""),
                    data_types=row.get("data_types", []),
                    data_type_ambiguous=row.get("data_type_ambiguous", False),
                    user_key_names=row.get("user_key_names", []),
                    helper_text=row.get("helper_text", ""),
                    batch_at=utcnow(),
                )
            )
        db.commit()


def attrs_of(api: Api, ctx: Ctx) -> dict[str, dict[str, Any]]:
    listed = api.get(f"{ctx.base}/components/{ctx.person}/attributes").json()
    return {a["name"]: a for a in listed}


# ------------------------------------------------------------- over the grid
def test_the_catalog_shows_while_the_pod_has_loaded_nothing(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """No cell empties because a report has not been run."""
    attr = attrs_of(login("user"), ctx)["LegislationCode"]
    assert attr["lookup"] == "legislation_code"
    assert attr["lookupSource"] == "catalog"
    assert attr["instanceLoadedAt"] is None


def test_the_pods_lookup_wins_over_the_catalogs(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    seed_pod(
        maker,
        ctx.workspace["podId"],
        lookups=[
            {"attribute_name": "LegislationCode", "code_name": "HCM_LEGISLATION", "value": "US"}
        ],
    )
    attr = attrs_of(login("user"), ctx)["LegislationCode"]
    assert attr["lookup"] == "HCM_LEGISLATION"
    assert attr["lookups"] == ["HCM_LEGISLATION"]
    assert attr["lookupSource"] == "component"
    assert attr["instanceLoadedAt"]


def test_a_pod_wide_setup_reaches_an_attribute_by_name_alone(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """The fifteen setup types name no component, so they match on the name."""
    seed_pod(
        maker,
        ctx.workspace["podId"],
        lookups=[
            {
                "lov_type": "Manage Legislation Codes",
                "bo_name": "",
                "component_name": "",
                "attribute_name": "LegislationCode",
                "code_name": "LegislationCode",
                "value": "GB",
            }
        ],
    )
    attr = attrs_of(login("user"), ctx)["LegislationCode"]
    assert attr["lookupSource"] == "setup"
    assert attr["lookups"] == ["LegislationCode"]


def test_a_component_scoped_lookup_beats_a_pod_wide_setup(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    seed_pod(
        maker,
        ctx.workspace["podId"],
        lookups=[
            {"attribute_name": "NameType", "code_name": "PER_NAME_TYPE", "value": "GLOBAL"},
            {
                "bo_name": "",
                "component_name": "",
                "attribute_name": "NameType",
                "code_name": "SOMETHING_WIDER",
                "value": "X",
            },
        ],
    )
    attr = attrs_of(login("user"), ctx)["NameType"]
    assert attr["lookupSource"] == "component"
    assert attr["lookups"] == ["PER_NAME_TYPE"]


def test_the_transform_cell_is_filled_from_the_type_with_nothing_loaded(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """The column stood empty on a real pod because the wording was generated
    only where the pod knew a type. The loader formats by the attribute's own
    type (`transform.transform` reads the data_type carried by
    `effective_attributes`), so the cell says what it does either way.
    """
    attrs = attrs_of(login("user"), ctx)
    start = attrs["EffectiveStartDate"]
    assert start["instanceLoadedAt"] is None, "no report is loaded in this workspace"
    assert start["dataType"] == "DATE"
    assert start["transformation"] == transform.DESCRIPTIONS["DATE"]
    # A varchar loads as written, so the cell claims nothing - the catalog
    # was seeded saying this one is trimmed, and nothing trims it.
    assert attrs["LastName"]["dataType"] == "VARCHAR"
    assert attrs["LastName"]["transformation"] == ""


def test_the_wording_follows_the_loader_even_when_the_pod_disagrees(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """The pod's type is reported beside the cell, never in place of it: the
    load will format by the catalog's type, so that is what the cell says."""
    seed_pod(
        maker,
        ctx.workspace["podId"],
        metadata=[
            {"attribute_name": "EffectiveStartDate", "data_type": "VARCHAR", "required": True}
        ],
    )
    attr = attrs_of(login("user"), ctx)["EffectiveStartDate"]
    assert attr["dataType"] == "DATE"
    assert attr["transformation"] == transform.DESCRIPTIONS["DATE"]
    assert attr["instanceDataType"] == "VARCHAR"


def test_the_instances_view_is_reported_without_moving_the_catalogs(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """A report must not quietly change what a validation run stages."""
    before = attrs_of(login("user"), ctx)["LastName"]
    seed_pod(
        maker,
        ctx.workspace["podId"],
        metadata=[
            {
                "attribute_name": "LastName",
                "data_type": "NUMBER",
                "data_types": ["NUMBER", "VARCHAR"],
                "data_type_ambiguous": True,
                "required": not before["required"],
                "user_key_names": ["PersonNumber"],
            }
        ],
    )
    after = attrs_of(login("user"), ctx)["LastName"]
    assert after["dataType"] == before["dataType"], "the catalog's type still stages the run"
    assert after["required"] == before["required"], "the catalog's decision still loads"
    assert after["instanceRequired"] == (not before["required"])
    assert after["dataTypeAmbiguous"] is True
    assert sorted(after["instanceDataTypes"]) == ["NUMBER", "VARCHAR"]
    assert after["userKeyNames"] == ["PersonNumber"]


# ----------------------------------------------------------------- the popup
def test_the_popup_searches_and_pages_the_values(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    seed_pod(
        maker,
        ctx.workspace["podId"],
        lookups=[
            {
                "attribute_name": "LegislationCode",
                "code_name": "HCM_LEGISLATION",
                "value": code,
                "meaning": meaning,
            }
            for code, meaning in [
                ("US", "United States"),
                ("GB", "United Kingdom"),
                ("IN", "India"),
                ("FR", "France"),
            ]
        ],
    )
    analyst = login("user")
    attr = attrs_of(analyst, ctx)["LegislationCode"]
    path = f"{ctx.base}/components/{ctx.person}/attributes/{attr['id']}/lookup-values"

    page = analyst.get(f"{path}?pageSize=2").json()
    assert page["total"] == 4
    assert len(page["values"]) == 2
    assert page["lookups"] == ["HCM_LEGISLATION"]
    assert page["podName"]
    assert page["loadedAt"]

    second = analyst.get(f"{path}?pageSize=2&page=2").json()
    assert [v["value"] for v in page["values"]] != [v["value"] for v in second["values"]]

    # Searched on the code an analyst types or on what it means.
    assert [v["value"] for v in analyst.get(f"{path}?q=united").json()["values"]] == ["GB", "US"]
    assert analyst.get(f"{path}?q=India").json()["total"] == 1
    assert analyst.get(f"{path}?q=nowhere").json()["total"] == 0
    # And on the lookup's own name, which the popup shows in a column of its
    # own: typing what is on screen has to find something.
    assert analyst.get(f"{path}?q=HCM_LEGIS").json()["total"] == 4


def test_a_search_that_matches_nothing_is_not_an_unloaded_report(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """`loadedAt` answers "has the pod run the report?" and nothing else.

    Read from the searched rows, a typo emptied it, and the popup reads a null
    `loadedAt` as "never loaded" - the one state it hides the search box in.
    So the box disappeared mid-word and took the typo with it.
    """
    seed_pod(
        maker,
        ctx.workspace["podId"],
        lookups=[
            {
                "attribute_name": "LegislationCode",
                "code_name": "HCM_LEGISLATION",
                "value": "US",
                "meaning": "United States",
            }
        ],
    )
    analyst = login("user")
    attr = attrs_of(analyst, ctx)["LegislationCode"]
    path = f"{ctx.base}/components/{ctx.person}/attributes/{attr['id']}/lookup-values"

    miss = analyst.get(f"{path}?q=nowhere").json()
    assert miss["total"] == 0
    assert miss["loadedAt"] is not None, "the report ran; this search just found nothing"
    # Still true when the search is narrowed to one of the attribute's lookups.
    narrowed = analyst.get(f"{path}?codeName=HCM_LEGISLATION&q=nowhere").json()
    assert narrowed["total"] == 0 and narrowed["loadedAt"] is not None


def test_the_popup_can_tell_no_load_from_an_empty_lookup(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    """A null loadedAt means this pod never ran the report, which the popup
    says differently from a lookup that came back with no values."""
    analyst = login("user")
    attr = attrs_of(analyst, ctx)["LegislationCode"]
    answer = analyst.get(
        f"{ctx.base}/components/{ctx.person}/attributes/{attr['id']}/lookup-values"
    ).json()
    assert answer["total"] == 0
    assert answer["loadedAt"] is None


def test_one_lookup_can_be_asked_for_where_an_attribute_has_two(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """Twenty attributes in a real instance bind to two lookups."""
    seed_pod(
        maker,
        ctx.workspace["podId"],
        lookups=[
            {"attribute_name": "NameType", "code_name": "HRC_YES_NO", "value": "Y"},
            {"attribute_name": "NameType", "code_name": "YES_NO", "value": "N"},
        ],
    )
    analyst = login("user")
    attr = attrs_of(analyst, ctx)["NameType"]
    assert attr["lookups"] == ["HRC_YES_NO", "YES_NO"], "ordered, so the cell is stable"
    path = f"{ctx.base}/components/{ctx.person}/attributes/{attr['id']}/lookup-values"
    assert analyst.get(path).json()["total"] == 2
    one = analyst.get(f"{path}?codeName=YES_NO").json()
    assert one["total"] == 1
    assert one["values"][0]["value"] == "N"


def test_an_attribute_of_another_component_is_not_readable_here(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    analyst = login("user")
    other = analyst.get(f"{ctx.base}/components/{ctx.assignment}/attributes").json()[0]
    answer = analyst.get(
        f"{ctx.base}/components/{ctx.person}/attributes/{other['id']}/lookup-values"
    )
    assert answer.status_code == 404
