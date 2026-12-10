"""Data collection templates: the tree the customer is asked to fill in, and
one workbook per business object on it.

An implementation starts before there is any data. The consultant sends the
customer a workbook to collect each business object in - one for Worker, one
for Department - and gets it back filled in, which is what later becomes the
Customer Data upload inside a workspace. Those workbooks were passed around
in email, so the newest one was whoever's inbox you asked.

They live here instead, on a tree of this page's own: modules holding
business objects, the HDL Library's shape as far as the object and no
further, because a collection template is one workbook for the whole object
- that is how it is sent and how it comes back.

Its own tree rather than a reading of the catalog (a0049). What the console
loads and what the customer is asked to fill in are two lists, kept by
different people for different reasons: a team collects joiners and leavers
in one workbook across two HDL objects, or asks for something no HDL
component covers. It starts as a copy of the catalog so nobody retypes it,
and it is maintained here from then on.

Everyone on staff may download a template - that is the point of keeping it,
and a consultant who cannot reach one is back to asking in email. Only an
administrator shapes the tree or adds, replaces and deletes a file, as in
every other library.

The file is never parsed. Whatever makes a collection template good is how it
reads to the person filling it in, which is not something this console can
check, so it is stored as uploaded and handed back byte for byte, under the
name it arrived with. Nothing here says what is in it.
"""

from typing import Annotated, Any
from urllib.parse import quote

from fastapi import APIRouter, File, HTTPException, Request, Response, UploadFile, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.models import CollectionBusinessObject, CollectionModule, CollectionTemplate
from charlie.models.base import utcnow
from charlie.routers.catalog import plural
from charlie.schemas.core import (
    CollectionModuleOut,
    CollectionNameIn,
    CollectionObjectIn,
    CollectionObjectOut,
    CollectionTemplateOut,
)
from charlie.services import audit, files

router = APIRouter(prefix="/api/collection-templates", tags=["collection templates"])

# A collection workbook is a workbook: a few sheets of headers and notes,
# sometimes with example rows. The Customer Data upload it later becomes
# takes 25 MB, and a template bigger than the data it collects would be a
# mistake worth refusing.
MAX_COLLECTION_TEMPLATE_BYTES = 25 * 1024 * 1024


def _conflict(message: str) -> HTTPException:
    return HTTPException(status.HTTP_409_CONFLICT, message)


def _module(db: Session, module_id: int) -> CollectionModule:
    module = db.get(CollectionModule, module_id)
    if module is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Module not found")
    return module


def _object(db: Session, bo_id: int) -> CollectionBusinessObject:
    bo = db.get(CollectionBusinessObject, bo_id)
    if bo is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Business object not found")
    return bo


def _next_position(db: Session, column: Any, *where: Any) -> int:
    return int(db.scalar(select(func.coalesce(func.max(column), -1)).where(*where)) or 0) + 1


def _template_out(template: CollectionTemplate | None) -> CollectionTemplateOut | None:
    if template is None:
        return None
    return CollectionTemplateOut(
        file_name=template.file_name,
        size=template.size,
        uploaded_by=template.uploaded_by,
        uploaded_at=template.uploaded_at,
    )


def collection_tree(db: Session) -> list[CollectionModuleOut]:
    """The whole tree, which is what every change to it returns.

    One answer for the page to hold rather than a patch for it to apply: the
    tree is short - modules and objects, nothing under them - and a rename
    that moves an object between modules changes two places at once.
    """
    db.flush()
    db.expire_all()
    modules = db.scalars(
        select(CollectionModule).order_by(CollectionModule.position, CollectionModule.id)
    )
    return [
        CollectionModuleOut(
            id=m.id,
            name=m.name,
            position=m.position,
            business_objects=[
                CollectionObjectOut(
                    id=bo.id,
                    module_id=bo.module_id,
                    name=bo.name,
                    position=bo.position,
                    template=_template_out(bo.template),
                )
                for bo in m.business_objects
            ],
        )
        for m in modules
    ]


@router.get("")
def get_collection_tree(db: Db, user: StaffUser) -> list[CollectionModuleOut]:
    """The data collection tree, each object with the workbook it has."""
    return collection_tree(db)


# ------------------------------------------------------------------ modules
@router.post("/modules", status_code=status.HTTP_201_CREATED)
def create_module(
    body: CollectionNameIn, db: Db, user: AdminUser, request: Request
) -> list[CollectionModuleOut]:
    if db.scalar(select(CollectionModule).where(CollectionModule.name == body.name)):
        raise _conflict(f"{body.name} is already a module here")
    module = CollectionModule(
        name=body.name, position=_next_position(db, CollectionModule.position)
    )
    db.add(module)
    db.flush()
    audit.record(
        db,
        user,
        "create",
        "collection_module",
        module.id,
        after={"name": module.name},
        request=request,
    )
    return collection_tree(db)


@router.patch("/modules/{module_id}")
def rename_module(
    module_id: int, body: CollectionNameIn, db: Db, user: AdminUser, request: Request
) -> list[CollectionModuleOut]:
    module = _module(db, module_id)
    clash = db.scalar(select(CollectionModule).where(CollectionModule.name == body.name))
    if clash and clash.id != module.id:
        raise _conflict(f"{body.name} is already a module here")
    before, module.name = module.name, body.name
    audit.record(
        db,
        user,
        "rename",
        "collection_module",
        module.id,
        before={"name": before},
        after={"name": body.name},
        request=request,
    )
    return collection_tree(db)


@router.delete("/modules/{module_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_module(module_id: int, db: Db, user: AdminUser, request: Request) -> None:
    """Delete an empty module.

    Refused while it still holds objects, as in the HDL Library: the
    workbooks under it would go with it in one click, and a module is
    deleted because it was a mistake, not to clear out what is under it.
    """
    module = _module(db, module_id)
    if module.business_objects:
        names = ", ".join(bo.name for bo in module.business_objects)
        count = plural(len(module.business_objects), "business object")
        raise _conflict(f"{module.name} still has {count}: {names}. Delete them first.")
    audit.record(
        db,
        user,
        "delete",
        "collection_module",
        module.id,
        before={"name": module.name},
        request=request,
    )
    db.delete(module)


# --------------------------------------------------------- business objects
@router.post("/modules/{module_id}/business-objects", status_code=status.HTTP_201_CREATED)
def create_business_object(
    module_id: int, body: CollectionNameIn, db: Db, user: AdminUser, request: Request
) -> list[CollectionModuleOut]:
    module = _module(db, module_id)
    if any(bo.name == body.name for bo in module.business_objects):
        raise _conflict(f"{module.name} already has {body.name}")
    bo = CollectionBusinessObject(
        module_id=module.id,
        name=body.name,
        position=_next_position(
            db, CollectionBusinessObject.position, CollectionBusinessObject.module_id == module.id
        ),
    )
    db.add(bo)
    db.flush()
    audit.record(
        db,
        user,
        "create",
        "collection_business_object",
        bo.id,
        after={"module": module.name, "name": bo.name},
        request=request,
    )
    return collection_tree(db)


@router.patch("/business-objects/{bo_id}")
def update_business_object(
    bo_id: int, body: CollectionObjectIn, db: Db, user: AdminUser, request: Request
) -> list[CollectionModuleOut]:
    """Rename a business object, or move it to another module.

    The template goes with it either way: it is the object's workbook, and
    renaming the object is not a reason to stop sending it.
    """
    bo = _object(db, bo_id)
    module = _module(db, body.module_id) if body.module_id is not None else bo.module
    clash = db.scalar(
        select(CollectionBusinessObject).where(
            CollectionBusinessObject.module_id == module.id,
            CollectionBusinessObject.name == body.name,
        )
    )
    if clash and clash.id != bo.id:
        raise _conflict(f"{module.name} already has {body.name}")
    before = {"module": bo.module.name, "name": bo.name}
    if module.id != bo.module_id:
        bo.module_id = module.id
        bo.position = _next_position(
            db, CollectionBusinessObject.position, CollectionBusinessObject.module_id == module.id
        )
    bo.name = body.name
    audit.record(
        db,
        user,
        "move" if before["module"] != module.name else "rename",
        "collection_business_object",
        bo.id,
        before=before,
        after={"module": module.name, "name": bo.name},
        request=request,
    )
    return collection_tree(db)


@router.delete("/business-objects/{bo_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_business_object(bo_id: int, db: Db, user: AdminUser, request: Request) -> None:
    """Take a business object off the tree, template and all.

    The one place a template goes without anybody saying "delete template":
    the object is not being collected any more, so neither is its workbook.
    The bytes go with it rather than being left in the store unreachable.
    """
    bo = _object(db, bo_id)
    if bo.template is not None:
        files.delete(bo.template.file_key)
    audit.record(
        db,
        user,
        "delete",
        "collection_business_object",
        bo.id,
        before={
            "module": bo.module.name,
            "name": bo.name,
            "file": bo.template.file_name if bo.template else "",
        },
        request=request,
    )
    db.delete(bo)


# ---------------------------------------------------------------- the files
@router.put("/business-objects/{bo_id}/template")
def upload_collection_template(
    bo_id: int,
    db: Db,
    admin: AdminUser,
    request: Request,
    file: Annotated[UploadFile, File()],
) -> list[CollectionModuleOut]:
    """Put a workbook against this business object, replacing any it has.

    Any file type: nothing reads its contents, and a team that collects an
    object in a .csv or a Word form is not wrong about their own template.
    The previous file's bytes go when it is replaced - it is one template per
    object, and keeping the old one would leave two files and no way to say
    which is current.
    """
    bo = _object(db, bo_id)
    name = files.safe_name(file.filename, f"{bo.name}.xlsx")
    data = files.read_upload(file, MAX_COLLECTION_TEMPLATE_BYTES)
    suffix = "." + name.rsplit(".", 1)[1][:10] if "." in name else ""
    stored = files.save_bytes(data, f"collection-templates/{bo.id}", suffix)
    current = bo.template
    replaced = current.file_name if current is not None else ""
    if current is not None:
        files.delete(current.file_key)
    else:
        current = CollectionTemplate(business_object_id=bo.id)
        db.add(current)
    current.file_name, current.file_key, current.size = name, stored.key, stored.size
    current.uploaded_by, current.uploaded_at = admin.username, utcnow()
    audit.record(
        db,
        admin,
        "replace collection template" if replaced else "upload collection template",
        "collection_business_object",
        bo.id,
        before={"file": replaced} if replaced else None,
        after={"file": name, "size": stored.size},
        request=request,
    )
    return collection_tree(db)


@router.get("/business-objects/{bo_id}/template/file")
def download_collection_template(bo_id: int, db: Db, user: StaffUser) -> Response:
    """The workbook itself, as it was uploaded.

    `octet-stream` whatever it is: the browser is being asked to save a file,
    not to open one, and guessing a type is how a workbook ends up rendered
    as text in a tab.
    """
    bo = _object(db, bo_id)
    current = bo.template
    if current is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"{bo.name} has no data collection template yet"
        )
    return Response(
        content=files.path_of(current.file_key).read_bytes(),
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(current.file_name)}"},
    )


@router.delete("/business-objects/{bo_id}/template", status_code=status.HTTP_204_NO_CONTENT)
def remove_collection_template(bo_id: int, db: Db, admin: AdminUser, request: Request) -> None:
    """Take the template off the object, and its bytes out of the store.

    The object itself stays, waiting for another: deleting a template is
    saying this is not the workbook, not that the object is not collected.
    """
    bo = _object(db, bo_id)
    current = bo.template
    if current is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"{bo.name} has no data collection template to delete"
        )
    files.delete(current.file_key)
    db.delete(current)
    audit.record(
        db,
        admin,
        "delete collection template",
        "collection_business_object",
        bo.id,
        before={"file": current.file_name},
        request=request,
    )
