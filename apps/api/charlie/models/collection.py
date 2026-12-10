"""The data collection tree (server PostgreSQL): the modules and business
objects the Data collection templates page keeps, and the workbook each
object is collected in.

A clone of the HDL catalog's shape as far as the business object, and its own
thing from there on. It starts as a copy of the catalog (a0049, and the seed
for a database built from scratch) so that nobody retypes what is already
there, and it is maintained separately afterwards: an object added here is
not an HDL component anybody loads, and an object renamed in the HDL Library
does not rename the workbook people are sending out.

Which is the point of the copy rather than a view. What the console loads and
what the customer is asked to fill in are different lists kept by different
people for different reasons: a team collects "Joiners and leavers" in one
workbook across two HDL objects, or collects something the catalog has no
component for at all. Reading the catalog would have made every such case a
reason not to use the page.
"""

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Integer, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column, relationship

from charlie.models.base import AppBase, Timestamped, utcnow


class CollectionModule(Timestamped, AppBase):
    """A module in the data collection tree: what the objects under it are
    grouped by, in the page's own order."""

    __tablename__ = "collection_modules"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    position: Mapped[int] = mapped_column(Integer, default=0)

    business_objects: Mapped[list["CollectionBusinessObject"]] = relationship(
        back_populates="module",
        cascade="all, delete-orphan",
        order_by="CollectionBusinessObject.position",
    )


class CollectionBusinessObject(Timestamped, AppBase):
    """A business object the customer is asked to fill a workbook in for."""

    __tablename__ = "collection_business_objects"
    __table_args__ = (UniqueConstraint("module_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    module_id: Mapped[int] = mapped_column(
        ForeignKey("collection_modules.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120))
    position: Mapped[int] = mapped_column(Integer, default=0)

    module: Mapped[CollectionModule] = relationship(back_populates="business_objects")
    # The one workbook, or none. Deleting the object takes it with it, which
    # is the only time a template goes without somebody saying so.
    template: Mapped["CollectionTemplate | None"] = relationship(
        back_populates="business_object", cascade="all, delete-orphan", uselist=False
    )


class CollectionTemplate(AppBase):
    """The workbook one business object is collected in.

    Never parsed: whatever makes a collection template good is how it reads
    to the person filling it in, which is not something this console can
    check. It is stored as uploaded and handed back byte for byte, so there
    is nothing here counting what is inside it - the size is all that can be
    said honestly.

    One per object, by primary key: an object is collected in one workbook,
    and a second file would leave whoever downloads it choosing. Replacing it
    is an upload over the top, which is why nothing here says which revision
    it is.
    """

    __tablename__ = "collection_templates"

    business_object_id: Mapped[int] = mapped_column(
        ForeignKey("collection_business_objects.id", ondelete="CASCADE"), primary_key=True
    )
    file_name: Mapped[str] = mapped_column(String(255))
    file_key: Mapped[str] = mapped_column(String(255))
    size: Mapped[int] = mapped_column(Integer, default=0)
    uploaded_by: Mapped[str] = mapped_column(String(120), default="")
    uploaded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    business_object: Mapped[CollectionBusinessObject] = relationship(back_populates="template")
