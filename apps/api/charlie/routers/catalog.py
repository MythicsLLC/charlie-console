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
    Rule,
    Workspace,
    WorkspaceComponent,
)
from charlie.schemas.core import (
    BusinessObjectOut,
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
def rename_business_object(
    bo_id: int, body: CatalogNameIn, db: Db, user: AdminUser, request: Request
) -> list[ModuleOut]:
    bo = _get(db, CatalogBusinessObject, bo_id, "Business object")
    if any(o.name == body.name and o.id != bo.id for o in bo.module.business_objects):
        raise _conflict(f"{bo.module.name} already has {body.name}")
    before = bo.name
    bo.name = body.name
    audit.record(
        db,
        user,
        "rename",
        "catalog_business_object",
        bo.id,
        before={"name": before},
        after={"name": body.name},
        request=request,
    )
    db.flush()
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


@router.patch("/components/{component_id}")
def update_component(
    component_id: int, body: ComponentPatch, db: Db, user: AdminUser, request: Request
) -> list[ModuleOut]:
    component = _get(db, CatalogComponent, component_id, "Component")
    before = {"name": component.name, "mandatory": component.mandatory}
    if body.name is not None:
        siblings = component.business_object.components
        if any(c.name == body.name and c.id != component.id for c in siblings):
            raise _conflict(f"{component.business_object.name} already has {body.name}")
        component.name = body.name
    if body.mandatory is not None:
        component.mandatory = body.mandatory
    if "parent_id" in body.model_fields_set:
        _check_parent(db, component.business_object_id, body.parent_id, component.id)
        component.parent_id = body.parent_id
    audit.record(
        db,
        user,
        "update",
        "catalog_component",
        component.id,
        before=before,
        after={"name": component.name, "mandatory": component.mandatory},
        request=request,
    )
    db.flush()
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
