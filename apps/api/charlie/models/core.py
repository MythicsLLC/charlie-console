"""Core data (server PostgreSQL): pods, the HDL catalog, workspaces, access,
rules and the audit trail. User ids refer to the identity database by value
(ADR 0005): there is no foreign key across databases.
"""

import enum
from datetime import datetime
from typing import TYPE_CHECKING, Any

from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Enum,
    ForeignKey,
    Integer,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    true,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from charlie.models.base import AppBase, Timestamped, utcnow

if TYPE_CHECKING:
    from charlie.models.journey import PodTransformationFile

# JSONB on PostgreSQL, plain JSON elsewhere (SQLite in unit tests).
Json = JSON().with_variant(JSONB(), "postgresql")


class PodEnv(enum.StrEnum):
    production = "Production"
    uat = "UAT"
    test = "Test"
    development = "Development"


class PodStatus(enum.StrEnum):
    not_tested = "Not tested"
    connected = "Connected"
    unreachable = "Unreachable"
    # Answered, but refused the service account (401) or its role (403).
    rejected = "Rejected"


class Pod(Timestamped, AppBase):
    """A customer's Oracle HCM instance."""

    __tablename__ = "pods"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(40), unique=True)  # e.g. ACME-UAT
    customer: Mapped[str] = mapped_column(String(200))
    env: Mapped[PodEnv] = mapped_column(
        Enum(PodEnv, name="pod_env", values_callable=lambda e: [m.value for m in e])
    )
    base_url: Mapped[str] = mapped_column(String(500), default="")
    service_account: Mapped[str] = mapped_column(String(120), default="")
    status: Mapped[PodStatus] = mapped_column(
        Enum(PodStatus, name="pod_status", values_callable=lambda e: [m.value for m in e]),
        default=PodStatus.not_tested,
    )
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # What the last Test found, in a sentence, and who ran it.
    check_detail: Mapped[str] = mapped_column(Text, default="")
    checked_by: Mapped[str] = mapped_column(String(120), default="")
    created_by: Mapped[int | None] = mapped_column(Integer)

    workspaces: Mapped[list["Workspace"]] = relationship(back_populates="pod")
    transformation_file: Mapped["PodTransformationFile | None"] = relationship(
        cascade="all, delete-orphan", uselist=False
    )
    # Loaded only when asked for: nothing that lists or audits pods reads it.
    secret: Mapped["PodSecret | None"] = relationship(
        cascade="all, delete-orphan", uselist=False, lazy="select"
    )

    @property
    def secret_set(self) -> bool:
        return self.secret is not None


class PodSecret(AppBase):
    """The service account's password, sealed (charlie.services.secrets, ADR 0007).

    Its own table so that pod rows, API models and audit snapshots never carry it.
    """

    __tablename__ = "pod_secrets"

    pod_id: Mapped[int] = mapped_column(
        ForeignKey("pods.id", ondelete="CASCADE"), primary_key=True, autoincrement=False
    )
    key_version: Mapped[str] = mapped_column(String(20))
    nonce: Mapped[bytes] = mapped_column(LargeBinary(12))
    ciphertext: Mapped[bytes] = mapped_column(LargeBinary)
    set_by: Mapped[str] = mapped_column(String(120))
    set_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class CatalogModule(Timestamped, AppBase):
    __tablename__ = "catalog_modules"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120), unique=True)
    position: Mapped[int] = mapped_column(Integer, default=0)

    business_objects: Mapped[list["CatalogBusinessObject"]] = relationship(
        back_populates="module",
        cascade="all, delete-orphan",
        order_by="CatalogBusinessObject.position",
    )


class CatalogBusinessObject(Timestamped, AppBase):
    """A business object: what the HDL Library loads, and what the customer
    is asked to fill a data collection workbook in for.

    One table for both (a0050). a0048 had put the collection workbook here,
    a0049 moved it out to a tree of its own, and this is the move back: there
    is one list of business objects, and the workbook is a column on it.

    The two pages stay standalone - the HDL Library draws components and
    golden templates, the Data collection templates page the workbooks - and
    neither shows the other's. What they share is this row.
    """

    __tablename__ = "catalog_business_objects"
    __table_args__ = (UniqueConstraint("module_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    module_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_modules.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120))
    position: Mapped[int] = mapped_column(Integer, default=0)

    # ------------------------------------------- the data collection workbook
    # The one file the customer is asked to fill this object in, as columns
    # rather than a table of its own: it is one workbook per object, so a
    # second row could only ever leave whoever downloads it choosing.
    #
    # Never parsed. Whatever makes a collection template good is how it reads
    # to the person filling it in, which is not something this console can
    # check, so it is stored as uploaded and handed back byte for byte and
    # `collection_size` is all that can honestly be said about it.
    #
    # `collection_file_key` is the marker: NULL means no workbook yet, and
    # every other column here is NULL with it. Replacing one is an upload
    # over the top, which is why nothing here says which revision it is.
    collection_file_name: Mapped[str | None] = mapped_column(String(255))
    collection_file_key: Mapped[str | None] = mapped_column(String(255))
    collection_size: Mapped[int | None] = mapped_column(Integer)
    collection_uploaded_by: Mapped[str | None] = mapped_column(String(120))
    collection_uploaded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    @property
    def has_collection_template(self) -> bool:
        """Whether a data collection workbook is held for this object."""
        return self.collection_file_key is not None

    def clear_collection_template(self) -> None:
        """Forget the workbook. The bytes are the caller's to delete first:
        this only stops the row pointing at them."""
        self.collection_file_name = None
        self.collection_file_key = None
        self.collection_size = None
        self.collection_uploaded_by = None
        self.collection_uploaded_at = None

    module: Mapped[CatalogModule] = relationship(back_populates="business_objects")
    components: Mapped[list["CatalogComponent"]] = relationship(
        back_populates="business_object",
        cascade="all, delete-orphan",
        order_by="CatalogComponent.position",
    )


class CatalogComponent(Timestamped, AppBase):
    __tablename__ = "catalog_components"
    __table_args__ = (UniqueConstraint("business_object_id", "name"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    business_object_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_business_objects.id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(120))
    position: Mapped[int] = mapped_column(Integer, default=0)
    # Optional unless marked mandatory; a mandatory one counts toward its
    # business object's validated indicator (and never blocks an upload).
    mandatory: Mapped[bool] = mapped_column(Boolean, default=False)
    # Nesting inside the same business object (Work Terms under Work
    # Relationship). Deleting a parent is refused while it has children.
    parent_id: Mapped[int | None] = mapped_column(
        ForeignKey("catalog_components.id", ondelete="RESTRICT"), index=True
    )

    business_object: Mapped[CatalogBusinessObject] = relationship(back_populates="components")


class Workspace(Timestamped, AppBase):
    """A pod paired with part of the HDL catalog."""

    __tablename__ = "workspaces"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200), unique=True)
    pod_id: Mapped[int] = mapped_column(ForeignKey("pods.id", ondelete="RESTRICT"), index=True)
    created_by: Mapped[int | None] = mapped_column(Integer)
    # How this customer writes dates, as the person uploading their workbook
    # said (`charlie.services.transform.DATE_PATTERNS`). Empty means nobody
    # has said, and each column settles its own order from its values.
    date_format: Mapped[str] = mapped_column(String(20), default="", server_default="")

    pod: Mapped[Pod] = relationship(back_populates="workspaces")
    components: Mapped[list["WorkspaceComponent"]] = relationship(
        cascade="all, delete-orphan", back_populates="workspace"
    )
    members: Mapped[list["WorkspaceMember"]] = relationship(cascade="all, delete-orphan")
    rules: Mapped[list["WorkspaceRule"]] = relationship(cascade="all, delete-orphan")


class WorkspaceComponent(AppBase):
    """A component this workspace loads, and the staging table that holds its
    transformed rows (`charlie.services.staging`)."""

    __tablename__ = "workspace_components"

    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True
    )
    component_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_components.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    # Whether this component takes part in its business object's output: its
    # rows in the .dat, and its tab in the error report. True unless somebody
    # says otherwise, because a component is in the workspace to be loaded.
    # Taking it out is a choice about this load - a component the customer
    # has nothing for yet, or one being handled separately - and not about
    # the catalog, which is why it is here and not on the component.
    included: Mapped[bool] = mapped_column(Boolean, default=True)
    # The table in this workspace's schema, named on first materialization and
    # sticky from then on: the component's own name, `PersonName`. "" until the
    # component has been
    # transformed once, which is when the table is created.
    table_name: Mapped[str] = mapped_column(String(63), default="")
    # What the last write put there. `staged_rows` is compared with the
    # table's own count before a run stages anything, so an incomplete set
    # stops the run instead of being reported as the whole of it.
    staged_rows: Mapped[int] = mapped_column(Integer, default=0)
    staged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    staged_load_id: Mapped[str] = mapped_column(String(40), default="")
    # The columns the last write filled, in the order it wrote them. The .dat
    # and the Review preview read the rows back through this, so they hold
    # exactly what was staged - not every column the table has ever had, which
    # includes the ones attributes no longer loaded left behind.
    staged_columns: Mapped[list[Any]] = mapped_column(Json, default=list)
    # How many cells the transform could not read as their type, and up to 50
    # of them as [line, attribute, text]. Counted in the same pass that wrote
    # the rows, so the built-in "dates and numbers are readable" check costs a
    # run nothing and cannot disagree with what was staged.
    staged_unreadable: Mapped[int] = mapped_column(Integer, default=0)
    staged_unreadable_sample: Mapped[list[Any]] = mapped_column(Json, default=list)

    workspace: Mapped[Workspace] = relationship(back_populates="components")
    component: Mapped[CatalogComponent] = relationship()


class WorkspaceMember(AppBase):
    """An analyst who may open a workspace. Administrators reach all of them."""

    __tablename__ = "workspace_members"

    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[int] = mapped_column(Integer, primary_key=True, index=True)


class PodReport(AppBase):
    """A Report Library report this pod loads reference data from.

    Until this existed every pod offered the whole library, which is one
    list for every customer: an environment that needs six lookup reports
    was chosen from among all of them, every time. The set is picked once
    per pod and the pod's own dialog shows only that.

    CASCADE on both sides. Losing the pod is no reason to keep a row saying
    it loaded something, and a report deleted from the library is not a
    report any pod can still choose - unlike a module, which is a name the
    catalog owns and a pod only points at.
    """

    __tablename__ = "pod_reports"

    pod_id: Mapped[int] = mapped_column(
        ForeignKey("pods.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    report_id: Mapped[int] = mapped_column(
        ForeignKey("reports.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class PodModule(AppBase):
    """A module of the HDL Library that this customer environment runs.

    Many to many, unlike a report's single module: a report is about one
    subject area, and a Fusion pod is an instance with several live at once -
    Core HR and Absence and Payroll on the same environment. A pod with none
    recorded is not a pod that runs nothing; it is one nobody has said yet,
    which is why there is no default and why the page says "not recorded"
    rather than "none".

    RESTRICT on the module, as a report's is: a module a pod is marked with
    cannot be deleted out from under it without somebody being told.
    """

    __tablename__ = "pod_modules"

    pod_id: Mapped[int] = mapped_column(
        ForeignKey("pods.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    module_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_modules.id", ondelete="RESTRICT"), primary_key=True, index=True
    )


class UserLoadPod(AppBase):
    """A pod an analyst may load reference data from."""

    __tablename__ = "user_load_pods"

    user_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    pod_id: Mapped[int] = mapped_column(
        ForeignKey("pods.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class CustomerPod(AppBase):
    """A pod whose upload history a customer account may see."""

    __tablename__ = "customer_pods"

    user_id: Mapped[int] = mapped_column(Integer, primary_key=True)
    pod_id: Mapped[int] = mapped_column(
        ForeignKey("pods.id", ondelete="CASCADE"), primary_key=True, index=True
    )


class RuleScope(enum.StrEnum):
    """How wide a rule reaches.

    A `component` rule is SQL over one component's own table and fits nowhere
    else. The three below are written over `staging` - the same rows under a
    name every component answers to (`charlie.services.rule_schema`) - so one
    rule runs against each component in its reach that has the columns it
    names. `common` is the built-in kind, whose SQL is generated per component
    from that component's shape rather than written by anyone.
    """

    component = "component"
    business_object = "business_object"  # every component under one business object
    module = "module"  # every component under one module, across its business objects
    anywhere = "global"  # every component in the catalog
    common = "common"


class RuleStatus(enum.StrEnum):
    draft = "draft"
    configured = "configured"  # tested, awaiting approval
    approved = "approved"


class RuleSeverity(enum.StrEnum):
    """What a rule's findings mean for the load, and what becomes of the
    record (a0029).

    An error **rejects** the records it flags: they are left out of the .dat
    and the rest of the component loads without them. A warning is reported
    and counted and keeps nothing out - the business accepts those records as
    they are.

    `Rule.include_in_dat` overrules either. On an error it means "flag these
    and load them anyway", and a rule saying that is the one whose findings
    still stop the component: the file would otherwise carry records the rule
    rejected.
    """

    error = "error"
    warning = "warning"


class Rule(Timestamped, AppBase):
    """A validation rule in the library.

    A component rule is SQL over one component's staging table. A business
    object's rule, a module's and a global one are SQL over `staging` - the
    same rows under a portable name - and run against every component in
    reach whose columns they name. A common rule is built in: conditions over
    attribute classes, fitting many components.

    Draft -> configured (tested) -> approved; changing the logic resets it.
    """

    __tablename__ = "rules"

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    description: Mapped[str] = mapped_column(Text, default="")
    # The labels are the members' values: they were the names until a0025
    # added one whose name cannot be what it is called ("global" is a keyword),
    # and for every member that existed the two are the same word.
    scope: Mapped[RuleScope] = mapped_column(
        Enum(RuleScope, name="rule_scope", values_callable=lambda e: [m.value for m in e])
    )
    component_id: Mapped[int | None] = mapped_column(
        ForeignKey("catalog_components.id", ondelete="RESTRICT"), index=True
    )
    # What a business-object rule reaches. Null for every other scope.
    business_object_id: Mapped[int | None] = mapped_column(
        ForeignKey("catalog_business_objects.id", ondelete="RESTRICT"), index=True
    )
    # What a module rule reaches: every component under it, whichever business
    # object they sit in. Null for every other scope.
    module_id: Mapped[int | None] = mapped_column(
        ForeignKey("catalog_modules.id", ondelete="RESTRICT"), index=True
    )
    sql: Mapped[str] = mapped_column(Text, default="")
    # The bind variables its SQL names, each with a description saying what it
    # is for and the value it is configured with
    # (`charlie.services.binds`). A value is filled in as a literal every
    # time the query is parsed, checked or run, so what a rule compares
    # against is a parameter of it rather than part of its logic - and one
    # workspace's attachment, or one test, may say something else.
    binds: Mapped[list[Any]] = mapped_column(Json, default=list, server_default="[]")
    conditions: Mapped[list[Any]] = mapped_column(Json, default=list)
    # What a finding means, and what happens to the record that caused it.
    severity: Mapped[RuleSeverity] = mapped_column(
        Enum(RuleSeverity, name="rule_severity", values_callable=lambda e: [m.value for m in e]),
        default=RuleSeverity.error,
        server_default="error",
    )
    # Whether a record this rule flags still goes into the .dat. The default
    # follows the severity and is set when the rule is written
    # (`routers.rules`): an error rejects its records, a warning keeps them.
    # Set on an error it is the override - "flag these and load them anyway"
    # - and such a rule fails its run, because the file would carry records
    # the rule rejected. The column default is the cautious one: a row
    # written by anything that does not know about this keeps its records.
    include_in_dat: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    # Why the record failed, in the analyst's words, with {AttributeName}
    # standing for that attribute's value in the flagged record
    # (`charlie.services.reasons`).
    reason: Mapped[str] = mapped_column(Text, default="", server_default="")
    # For a built-in common rule: which generator builds its SQL per component.
    kind: Mapped[str] = mapped_column(String(60), default="")
    generated_by: Mapped[str] = mapped_column(String(40), default="manual")
    status: Mapped[RuleStatus] = mapped_column(
        Enum(RuleStatus, name="rule_status"), default=RuleStatus.draft
    )
    author_id: Mapped[int | None] = mapped_column(Integer)
    author_name: Mapped[str] = mapped_column(String(120), default="")
    reviewed_by: Mapped[str] = mapped_column(String(120), default="")
    review_note: Mapped[str] = mapped_column(Text, default="")
    # When it last passed a test, and what that test read. A test is what
    # moves a draft to configured and what an approval is given on, so this
    # is part of where the rule stands rather than only a line in the audit
    # trail: a rule approved on a test run a year ago against a workspace
    # nobody loads any more is a different proposition from one tested
    # yesterday against the pod it is about to run on.
    #
    # Cleared when the SQL or the reach changes, with the status, because
    # what was tested is then gone (`routers.rules`).
    tested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    tested_by: Mapped[str] = mapped_column(String(120), default="", server_default="")
    # The workspace whose staged rows it met. Null for a test against the
    # empty tables its schema describes - which proves it runs and nothing
    # about anybody's data - and null again once that workspace is deleted,
    # which is why the name is kept beside the id rather than looked up.
    tested_workspace_id: Mapped[int | None] = mapped_column(
        ForeignKey("workspaces.id", ondelete="SET NULL"), index=True
    )
    tested_workspace_name: Mapped[str] = mapped_column(String(200), default="", server_default="")
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )

    component: Mapped[CatalogComponent | None] = relationship()


class WorkspaceRule(AppBase):
    """A library rule attached to one component of one workspace."""

    __tablename__ = "workspace_rules"

    workspace_id: Mapped[int] = mapped_column(
        ForeignKey("workspaces.id", ondelete="CASCADE"), primary_key=True
    )
    rule_id: Mapped[int] = mapped_column(
        ForeignKey("rules.id", ondelete="CASCADE"), primary_key=True, index=True
    )
    component_id: Mapped[int] = mapped_column(
        ForeignKey("catalog_components.id", ondelete="CASCADE"), primary_key=True
    )
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    added_by: Mapped[str] = mapped_column(String(120), default="")
    # Values a workspace once held for the rule's bind variables, by name.
    # Nothing reads it: a variable is configured on the rule in the library
    # and every workspace the rule runs in reads that one value
    # (`charlie.services.binds`). The column stays because what was stored
    # against it is a customer's own codes, and dropping it would throw them
    # away to save a column nothing has to look at.
    bind_values: Mapped[dict[str, Any]] = mapped_column(Json, default=dict, server_default="{}")


class AuditEvent(AppBase):
    """Append-only record of who changed what (plan §6). Never updated."""

    __tablename__ = "audit_events"

    id: Mapped[int] = mapped_column(primary_key=True)
    at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, index=True)
    actor_id: Mapped[int | None] = mapped_column(Integer)
    actor_name: Mapped[str] = mapped_column(String(120), default="")
    action: Mapped[str] = mapped_column(String(60))
    entity: Mapped[str] = mapped_column(String(60), index=True)
    entity_id: Mapped[str] = mapped_column(String(60), default="")
    before: Mapped[dict[str, Any] | None] = mapped_column(Json)
    after: Mapped[dict[str, Any] | None] = mapped_column(Json)
    ip: Mapped[str] = mapped_column(String(64), default="")
