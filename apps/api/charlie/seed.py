"""Load the mockup's demo data (local, test and dev only).

    uv run python -m charlie.seed [path/to/seed.json | -]

`-` reads the JSON from stdin, which is how CI seeds a running container.

Accounts go to the identity database; pods, the HDL catalog, workspaces,
access and rules go to the server's database. Idempotent: users are matched
by username and updated; core data is only loaded into an empty catalog.
"""

import json
import sys
from pathlib import Path
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.config import get_settings
from charlie.db import get_identity_sessionmaker, get_sessionmaker
from charlie.models import (
    AttributeOverride,
    CatalogBusinessObject,
    CatalogComponent,
    CatalogModule,
    CollectionBusinessObject,
    CollectionModule,
    ComponentAttribute,
    ComponentTemplate,
    CustomerPod,
    Pod,
    PodEnv,
    PodStatus,
    Role,
    Rule,
    RuleScope,
    RuleSeverity,
    RuleStatus,
    User,
    UserLoadPod,
    Workspace,
    WorkspaceComponent,
    WorkspaceMember,
    WorkspaceRule,
)
from charlie.services import secrets
from charlie.services.secrets import DEV_KEYRING, Keyring

ROLES = {"Administrator": Role.admin, "Analyst": Role.analyst, "Customer": Role.customer}


def seed_users(identity_db: Session, accounts: list[dict[str, Any]]) -> int:
    for account in accounts:
        username = account["username"]
        user = identity_db.scalar(select(User).where(User.username == username))
        if user is None:
            user = User(username=username)
            identity_db.add(user)
        user.display_name = account.get("displayName", username)
        user.email = f"{username.lower()}@charlie.local"
        user.role = ROLES[account["role"]]
        user.active = True
    return len(accounts)


# Stands in for a password on demo pods the seed marks as having one; they
# point at hosts that are not real pods, so it is never sent anywhere useful.
DEMO_PASSWORD = "demo-only-not-a-real-password"  # noqa: S105


def seed_core(
    db: Session, identity_db: Session, data: dict[str, Any], keyring: Keyring | None = None
) -> bool:
    """Pods, catalog, workspaces, access, rules. Skipped if a catalog exists."""
    keyring = keyring or Keyring.parse(DEV_KEYRING)
    if db.scalar(select(func.count()).select_from(CatalogModule)):
        return False
    identity_db.flush()
    user_ids = {u.username: u.id for u in identity_db.scalars(select(User))}

    pods: dict[int, Pod] = {}
    for p in data["pods"]:
        pod = Pod(
            name=p["name"],
            customer=p["customer"],
            env=PodEnv(p["env"]),
            base_url=p.get("url", ""),
            service_account=p.get("oracleUser", ""),
            status=PodStatus.connected if p.get("status") == "Connected" else PodStatus.not_tested,
        )
        db.add(pod)
        if p.get("secret_set"):
            db.flush()  # the secret is bound to the pod's id
            secrets.store(db, keyring, pod, DEMO_PASSWORD, "seed")
        pods[p["id"]] = pod

    components: dict[str, CatalogComponent] = {}
    for m_pos, (module_name, objects) in enumerate(data["catalogLibrary"].items()):
        module = CatalogModule(name=module_name, position=m_pos)
        for b_pos, (bo_name, names) in enumerate(objects.items()):
            bo = CatalogBusinessObject(name=bo_name, position=b_pos)
            for c_pos, name in enumerate(names):
                # The demo catalog is all mandatory; new components added in
                # the console start optional.
                component = CatalogComponent(name=name, position=c_pos, mandatory=True)
                bo.components.append(component)
                components[name] = component
            module.business_objects.append(bo)
        db.add(module)
    db.flush()

    # The data collection tree opens as a clone of the catalog, the same
    # copy a0049 makes for a console that already has one. From here the two
    # are maintained apart: what the console loads and what the customer is
    # asked to fill in are different lists (`charlie.models.collection`).
    for m_pos, (module_name, objects) in enumerate(data["catalogLibrary"].items()):
        collected = CollectionModule(name=module_name, position=m_pos)
        for b_pos, bo_name in enumerate(objects):
            collected.business_objects.append(
                CollectionBusinessObject(name=bo_name, position=b_pos)
            )
        db.add(collected)
    db.flush()

    # The nesting, once every component exists to be pointed at. Oracle's own
    # Worker is a hierarchy - a Work Relationship holds Work Terms, which hold
    # an Assignment - and a catalog that lists the three as siblings describes
    # a shape no pod has. `componentParents` is {child: parent}, by name,
    # within one business object.
    for child, parent in data.get("componentParents", {}).items():
        components[child].parent_id = components[parent].id
    db.flush()

    attributes: dict[tuple[str, str], ComponentAttribute] = {}
    table = data.get("attributes", {})
    for name, component in components.items():
        listed = table.get(name) or table.get("_default") or []
        for position, a in enumerate(listed):
            attr = ComponentAttribute(
                component_id=component.id,
                name=a["name"],
                position=position,
                data_type=a.get("type", "VARCHAR"),
                required=bool(a.get("required")),
                key=bool(a.get("key")),
                included=a.get("included", True) is not False,
                lookup=a.get("lookupValue") or "",
                transformation=a.get("dataTransformation") or "",
            )
            db.add(attr)
            attributes[(name, a["name"])] = attr
        if listed:
            # The template those attributes came from. In the console they can
            # only have come from one - uploading a .dat is what sets them -
            # and a component without one is not ready to be loaded: the HDL
            # Library says so, and a workspace will not take it
            # (`charlie.routers.workspaces`). So the demo data says where its
            # own attributes came from, rather than describing a state the
            # console cannot produce. No file is stored for it: nothing reads
            # a template's bytes back, and `file_key` empty is what every
            # reader of it already treats as "no file here".
            db.add(
                ComponentTemplate(
                    component_id=component.id,
                    file_name=f"{name.replace(' ', '')}.dat",
                    file_key="",
                    attribute_count=len(listed),
                    record_count=0,
                    uploaded_by="admin",
                )
            )
    db.flush()

    workspaces: dict[int, Workspace] = {}
    for w in data["workspaces"]:
        workspace = Workspace(
            name=w["name"], pod_id=pods[w["podId"]].id, created_by=user_ids.get(w["created_by"])
        )
        names = [
            c for objects in w["structure"].values() for group in objects.values() for c in group
        ]
        workspace.components = [WorkspaceComponent(component_id=components[c].id) for c in names]
        db.add(workspace)
        workspaces[w["id"]] = workspace
    db.flush()

    for w in data["workspaces"]:
        for component_name, flags in (w.get("attributeOverrides") or {}).items():
            for attr_name, values in flags.items():
                target = attributes.get((component_name, attr_name))
                if target is None:
                    continue
                db.add(
                    AttributeOverride(
                        workspace_id=workspaces[w["id"]].id,
                        attribute_id=target.id,
                        **{f: values[f] for f in ("required", "key", "included") if f in values},
                    )
                )

    for mock in data["users"]:
        uid = user_ids.get(mock["username"])
        if uid is None or mock["role"] == "Administrator":
            continue
        for wid in mock.get("workspaces", []):
            db.add(WorkspaceMember(workspace_id=workspaces[wid].id, user_id=uid))
        for pid in mock.get("loadPods", []):
            db.add(UserLoadPod(user_id=uid, pod_id=pods[pid].id))
        for pid in mock.get("customerPods", []):
            db.add(CustomerPod(user_id=uid, pod_id=pods[pid].id))

    rules: dict[int, Rule] = {}
    # The built-in kinds the library already holds. A migration ships one of
    # them (a0047) and the mockup's data names it too, so seeding a database
    # that has just been migrated would otherwise give it the rule twice. A
    # built-in is its kind: there is no second rule of one.
    built_in = set(
        db.scalars(select(Rule.kind).where(Rule.scope == RuleScope.common, Rule.kind != ""))
    )
    for r in data["rules"]:
        common = r.get("scope") == "common"
        author = r.get("created_by", "")
        if common and r.get("kind", "") in built_in:
            continue
        rule = Rule(
            name=r["name"],
            description=r.get("description", ""),
            scope=RuleScope.common if common else RuleScope.component,
            component_id=None if common else components[r["component"]].id,
            sql=r.get("sql", "") or "",
            conditions=r.get("conditions") or [],
            # What a finding means, and whether the records it flags still go
            # into the .dat. Both left to the column defaults where the data
            # does not say - an error that keeps its records, which is what
            # every rule the mockup carries was seeded as.
            severity=RuleSeverity(r.get("severity", "error")),
            include_in_dat=r.get("includeInDat", True),
            kind=r.get("kind", ""),
            generated_by=r.get("generated_by", "manual"),
            status=RuleStatus(r.get("status", "draft")),
            author_id=user_ids.get(author),
            author_name=author,
            reviewed_by=r.get("reviewed_by", ""),
            review_note=r.get("review_note", ""),
        )
        db.add(rule)
        rules[r["id"]] = rule
    db.flush()

    for a in data.get("ruleAssignments", []):
        if a["component"] not in components or a["ruleId"] not in rules:
            continue
        db.add(
            WorkspaceRule(
                workspace_id=workspaces[a["workspaceId"]].id,
                rule_id=rules[a["ruleId"]].id,
                component_id=components[a["component"]].id,
                active=a.get("isActive", True),
                added_by=a.get("added_by", ""),
            )
        )
    db.flush()
    return True


def main(argv: list[str]) -> None:
    settings = get_settings()
    if not settings.is_local and settings.env != "dev":
        raise SystemExit(f"Refusing to seed demo data in {settings.env}")
    source = argv[1] if len(argv) > 1 else settings.seed_path
    raw = sys.stdin.read() if source == "-" else Path(source).read_text(encoding="utf-8")
    data = json.loads(raw)
    with get_identity_sessionmaker().begin() as identity_db, get_sessionmaker().begin() as db:
        count = seed_users(identity_db, data["users"])
        loaded = seed_core(db, identity_db, data, secrets.get_keyring(settings))
    where = "stdin" if source == "-" else source
    extra = (
        " plus pods, catalog, workspaces and rules" if loaded else " (core data already present)"
    )
    print(f"Seeded {count} users{extra} from {where}")


if __name__ == "__main__":
    main(sys.argv)
