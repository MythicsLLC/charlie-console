"""The administrator's Overview: where things stand across every pod and workspace."""

from fastapi import APIRouter
from sqlalchemy import func, or_, select

from charlie.auth.deps import AdminUser, Db
from charlie.models import Pod, PodSecret, Rule, RuleStatus, Run, Workspace, WorkspaceRule
from charlie.schemas.core import OverviewOut

router = APIRouter(prefix="/api/overview", tags=["overview"])


@router.get("")
def overview(db: Db, admin: AdminUser) -> OverviewOut:
    def count(query: object) -> int:
        return int(db.scalar(query) or 0)  # type: ignore[call-overload]

    used = select(WorkspaceRule.rule_id).distinct()
    return OverviewOut(
        workspaces=count(select(func.count()).select_from(Workspace)),
        pods=count(select(func.count()).select_from(Pod)),
        pods_without_credentials=count(
            select(func.count())
            .select_from(Pod)
            .where(
                or_(
                    Pod.service_account == "",
                    ~select(PodSecret.pod_id).where(PodSecret.pod_id == Pod.id).exists(),
                )
            )
        ),
        rules=count(select(func.count()).select_from(Rule)),
        rules_unused=count(select(func.count()).select_from(Rule).where(Rule.id.not_in(used))),
        rules_awaiting_approval=count(
            select(func.count()).select_from(Rule).where(Rule.status == RuleStatus.configured)
        ),
        runs=count(select(func.count()).select_from(Run)),
    )
