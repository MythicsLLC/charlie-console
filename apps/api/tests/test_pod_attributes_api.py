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


# ---------------------------------------- the codes a rule's SQL can name
"""A rule comparing `action_code = 'HIRE'` names a value the customer's
instance defines, and one instance's actions are not the next one's. Typed
from memory, a rule goes looking for TERMINATION where the pod says TERM and
passes every record it was written to catch. The editor offers the pod's own
codes instead, from the lookups its report already loaded."""

ACTIONS = [
    {
        "attribute_name": "ActionCode",
        "code_name": "ACTION_TYPE",
        "value": "HIRE",
        "meaning": "Hire",
    },
    {
        "attribute_name": "ActionCode",
        "code_name": "ACTION_TYPE",
        "value": "REHIRE",
        "meaning": "Rehire",
    },
    {
        "attribute_name": "ActionCode",
        "code_name": "ACTION_TYPE",
        "value": "TERM",
        "meaning": "Termination",
    },
    {
        "attribute_name": "ActionCode",
        "code_name": "ACTION_TYPE",
        "value": "GLB_TRANSFER",
        "meaning": "Global transfer",
        "enabled_flag": "N",
    },
    # The same code reaching the instance through a second attribute: an
    # author wants it once, not twice.
    {"attribute_name": "Action", "code_name": "ACTION_TYPE", "value": "HIRE", "meaning": "Hire"},
    {
        "attribute_name": "AssignmentStatus",
        "code_name": "ASSIGNMENT_STATUS",
        "value": "ACTIVE",
        "meaning": "Active",
    },
]


def test_a_rules_author_is_offered_the_pods_own_codes(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    seed_pod(maker, ctx.workspace["podId"], lookups=ACTIONS)
    api = login("user")

    # Which lookups this pod has anything for.
    found = api.get(f"/api/rules/pod-values?podId={ctx.workspace['podId']}").json()
    assert found["lookups"] == ["ACTION_TYPE", "ASSIGNMENT_STATUS"]
    assert found["values"] == [], "nothing until a lookup is named"

    # And the codes in one of them, each once, whatever reached it.
    actions = api.get(
        f"/api/rules/pod-values?podId={ctx.workspace['podId']}&lookup=ACTION_TYPE"
    ).json()
    assert [v["value"] for v in actions["values"]] == ["GLB_TRANSFER", "HIRE", "REHIRE", "TERM"]
    assert [v["meaning"] for v in actions["values"]][1] == "Hire"
    # A code the instance has turned off is still offered - a rule may be
    # about exactly that - and says so.
    assert actions["values"][0]["enabled"] is False
    assert actions["values"][1]["enabled"] is True


def test_the_codes_can_be_searched(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    seed_pod(maker, ctx.workspace["podId"], lookups=ACTIONS)
    api = login("user")
    found = api.get(
        f"/api/rules/pod-values?podId={ctx.workspace['podId']}&lookup=ACTION_TYPE&q=hire"
    ).json()
    assert [v["value"] for v in found["values"]] == ["HIRE", "REHIRE"]
    # By what it means as well as by its code, which is how an analyst knows
    # it: nobody looks for GLB_TRANSFER.
    by_meaning = api.get(
        f"/api/rules/pod-values?podId={ctx.workspace['podId']}&lookup=ACTION_TYPE&q=transfer"
    ).json()
    assert [v["value"] for v in by_meaning["values"]] == ["GLB_TRANSFER"]


def test_a_pod_nobody_has_loaded_says_so_rather_than_failing(
    login: Callable[[str], Api], ctx: Ctx
) -> None:
    found = login("user").get(f"/api/rules/pod-values?podId={ctx.workspace['podId']}").json()
    assert found == {"lookups": [], "values": []}
    assert login("user").client.get("/api/rules/pod-values?podId=99999").status_code == 404


# ------------------------------------------- assignment types and their codes
# What the instance's report says about the two attributes a pod's setup is
# written from: which lookup holds its assignment types, and which its action
# codes. Neither lookup is named anywhere in the console - these are the
# instance's own names, and another customer's are different words.
ASSIGNMENT_TYPES = [
    {
        "attribute_name": "AssignmentType",
        "component_name": "Assignment",
        "code_name": "PER_ASG_TYPE",
        "value": "E",
        "meaning": "Employee",
    },
    {
        "attribute_name": "Assignment Type",  # the same attribute, spelt as the report spells it
        "component_name": "Assignment",
        "code_name": "PER_ASG_TYPE",
        "value": "C",
        "meaning": "Contingent worker",
    },
    *ACTIONS,
]

SETUP = {
    "version": 2,
    "actionCodes": {
        "E": {"hire": ["HIRE"], "rehire": ["REHIRE"], "termination": ["TERM"]},
        "C": {"hire": ["ADD_CWK"], "globalTransfer": ["GLB_TRANSFER"]},
    },
    "statusMapping": {"rules": [], "else": "INACTIVE"},
}


def test_the_assignment_types_are_read_off_the_pod(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """Nobody types them: the instance's own report says which lookup holds
    its assignment types, and the setup dialog asks for that lookup's codes."""
    pod = ctx.workspace["podId"]
    seed_pod(maker, pod, lookups=ASSIGNMENT_TYPES)
    found = login("admin").get(f"/api/pods/{pod}/assignment-types").json()

    assert found["lookup"] == "PER_ASG_TYPE" and found["chosen"] is False
    assert [(t["value"], t["meaning"]) for t in found["types"]] == [
        ("C", "Contingent worker"),
        ("E", "Employee"),
    ]
    # And the codes the instance holds for an action, so the boxes offer what
    # the pod has rather than what somebody remembers.
    assert [c["value"] for c in found["actionCodes"]] == [
        "GLB_TRANSFER",
        "HIRE",
        "REHIRE",
        "TERM",
    ]
    assert "ACTION_TYPE" in found["lookups"] and "PER_ASG_TYPE" in found["lookups"]


def test_an_administrator_names_the_lookup_when_the_report_does_not(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """An instance that binds `AssignmentType` to nothing leaves the types
    unfindable. The dialog offers every lookup it has, and the answer is kept
    on the setup so nobody is asked twice."""
    pod = ctx.workspace["podId"]
    # The same values, reaching the instance through an attribute of another
    # name: nothing resolves them.
    seed_pod(
        maker,
        pod,
        lookups=[{**row, "attribute_name": "WorkerKind"} for row in ASSIGNMENT_TYPES[:2]],
    )
    admin = login("admin")
    found = admin.get(f"/api/pods/{pod}/assignment-types").json()
    assert found["lookup"] == "" and found["types"] == []
    assert found["lookups"] == ["PER_ASG_TYPE"], "but it can be named"

    named = admin.get(f"/api/pods/{pod}/assignment-types?lookup=PER_ASG_TYPE").json()
    assert named["chosen"] is True
    assert [t["value"] for t in named["types"]] == ["C", "E"]

    saved = admin.send(
        "PUT",
        f"/api/pods/{pod}/misc-setup",
        {**SETUP, "assignmentTypeLookup": "PER_ASG_TYPE"},
    )
    assert saved.status_code == 200, saved.text
    kept = admin.get(f"/api/pods/{pod}/assignment-types").json()
    assert kept["lookup"] == "PER_ASG_TYPE" and [t["value"] for t in kept["types"]] == ["C", "E"]


def test_a_rules_author_is_offered_the_codes_by_assignment_type(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """The chips in the SQL editor: the types the pod reports, and under each
    the codes its setup names for hiring, rehiring, terminating and
    transferring. An employee's HIRE is a contingent worker's ADD_CWK, and the
    author picks rather than remembers."""
    pod = ctx.workspace["podId"]
    seed_pod(maker, pod, lookups=ASSIGNMENT_TYPES)
    admin, analyst = login("admin"), login("user")
    assert admin.send("PUT", f"/api/pods/{pod}/misc-setup", SETUP).status_code == 200

    found = analyst.get(f"/api/rules/pod-codes?workspaceId={ctx.workspace['id']}").json()
    assert found["podId"] == pod and found["note"] == ""
    assert [t["value"] for t in found["assignmentTypes"]] == ["C", "E"]
    contingent, employee = found["assignmentTypes"]
    assert contingent["meaning"] == "Contingent worker"
    # Only what the setup names: an event it says nothing about offers nothing.
    assert contingent["groups"] == {"hire": ["ADD_CWK"], "globalTransfer": ["GLB_TRANSFER"]}
    assert employee["groups"] == {"hire": ["HIRE"], "rehire": ["REHIRE"], "termination": ["TERM"]}


def test_the_codes_are_the_workspaces_own_and_say_when_there_are_none(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    pod = ctx.workspace["podId"]
    workspace = ctx.workspace["id"]
    analyst = login("user")

    # Nothing loaded and nothing set up: the answer says what to do about it.
    empty = analyst.get(f"/api/rules/pod-codes?workspaceId={workspace}").json()
    assert empty["assignmentTypes"] == []
    assert "has not reported its assignment types" in empty["note"]

    # Reported, but nobody has said what its codes mean yet.
    seed_pod(maker, pod, lookups=ASSIGNMENT_TYPES)
    bare = analyst.get(f"/api/rules/pod-codes?workspaceId={workspace}").json()
    assert [t["value"] for t in bare["assignmentTypes"]] == ["C", "E"]
    assert all(t["groups"] == {} for t in bare["assignmentTypes"])
    assert "No action codes are set up" in bare["note"]

    # And a workspace this account is not in does not exist to it.
    assert (
        login("john.doe").client.get(f"/api/rules/pod-codes?workspaceId={workspace}").status_code
        == 404
    )


def test_a_type_the_setup_names_and_the_pod_no_longer_reports_is_still_offered(
    login: Callable[[str], Api], ctx: Ctx, maker: sessionmaker[Session]
) -> None:
    """A report loaded again without a type must not take its codes away: the
    rule being written is about records that are already staged."""
    pod = ctx.workspace["podId"]
    seed_pod(maker, pod, lookups=ASSIGNMENT_TYPES[1:])  # only the contingent worker
    admin, analyst = login("admin"), login("user")
    assert admin.send("PUT", f"/api/pods/{pod}/misc-setup", SETUP).status_code == 200

    found = analyst.get(f"/api/rules/pod-codes?workspaceId={ctx.workspace['id']}").json()
    assert [t["value"] for t in found["assignmentTypes"]] == ["C", "E"]
    gone = found["assignmentTypes"][1]
    assert gone["meaning"] == "", "the pod does not report it any more"
    assert gone["groups"]["hire"] == ["HIRE"]
