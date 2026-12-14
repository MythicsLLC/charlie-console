"""The HDL catalog (the HDL Library page): module > business object > component.

Everyone on staff reads it; only administrators change it. Deleting is
refused while anything still depends on the entry: a module needs no business
objects left, a business object no components, and a component must not be
in any workspace or rule.
"""

from typing import Any

from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.models import (
    CatalogBusinessObject,
    CatalogComponent,
    CatalogModule,
    ComponentAttribute,
    ComponentTemplate,
    Pod,
    PodModule,
    Report,
    Rule,
    Workspace,
    WorkspaceComponent,
)
from charlie.schemas.core import (
    BusinessObjectOut,
    BusinessObjectPatch,
    CatalogNameIn,
    ComponentIn,
    ComponentOut,
    ComponentPatch,
    ModuleOut,
    ReorderIn,
    TemplateSummary,
)
from charlie.services import audit
from charlie.services.queries import count_by

router = APIRouter(prefix="/api/catalog", tags=["catalog"])


def plural(count: int, word: str) -> str:
    return f"{count} {word}{'' if count == 1 else 's'}"


def catalog_tree(db: Session) -> list[ModuleOut]:
    # Children are loaded ordered by position; after a change in this request,
    # re-read them rather than trust collections loaded before it.
    db.flush()
    db.expire_all()
    workspace_counts = count_by(
        db,
        select(WorkspaceComponent.component_id, func.count()).group_by(
            WorkspaceComponent.component_id
        ),
    )
    rule_counts = count_by(db, select(Rule.component_id, func.count()).group_by(Rule.component_id))
    attribute_counts = count_by(
        db,
        select(ComponentAttribute.component_id, func.count()).group_by(
            ComponentAttribute.component_id
        ),
    )
    templates = {t.component_id: t for t in db.scalars(select(ComponentTemplate))}
    modules = db.scalars(select(CatalogModule).order_by(CatalogModule.position, CatalogModule.id))
    return [
        ModuleOut(
            id=m.id,
            name=m.name,
            business_objects=[
                BusinessObjectOut(
                    id=bo.id,
                    name=bo.name,
                    components=[
                        ComponentOut(
                            id=c.id,
                            name=c.name,
                            mandatory=c.mandatory,
                            parent_id=c.parent_id,
                            workspace_count=workspace_counts[c.id],
                            rule_count=rule_counts[c.id],
                            attribute_count=attribute_counts[c.id],
                            template=_template(templates.get(c.id)),
                        )
                        for c in bo.components
                    ],
                )
                for bo in m.business_objects
            ],
        )
        for m in modules
    ]


def _template(t: ComponentTemplate | None) -> TemplateSummary | None:
    if t is None:
        return None
    return TemplateSummary(
        file_name=t.file_name, attribute_count=t.attribute_count, uploaded_at=t.uploaded_at
    )


def _get(db: Db, model: type[Any], entity_id: int, label: str) -> Any:
    entity = db.get(model, entity_id)
    if entity is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"{label} not found")
    return entity


def _next_position(db: Db, column: Any, *where: Any) -> int:
    return int(db.scalar(select(func.coalesce(func.max(column), -1)).where(*where)) or 0) + 1


def _check_parent(
    db: Db, bo_id: int, parent_id: int | None, component_id: int | None = None
) -> None:
    """A parent must be another component of the same business object, and
    nesting must not loop back on itself."""
    if parent_id is None:
        return
    parent = db.get(CatalogComponent, parent_id)
    if parent is None or parent.business_object_id != bo_id:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            "A component can only nest under one in the same business object",
        )
    seen: set[int] = set()
    cursor: CatalogComponent | None = parent
    while cursor is not None:
        if cursor.id == component_id or cursor.id in seen:
            raise HTTPException(
                status.HTTP_400_BAD_REQUEST, "That would nest a component inside itself"
            )
        seen.add(cursor.id)
        cursor = db.get(CatalogComponent, cursor.parent_id) if cursor.parent_id else None


def _conflict(message: str) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, message)


@router.get("")
def get_catalog(db: Db, user: StaffUser) -> list[ModuleOut]:
    return catalog_tree(db)


# ------------------------------------------------------------------- modules
@router.post("/modules", status_code=status.HTTP_201_CREATED)
def create_module(body: CatalogNameIn, db: Db, user: AdminUser, request: Request) -> ModuleOut:
    if db.scalar(select(CatalogModule).where(CatalogModule.name == body.name)):
        raise _conflict(f"{body.name} is already in the catalog")
    module = CatalogModule(name=body.name, position=_next_position(db, CatalogModule.position))
    db.add(module)
    db.flush()
    audit.record(
        db,
        user,
        "create",
        "catalog_module",
        module.id,
        after={"name": module.name},
        request=request,
    )
    return ModuleOut(id=module.id, name=module.name, business_objects=[])


@router.patch("/modules/{module_id}")
def rename_module(
    module_id: int, body: CatalogNameIn, db: Db, user: AdminUser, request: Request
) -> list[ModuleOut]:
    module = _get(db, CatalogModule, module_id, "Module")
    clash = db.scalar(select(CatalogModule).where(CatalogModule.name == body.name))
    if clash and clash.id != module.id:
        raise _conflict(f"{body.name} is already in the catalog")
    before = module.name
    module.name = body.name
    audit.record(
        db,
        user,
        "rename",
        "catalog_module",
        module.id,
        before={"name": before},
        after={"name": body.name},
        request=request,
    )
    db.flush()
    return catalog_tree(db)


@router.delete("/modules/{module_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_module(module_id: int, db: Db, user: AdminUser, request: Request) -> None:
    module = _get(db, CatalogModule, module_id, "Module")
    if module.business_objects:
        names = ", ".join(bo.name for bo in module.business_objects)
        count = plural(len(module.business_objects), "business object")
        raise _conflict(f"{module.name} still has {count}: {names}. Delete them first.")
    # Reports name a module too, with a RESTRICT key behind them. Without
    # this the delete reaches the database and comes back as a 500 that says
    # nothing; with it, it says which reports are in the way.
    named = list(db.scalars(select(Report.name).where(Report.module_id == module.id)))
    if named:
        raise _conflict(
            f"{module.name} is the module of {plural(len(named), 'report')} in the Report "
            f"Library: {', '.join(named)}. Move them to another module first."
        )
    # And the pods marked as running it, behind a RESTRICT key of their own.
    running = list(
        db.scalars(
            select(Pod.name)
            .join(PodModule, PodModule.pod_id == Pod.id)
            .where(PodModule.module_id == module.id)
        )
    )
    if running:
        raise _conflict(
            f"{module.name} is run by {plural(len(running), 'pod')}: {', '.join(running)}. "
            "Take it off them first."
        )
    audit.record(
        db,
        user,
        "delete",
        "catalog_module",
        module.id,
        before={"name": module.name},
        request=request,
    )
    db.delete(module)


@router.put("/modules/order")
def reorder_modules(body: ReorderIn, db: Db, user: AdminUser) -> list[ModuleOut]:
    _reorder(db, list(db.scalars(select(CatalogModule))), body.ids)
    return catalog_tree(db)


# ---------------------------------------------------------- business objects
@router.post("/modules/{module_id}/business-objects", status_code=status.HTTP_201_CREATED)
def create_business_object(
    module_id: int, body: CatalogNameIn, db: Db, user: AdminUser, request: Request
) -> list[ModuleOut]:
    module = _get(db, CatalogModule, module_id, "Module")
    if any(bo.name == body.name for bo in module.business_objects):
        raise _conflict(f"{module.name} already has {body.name}")
    position = _next_position(
        db, CatalogBusinessObject.position, CatalogBusinessObject.module_id == module.id
    )
    bo = CatalogBusinessObject(module_id=module.id, name=body.name, position=position)
    db.add(bo)
    db.flush()
    audit.record(
        db,
        user,
        "create",
        "catalog_business_object",
        bo.id,
        after={"module": module.name, "name": bo.name},
        request=request,
    )
    db.expire(module)
    return catalog_tree(db)


@router.patch("/business-objects/{bo_id}")
def update_business_object(
    bo_id: int, body: BusinessObjectPatch, db: Db, user: AdminUser, request: Request
) -> list[ModuleOut]:
    """Rename a business object, or move it to another module.

    Moving one is only a regrouping: a module carries nothing of its own, so
    the object arrives whole, with its components and everything a workspace
    has staged against them.
    """
    bo = _get(db, CatalogBusinessObject, bo_id, "Business object")
    before = {"module": bo.module.name, "name": bo.name}
    name = body.name or bo.name
    module = bo.module
    if body.module_id is not None and body.module_id != bo.module_id:
        module = _get(db, CatalogModule, body.module_id, "Module")
    if any(o.name == name and o.id != bo.id for o in module.business_objects):
        raise _conflict(f"{module.name} already has {name}")
    bo.name = name
    if module.id != bo.module_id:
        # At the end of the module it arrives in, so it does not displace what
        # was already there.
        bo.position = _next_position(
            db, CatalogBusinessObject.position, CatalogBusinessObject.module_id == module.id
        )
        bo.module_id = module.id
    audit.record(
        db,
        user,
        "update",
        "catalog_business_object",
        bo.id,
        before=before,
        after={"module": module.name, "name": bo.name},
        request=request,
    )
    db.flush()
    db.expire_all()
    return catalog_tree(db)


@router.delete("/business-objects/{bo_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_business_object(bo_id: int, db: Db, user: AdminUser, request: Request) -> None:
    bo = _get(db, CatalogBusinessObject, bo_id, "Business object")
    if bo.components:
        names = ", ".join(c.name for c in bo.components)
        count = plural(len(bo.components), "component")
        raise _conflict(f"{bo.name} still has {count}: {names}. Delete them first.")
    audit.record(
        db,
        user,
        "delete",
        "catalog_business_object",
        bo.id,
        before={"name": bo.name},
        request=request,
    )
    db.delete(bo)


@router.put("/modules/{module_id}/business-objects/order")
def reorder_business_objects(
    module_id: int, body: ReorderIn, db: Db, user: AdminUser
) -> list[ModuleOut]:
    module = _get(db, CatalogModule, module_id, "Module")
    _reorder(db, list(module.business_objects), body.ids)
    return catalog_tree(db)


# ---------------------------------------------------------------- components
@router.post("/business-objects/{bo_id}/components", status_code=status.HTTP_201_CREATED)
def create_component(
    bo_id: int, body: ComponentIn, db: Db, user: AdminUser, request: Request
) -> list[ModuleOut]:
    bo = _get(db, CatalogBusinessObject, bo_id, "Business object")
    if any(c.name == body.name for c in bo.components):
        raise _conflict(f"{bo.name} already has {body.name}")
    position = _next_position(
        db, CatalogComponent.position, CatalogComponent.business_object_id == bo.id
    )
    _check_parent(db, bo.id, body.parent_id)
    component = CatalogComponent(
        business_object_id=bo.id,
        name=body.name,
        mandatory=body.mandatory,
        parent_id=body.parent_id,
        position=position,
    )
    db.add(component)
    db.flush()
    audit.record(
        db,
        user,
        "create",
        "catalog_component",
        component.id,
        after={"businessObject": bo.name, "name": component.name},
        request=request,
    )
    db.expire(bo)
    return catalog_tree(db)


def _subtree(db: Db, component: CatalogComponent) -> list[CatalogComponent]:
    """A component and everything nested under it, the parent first."""
    out = [component]
    children = db.scalars(
        select(CatalogComponent)
        .where(CatalogComponent.parent_id == component.id)
        .order_by(CatalogComponent.position, CatalogComponent.id)
    )
    for child in children:
        out.extend(_subtree(db, child))
    return out


def _rehome(db: Db, component: CatalogComponent, bo: CatalogBusinessObject) -> None:
    """Move a component to another business object, sub-components and all.

    The whole subtree goes, because a parent has to be in the same business
    object as its children; the component itself arrives un-nested, since
    whatever it was nested under stayed behind.

    Refused while a workspace uses it. A workspace's rows come from the
    Customer Data workbook of the business object the component was under, so
    moving it there would leave those rows reading from a workbook that no
    longer holds the sheet - a mess to unpick later, and nothing a regrouping
    of the catalog should do quietly.
    """
    moving = _subtree(db, component)
    names = {c.name for c in moving}
    clash = sorted(c.name for c in bo.components if c.name in names)
    if clash:
        raise _conflict(f"{bo.name} already has {', '.join(clash)}")
    used = list(
        db.execute(
            select(Workspace.name, CatalogComponent.name)
            .join(WorkspaceComponent, WorkspaceComponent.workspace_id == Workspace.id)
            .join(CatalogComponent, CatalogComponent.id == WorkspaceComponent.component_id)
            .where(WorkspaceComponent.component_id.in_([c.id for c in moving]))
            .order_by(Workspace.name)
            .distinct()
        )
    )
    if used:
        # Which component, not which move: the whole subtree travels, so the
        # one a workspace holds is often nested under the one being moved,
        # and naming the parent sent people looking at a component no
        # workspace had ever heard of.
        blocked = sorted({name for _, name in used})
        where = sorted({name for name, _ in used})
        raise _conflict(
            f"{', '.join(blocked)} is used by {plural(len(where), 'workspace')}: "
            f"{', '.join(where)}. Its staged rows came from the Customer Data workbook of the "
            "business object it is under, so it cannot move while they are there. Remove it from "
            "those workspaces first."
        )
    position = _next_position(
        db, CatalogComponent.position, CatalogComponent.business_object_id == bo.id
    )
    component.parent_id = None
    for offset, moved in enumerate(moving):
        moved.business_object_id = bo.id
        moved.position = position + offset


@router.patch("/components/{component_id}")
def update_component(
    component_id: int, body: ComponentPatch, db: Db, user: AdminUser, request: Request
) -> list[ModuleOut]:
    component = _get(db, CatalogComponent, component_id, "Component")
    before = {
        "businessObject": component.business_object.name,
        "name": component.name,
        "mandatory": component.mandatory,
        "parentId": component.parent_id,
    }
    home = component.business_object
    target = body.business_object_id
    moving = (
        _get(db, CatalogBusinessObject, target, "Business object")
        if target is not None and target != home.id
        else None
    )
    if moving is not None:
        _rehome(db, component, moving)
        home = moving
    if body.name is not None:
        if any(c.name == body.name and c.id != component.id for c in home.components):
            raise _conflict(f"{home.name} already has {body.name}")
        component.name = body.name
    if body.mandatory is not None:
        component.mandatory = body.mandatory
    # A move un-nests, so a parent sent along with one is the old business
    # object's and means nothing here.
    if "parent_id" in body.model_fields_set and moving is None:
        _check_parent(db, component.business_object_id, body.parent_id, component.id)
        component.parent_id = body.parent_id
    audit.record(
        db,
        user,
        "update",
        "catalog_component",
        component.id,
        before=before,
        after={
            "businessObject": home.name,
            "name": component.name,
            "mandatory": component.mandatory,
            "parentId": component.parent_id,
        },
        request=request,
    )
    db.flush()
    db.expire_all()
    return catalog_tree(db)


@router.delete("/components/{component_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_component(component_id: int, db: Db, user: AdminUser, request: Request) -> None:
    component = _get(db, CatalogComponent, component_id, "Component")
    workspaces = list(
        db.scalars(
            select(Workspace.name)
            .join(WorkspaceComponent)
            .where(WorkspaceComponent.component_id == component.id)
            .order_by(Workspace.name)
        )
    )
    rules = list(db.scalars(select(Rule.name).where(Rule.component_id == component.id)))
    children = list(
        db.scalars(select(CatalogComponent.name).where(CatalogComponent.parent_id == component.id))
    )
    if workspaces or rules or children:
        parts = []
        if workspaces:
            parts.append(f"{plural(len(workspaces), 'workspace')}: {', '.join(workspaces)}")
        if rules:
            parts.append(f"{plural(len(rules), 'rule')}: {', '.join(rules)}")
        if children:
            parts.append(f"{plural(len(children), 'sub-component')}: {', '.join(children)}")
        raise _conflict(f"{component.name} is still used by {' and '.join(parts)}.")
    audit.record(
        db,
        user,
        "delete",
        "catalog_component",
        component.id,
        before={"name": component.name},
        request=request,
    )
    db.delete(component)


@router.put("/business-objects/{bo_id}/components/order")
def reorder_components(bo_id: int, body: ReorderIn, db: Db, user: AdminUser) -> list[ModuleOut]:
    bo = _get(db, CatalogBusinessObject, bo_id, "Business object")
    _reorder(db, list(bo.components), body.ids)
    return catalog_tree(db)


def _reorder(db: Db, siblings: list[Any], ids: list[int]) -> None:
    """Apply a new order. The ids must be exactly the siblings, once each."""
    by_id = {s.id: s for s in siblings}
    if sorted(ids) != sorted(by_id):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "The new order must list every sibling exactly once"
        )
    for position, entity_id in enumerate(ids):
        by_id[entity_id].position = position
    db.flush()
    for sibling in siblings:
        db.expire(sibling)
