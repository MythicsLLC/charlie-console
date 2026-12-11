"""Data collection templates: the tree the customer is asked to fill in, and
one workbook per business object on it.

An implementation starts before there is any data. The consultant sends the
customer a workbook to collect each business object in - one for Worker, one
for Department - and gets it back filled in, which is what later becomes the
Customer Data upload inside a workspace. Those workbooks were passed around
in email, so the newest one was whoever's inbox you asked.

They live here instead, on the catalog's own business objects: there is one
list of them for the whole console, and the workbook is a column on it
(a0050). a0048 had it this way, a0049 split the page off onto a tree of its
own, and this is the move back - one business object, one row, whichever
page you are looking at it from.

The two pages stay standalone. The HDL Library draws modules, business
objects, the components under them and their golden templates; this page
draws modules, business objects and the workbook each is collected in.
Neither shows the other's side of the row, and nothing here reads or writes
a component. What is shared is the row, not the page.

Which has one consequence worth saying out loud, because it is the reason
a0049 existed: a business object renamed here is renamed for HDL too, and
one deleted here would take its components with it. So this page will not
delete an object the HDL Library holds components for - that delete belongs
to the Library, where what goes with it can be seen. Deleting the workbook
is always offered: that is this page's own.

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
from charlie.models import CatalogBusinessObject, CatalogComponent, CatalogModule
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


def _module(db: Session, module_id: int) -> CatalogModule:
    module = db.get(CatalogModule, module_id)
    if module is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Module not found")
    return module


def _object(db: Session, bo_id: int) -> CatalogBusinessObject:
    bo = db.get(CatalogBusinessObject, bo_id)
    if bo is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Business object not found")
    return bo


def _next_position(db: Session, column: Any, *where: Any) -> int:
    return int(db.scalar(select(func.coalesce(func.max(column), -1)).where(*where)) or 0) + 1


def _template_out(bo: CatalogBusinessObject) -> CollectionTemplateOut | None:
    """The workbook on this object, read off its own columns."""
    if not bo.has_collection_template:
        return None
    return CollectionTemplateOut(
        file_name=bo.collection_file_name or "",
        size=bo.collection_size or 0,
        uploaded_by=bo.collection_uploaded_by or "",
        # Held together with the key by the upload, so this is never None
        # while there is a template; `utcnow` is the honest fallback for a
        # row an older migration left half-filled.
        uploaded_at=bo.collection_uploaded_at or utcnow(),
    )


def collection_tree(db: Session) -> list[CollectionModuleOut]:
    """The whole tree, which is what every change to it returns.

    One answer for the page to hold rather than a patch for it to apply: the
    tree is short - modules and objects, nothing under them - and a rename
    that moves an object between modules changes two places at once.

    Components are counted, never listed. The count is not drawn: it is what
    tells the page which objects it may offer to delete, and asking the
    server one question beforehand beats offering a button that is refused.
    """
    db.flush()
    db.expire_all()
    counts = dict(
        db.execute(
            select(CatalogBusinessObject.id, func.count(CatalogComponent.id))
            .outerjoin(
                CatalogComponent,
                CatalogComponent.business_object_id == CatalogBusinessObject.id,
            )
            .group_by(CatalogBusinessObject.id)
        ).all()
    )
    modules = db.scalars(select(CatalogModule).order_by(CatalogModule.position, CatalogModule.id))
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
                    template=_template_out(bo),
                    component_count=int(counts.get(bo.id, 0)),
                )
                for bo in m.business_objects
            ],
        )
        for m in modules
    ]


@router.get("")
def get_collection_tree(db: Db, user: StaffUser) -> list[CollectionModuleOut]:
    """The business objects, each with the workbook it is collected in."""
    return collection_tree(db)


# ------------------------------------------------------------------ modules
@router.post("/modules", status_code=status.HTTP_201_CREATED)
def create_module(
    body: CollectionNameIn, db: Db, user: AdminUser, request: Request
) -> list[CollectionModuleOut]:
    if db.scalar(select(CatalogModule).where(CatalogModule.name == body.name)):
        raise _conflict(f"{body.name} is already a module")
    module = CatalogModule(name=body.name, position=_next_position(db, CatalogModule.position))
    db.add(module)
    db.flush()
    audit.record(
        db,
        user,
        "create",
        "catalog_module",
        module.id,
        after={"name": module.name, "from": "data collection templates"},
        request=request,
    )
    return collection_tree(db)


@router.patch("/modules/{module_id}")
def rename_module(
    module_id: int, body: CollectionNameIn, db: Db, user: AdminUser, request: Request
) -> list[CollectionModuleOut]:
    module = _module(db, module_id)
    clash = db.scalar(select(CatalogModule).where(CatalogModule.name == body.name))
    if clash and clash.id != module.id:
        raise _conflict(f"{body.name} is already a module")
    before, module.name = module.name, body.name
    audit.record(
        db,
        user,
        "rename",
        "catalog_module",
        module.id,
        before={"name": before},
        after={"name": body.name, "from": "data collection templates"},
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
        "catalog_module",
        module.id,
        before={"name": module.name},
        after={"from": "data collection templates"},
        request=request,
    )
    db.delete(module)


# --------------------------------------------------------- business objects
@router.post("/modules/{module_id}/business-objects", status_code=status.HTTP_201_CREATED)
def create_business_object(
    module_id: int, body: CollectionNameIn, db: Db, user: AdminUser, request: Request
) -> list[CollectionModuleOut]:
    """Add a business object to collect.

    It is the console's one list of business objects, so it is the HDL
    Library's object too - with no components, which is the Library's to
    add if anybody ever loads it.
    """
    module = _module(db, module_id)
    if any(bo.name == body.name for bo in module.business_objects):
        raise _conflict(f"{module.name} already has {body.name}")
    bo = CatalogBusinessObject(
        module_id=module.id,
        name=body.name,
        position=_next_position(
            db, CatalogBusinessObject.position, CatalogBusinessObject.module_id == module.id
        ),
    )
    db.add(bo)
    db.flush()
    audit.record(
        db,
        user,
        "create",
        "catalog_business_object",
        bo.id,
        after={"module": module.name, "name": bo.name, "from": "data collection templates"},
        request=request,
    )
    return collection_tree(db)


@router.patch("/business-objects/{bo_id}")
def update_business_object(
    bo_id: int, body: CollectionObjectIn, db: Db, user: AdminUser, request: Request
) -> list[CollectionModuleOut]:
    """Rename a business object, or move it to another module.

    The workbook goes with it either way: it is a column on the object, and
    renaming the object is not a reason to stop sending it. The components
    under it go with it too, because this is that object - the rename shows
    up in the HDL Library.
    """
    bo = _object(db, bo_id)
    module = _module(db, body.module_id) if body.module_id is not None else bo.module
    clash = db.scalar(
        select(CatalogBusinessObject).where(
            CatalogBusinessObject.module_id == module.id,
            CatalogBusinessObject.name == body.name,
        )
    )
    if clash and clash.id != bo.id:
        raise _conflict(f"{module.name} already has {body.name}")
    before = {"module": bo.module.name, "name": bo.name}
    if module.id != bo.module_id:
        bo.module_id = module.id
        bo.position = _next_position(
            db, CatalogBusinessObject.position, CatalogBusinessObject.module_id == module.id
        )
    bo.name = body.name
    audit.record(
        db,
        user,
        "move" if before["module"] != module.name else "rename",
        "catalog_business_object",
        bo.id,
        before=before,
        after={"module": module.name, "name": bo.name, "from": "data collection templates"},
        request=request,
    )
    return collection_tree(db)


@router.delete("/business-objects/{bo_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_business_object(bo_id: int, db: Db, user: AdminUser, request: Request) -> None:
    """Stop collecting a business object, workbook and all.

    The one place a workbook goes without anybody saying "delete template":
    the object is not being collected any more, so neither is its workbook.
    The bytes go with it rather than being left in the store unreachable.

    Refused while the HDL Library holds components for it. It is one row
    now, so this would be the Library's object going too, and the components,
    workspace links and rules hanging off it are not something this page can
    show you before you agree to it. The Library deletes it, where they can
    be seen - or delete the workbook here and leave the object standing.
    """
    bo = _object(db, bo_id)
    if bo.components:
        count = plural(len(bo.components), "HDL component")
        raise _conflict(
            f"{bo.name} has {count} in the HDL Library. Delete it there, or delete"
            " its data collection template here and leave the business object."
        )
    if bo.has_collection_template and bo.collection_file_key:
        files.delete(bo.collection_file_key)
    audit.record(
        db,
        user,
        "delete",
        "catalog_business_object",
        bo.id,
        before={
            "module": bo.module.name,
            "name": bo.name,
            "file": bo.collection_file_name or "",
        },
        after={"from": "data collection templates"},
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
    replaced = bo.collection_file_name or ""
    if bo.collection_file_key:
        files.delete(bo.collection_file_key)
    bo.collection_file_name, bo.collection_file_key = name, stored.key
    bo.collection_size = stored.size
    bo.collection_uploaded_by, bo.collection_uploaded_at = admin.username, utcnow()
    audit.record(
        db,
        admin,
        "replace collection template" if replaced else "upload collection template",
        "catalog_business_object",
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
    if not bo.has_collection_template or not bo.collection_file_key:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"{bo.name} has no data collection template yet"
        )
    name = bo.collection_file_name or f"{bo.name}.xlsx"
    return Response(
        content=files.path_of(bo.collection_file_key).read_bytes(),
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(name)}"},
    )


@router.delete("/business-objects/{bo_id}/template", status_code=status.HTTP_204_NO_CONTENT)
def remove_collection_template(bo_id: int, db: Db, admin: AdminUser, request: Request) -> None:
    """Take the workbook off the object, and its bytes out of the store.

    The object itself stays, waiting for another: deleting a template is
    saying this is not the workbook, not that the object is not collected.
    """
    bo = _object(db, bo_id)
    if not bo.has_collection_template or not bo.collection_file_key:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"{bo.name} has no data collection template to delete"
        )
    gone = bo.collection_file_name or ""
    files.delete(bo.collection_file_key)
    bo.clear_collection_template()
    audit.record(
        db,
        admin,
        "delete collection template",
        "catalog_business_object",
        bo.id,
        before={"file": gone},
        request=request,
    )
