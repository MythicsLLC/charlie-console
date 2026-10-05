"""People and their access. Administrators only.

Identity (username, email, role, active) lives in Neon; what someone may open
or load (workspace membership, load pods, customer pods) lives in the local
database. Both are written in one request; a change that removes access also
refreshes the user cache and, for deactivation or deletion, ends sessions.
"""

from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from charlie.auth.deps import AdminUser, Db, Directory, IdentityDb
from charlie.auth.sessions import end_all_sessions
from charlie.models import CustomerPod, Pod, Role, User, UserLoadPod, Workspace, WorkspaceMember
from charlie.schemas.core import UserIn, UserOut, UserPatch
from charlie.services import audit

router = APIRouter(prefix="/api/users", tags=["users"])


def _access(db: Session) -> tuple[dict[int, list[int]], dict[int, list[int]], dict[int, list[int]]]:
    workspaces: dict[int, list[int]] = {}
    for m in db.scalars(select(WorkspaceMember)):
        workspaces.setdefault(m.user_id, []).append(m.workspace_id)
    load: dict[int, list[int]] = {}
    for lp in db.scalars(select(UserLoadPod)):
        load.setdefault(lp.user_id, []).append(lp.pod_id)
    customer: dict[int, list[int]] = {}
    for cp in db.scalars(select(CustomerPod)):
        customer.setdefault(cp.user_id, []).append(cp.pod_id)
    return workspaces, load, customer


def _out(user: User, db: Session) -> UserOut:
    workspaces, load, customer = _access(db)
    return _row(user, workspaces, load, customer)


def _row(
    user: User,
    workspaces: dict[int, list[int]],
    load: dict[int, list[int]],
    customer: dict[int, list[int]],
) -> UserOut:
    return UserOut(
        id=user.id,
        username=user.username,
        display_name=user.display_name,
        email=user.email,
        role=user.role,
        active=user.active,
        sso_linked=user.idp_subject is not None,
        workspace_ids=sorted(workspaces.get(user.id, [])),
        load_pod_ids=sorted(load.get(user.id, [])),
        customer_pod_ids=sorted(customer.get(user.id, [])),
    )


def _valid(
    db: Session, model: type[Workspace] | type[Pod], ids: list[int], label: str
) -> list[int]:
    wanted = sorted(set(ids))
    found = set(db.scalars(select(model.id).where(model.id.in_(wanted)))) if wanted else set()
    if found != set(wanted):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"Some {label} do not exist")
    return wanted


def _set_access(
    db: Session,
    user_id: int,
    role: Role,
    workspace_ids: list[int] | None,
    load_pod_ids: list[int] | None,
    customer_pod_ids: list[int] | None,
) -> None:
    """Store access that fits the role, and clear access the role can't have."""
    if role is not Role.analyst:
        workspace_ids, load_pod_ids = [], []
    if role is not Role.customer:
        customer_pod_ids = []
    if workspace_ids is not None:
        ids = _valid(db, Workspace, workspace_ids, "workspaces")
        db.execute(delete(WorkspaceMember).where(WorkspaceMember.user_id == user_id))
        db.add_all(WorkspaceMember(user_id=user_id, workspace_id=w) for w in ids)
    if load_pod_ids is not None:
        ids = _valid(db, Pod, load_pod_ids, "pods")
        db.execute(delete(UserLoadPod).where(UserLoadPod.user_id == user_id))
        db.add_all(UserLoadPod(user_id=user_id, pod_id=p) for p in ids)
    if customer_pod_ids is not None:
        ids = _valid(db, Pod, customer_pod_ids, "pods")
        db.execute(delete(CustomerPod).where(CustomerPod.user_id == user_id))
        db.add_all(CustomerPod(user_id=user_id, pod_id=p) for p in ids)
    db.flush()


def _get(identity_db: Session, user_id: int) -> User:
    user = identity_db.get(User, user_id)
    if user is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "User not found")
    return user


def _snapshot(user: User) -> dict[str, object]:
    return {
        "username": user.username,
        "email": user.email,
        "role": user.role.value,
        "active": user.active,
    }


@router.get("")
def list_users(db: Db, identity_db: IdentityDb, admin: AdminUser) -> list[UserOut]:
    workspaces, load, customer = _access(db)
    users = identity_db.scalars(select(User).order_by(User.id))
    return [_row(u, workspaces, load, customer) for u in users]


@router.post("", status_code=status.HTTP_201_CREATED)
def create_user(
    body: UserIn, db: Db, identity_db: IdentityDb, admin: AdminUser, request: Request
) -> UserOut:
    clash = identity_db.scalar(
        select(User).where((User.username == body.username) | (User.email == body.email))
    )
    if clash is not None:
        raise HTTPException(
            status.HTTP_409_CONFLICT, f"{clash.username} already has that username or email"
        )
    if body.role is Role.customer and not body.customer_pod_ids:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Pick at least one pod this customer can see uploads for"
        )
    user = User(
        username=body.username,
        email=body.email,
        display_name=body.display_name or body.username,
        role=body.role,
    )
    identity_db.add(user)
    identity_db.flush()
    _set_access(
        db, user.id, body.role, body.workspace_ids, body.load_pod_ids, body.customer_pod_ids
    )
    audit.record(db, admin, "create", "user", user.id, after=_snapshot(user), request=request)
    return _out(user, db)


@router.patch("/{user_id}")
def update_user(
    user_id: int,
    body: UserPatch,
    db: Db,
    identity_db: IdentityDb,
    directory: Directory,
    admin: AdminUser,
    request: Request,
) -> UserOut:
    user = _get(identity_db, user_id)
    before = _snapshot(user)
    if user.id == admin.id and (body.role not in (None, Role.admin) or body.active is False):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            "You cannot demote or deactivate the account you are signed in as",
        )
    if body.display_name:
        user.display_name = body.display_name
    role_changed = body.role is not None and body.role is not user.role
    if body.role is not None:
        user.role = body.role
    if body.active is not None:
        user.active = body.active
    identity_db.flush()

    if role_changed:
        # Clear everything the old role had, then apply what was sent.
        _set_access(db, user.id, user.role, [], [], [])
    _set_access(
        db, user.id, user.role, body.workspace_ids, body.load_pod_ids, body.customer_pod_ids
    )
    if user.role is Role.customer and not db.scalar(
        select(CustomerPod.pod_id).where(CustomerPod.user_id == user.id).limit(1)
    ):
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, "Pick at least one pod this customer can see uploads for"
        )
    if not user.active:
        end_all_sessions(db, user.id)
    directory.changed(db, identity_db, user.id)
    audit.record(
        db, admin, "update", "user", user.id, before=before, after=_snapshot(user), request=request
    )
    return _out(user, db)


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_user(
    user_id: int,
    db: Db,
    identity_db: IdentityDb,
    directory: Directory,
    admin: AdminUser,
    request: Request,
) -> None:
    user = _get(identity_db, user_id)
    if user.id == admin.id:
        raise HTTPException(
            status.HTTP_409_CONFLICT, "You cannot remove the account you are signed in as"
        )
    audit.record(db, admin, "delete", "user", user.id, before=_snapshot(user), request=request)
    _set_access(db, user.id, Role.admin, [], [], [])
    db.execute(delete(CustomerPod).where(CustomerPod.user_id == user.id))
    end_all_sessions(db, user.id)
    identity_db.delete(user)
    directory.changed(db, identity_db, user.id)
