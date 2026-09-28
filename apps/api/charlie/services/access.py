"""Who may see what. Enforced in queries, not after them (plan §6):

- administrators reach every workspace and pod;
- analysts reach the workspaces they are members of, and the pods behind them;
- customers reach no workspaces at all (only their pods' upload history).
"""

from fastapi import HTTPException, status
from sqlalchemy import Select, select
from sqlalchemy.orm import Session

from charlie.auth.directory import Account
from charlie.models import Role, Workspace, WorkspaceMember


def workspaces_query(account: Account) -> Select[Workspace]:
    query = select(Workspace).order_by(Workspace.id)
    if account.role is Role.admin:
        return query
    if account.role is Role.customer:
        return query.where(Workspace.id.is_(None))
    return query.join(WorkspaceMember).where(WorkspaceMember.user_id == account.id)


def require_workspace(db: Session, account: Account, workspace_id: int) -> Workspace:
    workspace = db.scalar(workspaces_query(account).where(Workspace.id == workspace_id))
    if workspace is None:
        # Same answer whether it doesn't exist or isn't yours: no probing.
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Workspace not found")
    return workspace
