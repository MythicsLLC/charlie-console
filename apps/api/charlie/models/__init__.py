"""SQLAlchemy models, split by database (ADR 0005). Import every model here so
each Alembic tree sees its full metadata."""

from charlie.models.base import AppBase, IdentityBase
from charlie.models.core import (
    AuditEvent,
    CatalogBusinessObject,
    CatalogComponent,
    CatalogModule,
    CustomerPod,
    Pod,
    PodEnv,
    PodStatus,
    Rule,
    RuleScope,
    RuleStatus,
    UserLoadPod,
    Workspace,
    WorkspaceComponent,
    WorkspaceMember,
    WorkspaceRule,
)
from charlie.models.session import AuthSession
from charlie.models.user import Role, Theme, User

__all__ = [
    "AppBase",
    "AuditEvent",
    "AuthSession",
    "CatalogBusinessObject",
    "CatalogComponent",
    "CatalogModule",
    "CustomerPod",
    "IdentityBase",
    "Pod",
    "PodEnv",
    "PodStatus",
    "Role",
    "Rule",
    "RuleScope",
    "RuleStatus",
    "Theme",
    "User",
    "UserLoadPod",
    "Workspace",
    "WorkspaceComponent",
    "WorkspaceMember",
    "WorkspaceRule",
]
