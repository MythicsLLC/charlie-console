"""Data collection templates: one workbook per business object.

An implementation starts before there is any data. The consultant sends the
customer a workbook to collect each business object in - one for Worker, one
for Department - and gets it back filled in, which is what later becomes the
Customer Data upload inside a workspace. Those workbooks were passed around
in email, so the newest one was whoever's inbox you asked.

They live here instead, against the catalog they are about. The page is the
HDL Library's tree as far as the business object and no further: a collection
template is one workbook for the whole object, because that is how it is sent
and how it comes back, and the components under it are the sheets in it
rather than files of their own.

Everyone on staff may download one - that is the point of keeping it, and a
consultant who cannot reach the template is back to asking in email. Only an
administrator adds, replaces or deletes, as in every other library.

The file is never parsed. Whatever makes a collection template good is how it
reads to the person filling it in, which is not something this console can
check, so it is stored as uploaded and handed back byte for byte, under the
name it arrived with. Nothing here says what is in it.
"""

from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, File, HTTPException, Request, Response, UploadFile, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, StaffUser
from charlie.models import (
    BusinessObjectTemplate,
    CatalogBusinessObject,
    CatalogComponent,
    CatalogModule,
)
from charlie.models.base import utcnow
from charlie.schemas.core import CollectionModuleOut, CollectionObjectOut, CollectionTemplateOut
from charlie.services import audit, files
from charlie.services.queries import count_by

router = APIRouter(prefix="/api/collection-templates", tags=["collection templates"])

# A collection workbook is a workbook: a few sheets of headers and notes,
# sometimes with example rows. The Customer Data upload it later becomes
# takes 25 MB, and a template bigger than the data it collects would be a
# mistake worth refusing.
MAX_COLLECTION_TEMPLATE_BYTES = 25 * 1024 * 1024


def _business_object(db: Session, business_object_id: int) -> CatalogBusinessObject:
    bo = db.get(CatalogBusinessObject, business_object_id)
    if bo is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Business object not found")
    return bo


def _template_out(template: BusinessObjectTemplate | None) -> CollectionTemplateOut | None:
    if template is None:
        return None
    return CollectionTemplateOut(
        file_name=template.file_name,
        size=template.size,
        uploaded_by=template.uploaded_by,
        uploaded_at=template.uploaded_at,
    )


def _object_out(
    bo: CatalogBusinessObject, components: int, template: BusinessObjectTemplate | None
) -> CollectionObjectOut:
    return CollectionObjectOut(
        id=bo.id,
        name=bo.name,
        component_count=components,
        template=_template_out(template),
    )


def _one(db: Session, bo: CatalogBusinessObject) -> CollectionObjectOut:
    """One object as the page holds it, read back after a change to it."""
    db.flush()
    components = db.scalar(
        select(func.count())
        .select_from(CatalogComponent)
        .where(CatalogComponent.business_object_id == bo.id)
    )
    return _object_out(bo, components or 0, db.get(BusinessObjectTemplate, bo.id))


@router.get("")
def collection_templates(db: Db, user: StaffUser) -> list[CollectionModuleOut]:
    """The catalog's modules and business objects, each with its template.

    The same tree the HDL Library draws, stopping at the business object. It
    is read from the catalog rather than kept again here, so an object added
    to the catalog is an object waiting for a template without anybody
    copying it across.
    """
    db.flush()
    db.expire_all()
    components = count_by(
        db,
        select(CatalogComponent.business_object_id, func.count()).group_by(
            CatalogComponent.business_object_id
        ),
    )
    templates = {t.business_object_id: t for t in db.scalars(select(BusinessObjectTemplate))}
    modules = db.scalars(select(CatalogModule).order_by(CatalogModule.position, CatalogModule.id))
    return [
        CollectionModuleOut(
            id=m.id,
            name=m.name,
            business_objects=[
                _object_out(bo, components.get(bo.id, 0), templates.get(bo.id))
                for bo in m.business_objects
            ],
        )
        for m in modules
    ]


@router.put("/{business_object_id}")
def upload_collection_template(
    business_object_id: int,
    db: Db,
    admin: AdminUser,
    request: Request,
    file: Annotated[UploadFile, File()],
) -> CollectionObjectOut:
    """Put a workbook against this business object, replacing any it has.

    Any file type: nothing reads its contents, and a team that collects an
    object in a .csv or a Word form is not wrong about their own template.
    The previous file's bytes go when it is replaced - it is one template per
    object, and keeping the old one would leave two files and no way to say
    which is current.
    """
    bo = _business_object(db, business_object_id)
    name = files.safe_name(file.filename, f"{bo.name}.xlsx")
    data = files.read_upload(file, MAX_COLLECTION_TEMPLATE_BYTES)
    suffix = "." + name.rsplit(".", 1)[1][:10] if "." in name else ""
    stored = files.save_bytes(data, f"collection-templates/{bo.id}", suffix)
    current = db.get(BusinessObjectTemplate, bo.id)
    replaced = current.file_name if current is not None else ""
    if current is not None:
        files.delete(current.file_key)
    else:
        current = BusinessObjectTemplate(business_object_id=bo.id)
        db.add(current)
    current.file_name, current.file_key, current.size = name, stored.key, stored.size
    current.uploaded_by, current.uploaded_at = admin.username, utcnow()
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
    return _one(db, bo)


@router.get("/{business_object_id}/file")
def download_collection_template(business_object_id: int, db: Db, user: StaffUser) -> Response:
    """The workbook itself, as it was uploaded.

    `octet-stream` whatever it is: the browser is being asked to save a file,
    not to open one, and guessing a type is how a workbook ends up rendered
    as text in a tab.
    """
    bo = _business_object(db, business_object_id)
    current = db.get(BusinessObjectTemplate, bo.id)
    if current is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, f"{bo.name} has no data collection template yet"
        )
    return Response(
        content=files.path_of(current.file_key).read_bytes(),
        media_type="application/octet-stream",
        headers={"Content-Disposition": f"attachment; filename*=UTF-8''{quote(current.file_name)}"},
    )


@router.delete("/{business_object_id}")
def remove_collection_template(
    business_object_id: int, db: Db, admin: AdminUser, request: Request
) -> CollectionObjectOut:
    """Take the template off the object, and its bytes out of the store.

    The object itself stays, waiting for another: deleting a template is
    saying this is not the workbook, not that the object is not collected.
    """
    bo = _business_object(db, business_object_id)
    current = db.get(BusinessObjectTemplate, bo.id)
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
        "catalog_business_object",
        bo.id,
        before={"file": current.file_name},
        request=request,
    )
    return _one(db, bo)
