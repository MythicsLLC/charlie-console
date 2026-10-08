"""The journey (server PostgreSQL): component attributes and golden templates,
per-workspace attribute overrides, Customer Data workbooks, and each
component's progress through its steps. Replaces the mockup's browser-only
hdl.js, so progress survives reloads and is shared by everyone in a workspace.
"""

from datetime import datetime
from typing import Any

from sqlalchemy import (
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import Mapped, mapped_column

from charlie.models.base import AppBase, Timestamped, utcnow
from charlie.models.core import Json


class ComponentAttribute(AppBase):
    """One attribute of a component in the catalog: its default load shape."""

    __tablename__ = "component_attributes"
    __table_args__ = (UniqueConstraint("component_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    component_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_components.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120))
    position: Mapped[int] = mapped_column(Integer, default=0)
    data_type: Mapped[str] = mapped_column(String(20), default="VARCHAR")  # VARCHAR|DATE|NUMBER
    required: Mapped[bool] = mapped_column(Boolean, default=False)
    key: Mapped[bool] = mapped_column(Boolean, default=False)
    included: Mapped[bool] = mapped_column(Boolean, default=True)
    lookup: Mapped[str] = mapped_column(String(120), default="")
    transformation: Mapped[str] = mapped_column(String(200), default="")
    # The bank slot in customer_data_rows this attribute occupies:
    # "attribute7", "attribute_date2". Assigned once when the attribute is
    # created and never reused, so rows written by an earlier build still read
    # correctly. "" for attributes created before a0017.
    column_name: Mapped[str] = mapped_column(String(30), default="")


class ComponentTemplate(AppBase):
    """The golden template a component's attributes came from (a .dat file)."""

    __tablename__ = "component_templates"

    component_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_components.id", ondelete="CASCADE"), primary_key=True
    )
    file_name: Mapped[str] = mapped_column(String(255))
    file_key: Mapped[str] = mapped_column(String(255))
    attribute_count: Mapped[int] = mapped_column(Integer, default=0)
    record_count: Mapped[int] = mapped_column(Integer, default=0)
    uploaded_by: Mapped[str] = mapped_column(String(120), default="")
    uploaded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class AttributeOverride(AppBase):
    """A workspace's own load decision for one attribute (None = catalog default)."""

    __tablename__ = "attribute_overrides"

    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True
    )
    attribute_id: Mapped[int] = mapped_column(
        ForeignKey("component_attributes.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    required: Mapped[bool | None] = mapped_column(Boolean)
    key: Mapped[bool | None] = mapped_column(Boolean)
    included: Mapped[bool | None] = mapped_column(Boolean)


class CustomerWorkbook(Timestamped, AppBase):
    """A Customer Data workbook: one per business object per workspace, with a
    sheet per component. Uploading again replaces it (older rows are kept for
    the audit trail, the newest is current)."""

    __tablename__ = "customer_workbooks"

    id: Mapped[int] = mapped_column(primary_key=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), index=True
    )
    business_object_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_business_objects.id", ondelete="CASCADE"), index=True
    )
    file_name: Mapped[str] = mapped_column(String(255))
    file_key: Mapped[str] = mapped_column(String(255))
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    # [{"name", "rows", "columns": [...]}] — shapes only, never cell values.
    sheets: Mapped[list[Any]] = mapped_column(Json, default=list)
    uploaded_by: Mapped[str] = mapped_column(String(120), default="")
    current: Mapped[bool] = mapped_column(Boolean, default=True)
    # The landing queue (ADR 0008). "" for workbooks uploaded before a0017,
    # whose rows were never in the database; re-uploading lands them.
    status: Mapped[str] = mapped_column(String(20), default="")
    next_poll_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    error: Mapped[str] = mapped_column(Text, default="")


class ComponentProgress(AppBase):
    """Where one component stands in one workspace's journey."""

    __tablename__ = "component_progress"

    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True
    )
    component_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_components.id", ondelete="CASCADE"), primary_key=True
    )
    attributes_reviewed_by: Mapped[str] = mapped_column(String(120), default="")
    attributes_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # [{"key": attribute or "METADATA", "value": template with {tokens}}]
    source_keys: Mapped[list[Any]] = mapped_column(Json, default=list)
    transformed_key: Mapped[str] = mapped_column(String(255), default="")
    transformed_rows: Mapped[int] = mapped_column(Integer, default=0)
    transformed_by: Mapped[str] = mapped_column(String(120), default="")
    transformed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Warnings from the last transform, e.g. required columns not found.
    transform_notes: Mapped[list[Any]] = mapped_column(Json, default=list)
    # What landed for this component, and from which workbook: a tab that
    # matched no sheet lands 0 rows, so the workbook id is what tells the
    # worker this tab is done rather than never claimed.
    landed_workbook_id: Mapped[int | None] = mapped_column(
        ForeignKey("customer_workbooks.id", ondelete="SET NULL")
    )
    landed_rows: Mapped[int] = mapped_column(Integer, default=0)
    landed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Warnings from the last landing, e.g. a tab with no matching sheet.
    land_notes: Mapped[list[Any]] = mapped_column(Json, default=list)
    oracle_fetched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    validated_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    dat_reviewed_by: Mapped[str] = mapped_column(String(120), default="")
    dat_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class PodTransformationFile(AppBase):
    """The mapping file a pod loads transformations from (stored as uploaded)."""

    __tablename__ = "pod_transformation_files"

    pod_id: Mapped[int] = mapped_column(ForeignKey("pods.id", ondelete="CASCADE"), primary_key=True)
    file_name: Mapped[str] = mapped_column(String(255))
    file_key: Mapped[str] = mapped_column(String(255))
    size: Mapped[int] = mapped_column(Integer)
    uploaded_by: Mapped[str] = mapped_column(String(120), default="")
    uploaded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    note: Mapped[str] = mapped_column(Text, default="")


class DatFile(AppBase):
    """A business object's .dat as built from its validated components (Phase
    4.2). Every Generate keeps a new one; the newest is the one shown, and a
    push (4.3) names the exact file it sent. The bytes live in the file store."""

    __tablename__ = "dat_files"

    id: Mapped[int] = mapped_column(primary_key=True)
    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), index=True
    )
    business_object_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_business_objects.id", ondelete="CASCADE"), index=True
    )
    file_name: Mapped[str] = mapped_column(String(255))
    file_key: Mapped[str] = mapped_column(String(255))
    size: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(String(64))
    records: Mapped[int] = mapped_column(Integer)
    # [{"id", "name", "rows"}] in file order; [{"id", "name", "reason"}] left out.
    components: Mapped[list[Any]] = mapped_column(Json, default=list)
    skipped: Mapped[list[Any]] = mapped_column(Json, default=list)
    created_by: Mapped[str] = mapped_column(String(120))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class PodTransformation(AppBase):
    """What one legacy value becomes, as the pod's transformation file says.

    The parsed form of `PodTransformationFile`, which has described this since
    it shipped and which nothing ever opened. Kept on the pod, so one sheet
    serves every workspace on it, and carrying its business object, component
    and attribute so an upload replaces the components it names and leaves the
    rest standing.

    `transformed_value` is never blank. A template row left unfilled says
    nothing about that value, so it is skipped on upload rather than stored:
    an unmapped value loads unchanged instead of being blanked.
    """

    __tablename__ = "pod_transformations"
    __table_args__ = (
        # How a transform reads them, and how an upload replaces them.
        Index(
            "ix_pod_transformations_pod_id_component_name_attribute_name",
            "pod_id",
            "component_name",
            "attribute_name",
        ),
        Index(
            "ix_pod_transformations_pod_id_bo_name_component_name",
            "pod_id",
            "bo_name",
            "component_name",
        ),
    )

    pod_id: Mapped[int] = mapped_column(ForeignKey("pods.id", ondelete="CASCADE"), primary_key=True)
    bo_name: Mapped[str] = mapped_column(String(120), primary_key=True)
    component_name: Mapped[str] = mapped_column(String(120), primary_key=True)
    attribute_name: Mapped[str] = mapped_column(String(120), primary_key=True)
    # The customer's own text, trimmed: what a value is matched by.
    legacy_value: Mapped[str] = mapped_column(String(240), primary_key=True)
    transformed_value: Mapped[str] = mapped_column(String(240), default="")
    uploaded_by: Mapped[str] = mapped_column(String(120), default="")
    uploaded_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
