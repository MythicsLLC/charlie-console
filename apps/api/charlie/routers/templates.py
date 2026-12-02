"""Golden templates and component attributes in the HDL Library (admin).

Uploading a component's .dat template makes its METADATA attribute list the
component's attributes: attributes it already had keep their settings, new
ones are added with defaults, and ones the template no longer lists are
removed (with any workspace overrides on them).
"""

from typing import Annotated

from fastapi import APIRouter, File, HTTPException, Request, UploadFile, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.models import CatalogComponent, ComponentAttribute, ComponentTemplate
from charlie.models.base import utcnow
from charlie.schemas.journey import AttributeOut, TemplateOut
from charlie.services import audit, files, registry
from charlie.services import templates as tpl

router = APIRouter(prefix="/api/catalog/components/{component_id}", tags=["templates"])

KEY_NAMES = {"SourceSystemOwner", "SourceSystemId"}


def _component(db: Session, component_id: int) -> CatalogComponent:
    component = db.get(CatalogComponent, component_id)
    if component is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Component not found")
    return component


def _attributes(db: Session, component_id: int) -> list[ComponentAttribute]:
    return list(
        db.scalars(
            select(ComponentAttribute)
            .where(ComponentAttribute.component_id == component_id)
            .order_by(ComponentAttribute.position, ComponentAttribute.id)
        )
    )


def _template_out(t: ComponentTemplate, added: list[str], removed: list[str]) -> TemplateOut:
    return TemplateOut(
        component_id=t.component_id,
        file_name=t.file_name,
        attribute_count=t.attribute_count,
        record_count=t.record_count,
        uploaded_by=t.uploaded_by,
        uploaded_at=t.uploaded_at,
        added=added,
        removed=removed,
    )


@router.get("/attributes")
def catalog_attributes(component_id: int, db: Db, user: StaffUser) -> list[AttributeOut]:
    _component(db, component_id)
    return [
        AttributeOut(
            id=a.id,
            name=a.name,
            data_type=a.data_type,
            required=a.required,
            key=a.key,
            included=a.included,
            lookup=a.lookup,
            transformation=a.transformation,
        )
        for a in _attributes(db, component_id)
    ]


@router.put("/template")
def upload_template(
    component_id: int,
    db: Db,
    admin: AdminUser,
    request: Request,
    file: Annotated[UploadFile, File()],
) -> TemplateOut:
    component = _component(db, component_id)
    name = files.safe_name(file.filename, f"{component.name}.dat")
    data = files.read_upload(file, tpl.MAX_TEMPLATE_BYTES)
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError as err:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "The .dat file must be UTF-8 text"
        ) from err
    block = tpl.block_for(component.name, tpl.parse_dat(text))

    existing = {a.name: a for a in _attributes(db, component.id)}
    added = [n for n in block.attributes if n not in existing]
    removed = [n for n in existing if n not in block.attributes]
    # The workspaces loading this component keep their own copy of it
    # (a0034), so what goes here is the library's row and not theirs: each of
    # them still has a column holding whatever was staged in it, and learns
    # the attribute has gone when somebody syncs it.
    registry.unlink(db, [existing[n].id for n in removed])
    for n in removed:
        db.delete(existing[n])
    for position, attr_name in enumerate(block.attributes):
        attr = existing.get(attr_name)
        if attr is None:
            attr = ComponentAttribute(
                component_id=component.id,
                name=attr_name,
                data_type=tpl.guess_type(attr_name),
                required=attr_name in KEY_NAMES,
                # `key` is left at its default. An upload does not guess which
                # attributes are user keys: that is the workspace's own answer,
                # held on its copy of the row and set by the switch in the
                # Attributes grid (`routers/journey.set_attribute`). Ticking
                # SourceSystemOwner and SourceSystemId here made the guess once,
                # in the library, for every workspace that would ever adopt the
                # component.
                included=True,
            )
            db.add(attr)
        attr.position = position

    stored = files.save_bytes(data, f"templates/{component.id}", ".dat")
    template = db.get(ComponentTemplate, component.id)
    if template is not None:
        files.delete(template.file_key)
    else:
        template = ComponentTemplate(component_id=component.id)
        db.add(template)
    template.file_name, template.file_key = name, stored.key
    template.attribute_count, template.record_count = len(block.attributes), block.records
    template.uploaded_by, template.uploaded_at = admin.username, utcnow()
    audit.record(
        db,
        admin,
        "upload template",
        "catalog_component",
        component.id,
        after={
            "file": name,
            "attributes": len(block.attributes),
            "added": added,
            "removed": removed,
        },
        request=request,
    )
    db.flush()
    return _template_out(template, added, removed)


@router.delete("/template", status_code=status.HTTP_204_NO_CONTENT)
def remove_template(component_id: int, db: Db, admin: AdminUser, request: Request) -> None:
    """Forget the template file; the attributes it set stay as they are."""
    template = db.get(ComponentTemplate, _component(db, component_id).id)
    if template is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "No template to remove")
    files.delete(template.file_key)
    db.delete(template)
    audit.record(db, admin, "remove template", "catalog_component", component_id, request=request)
