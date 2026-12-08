"""Who is in a project, and the rules for changing that. The project routes and voice commands both use these, so a
change made by voice is held to exactly the same rules as one made in the People tab."""

import uuid

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import EventSource, ProjectMember, Role, Task, TaskStatus, User
from app.schemas import MemberIn, MemberPatch
from app.services.tasks import update_task


def set_invitee_details(user: User, body: MemberIn | MemberPatch) -> None:
    """Managers fill in name, skills and hours for people who haven't signed in; after that, it's their profile."""
    for field in ("name", "skills", "weekly_hours"):
        value = getattr(body, field)
        if value is not None:
            if user.last_login_at is not None:
                raise HTTPException(status.HTTP_403_FORBIDDEN, f"{user.name} has signed in, so they keep their own profile up to date.")
            setattr(user, field, value)


def add(db: Session, actor: ProjectMember, body: MemberIn) -> tuple[ProjectMember, User]:
    """Add someone by email. Someone new becomes an invite: a user row they claim when they first sign in."""
    if body.role == Role.owner and actor.role != Role.owner:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only owners can add another owner.")
    return add_unchecked(db, actor.project_id, body)


def add_unchecked(db: Session, project_id: uuid.UUID, body: MemberIn) -> tuple[ProjectMember, User]:
    """`add` without the caller's role check: for a new project's own people."""
    email = body.email.lower()
    user = db.scalar(select(User).where(User.email == email))
    if user is None:
        user = User(email=email, name=body.name or email.split("@")[0])
        db.add(user)
    if user.last_login_at is None:
        set_invitee_details(user, body)
    db.flush()
    if db.get(ProjectMember, (project_id, user.id)) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, f"{email} is already in this project.")
    member = ProjectMember(project_id=project_id, user_id=user.id, role=body.role)
    db.add(member)
    db.flush()
    return member, user


def owner_count(db: Session, project_id: uuid.UUID) -> int:
    return db.scalar(select(func.count()).where(ProjectMember.project_id == project_id, ProjectMember.role == Role.owner))


def target(db: Session, project_id: uuid.UUID, user_id: uuid.UUID) -> ProjectMember:
    found = db.get(ProjectMember, (project_id, user_id))
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That person isn't in this project.")
    return found


def set_role(db: Session, actor: ProjectMember, member: ProjectMember, role: Role) -> None:
    if role == member.role:
        return
    if Role.owner in (role, member.role) and actor.role != Role.owner:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only owners can make or unmake an owner.")
    if member.role == Role.owner and owner_count(db, member.project_id) == 1:
        raise HTTPException(status.HTTP_409_CONFLICT, "A project needs at least one owner.")
    member.role = role


def remove(db: Session, actor: ProjectMember, member: ProjectMember, source: EventSource = EventSource.app) -> list[Task]:
    """Take someone out of the project; returns the open tasks that were theirs (now nobody's)."""
    if member.role == Role.owner and (actor.role != Role.owner or owner_count(db, member.project_id) == 1):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Owners can only be removed by another owner, and a project needs one.")
    released = release(db, member.project_id, member.user_id, actor.user_id, source)
    db.delete(member)
    return released


def release(db: Session, project_id: uuid.UUID, user_id: uuid.UUID, actor_id: uuid.UUID, source: EventSource = EventSource.app) -> list[Task]:
    """Someone leaves: their unfinished work goes back to the pool (through the write path, so the history shows why)."""
    open_tasks = db.scalars(
        select(Task).where(Task.project_id == project_id, Task.assignee_id == user_id, Task.status != TaskStatus.done)
    ).all()
    for task in open_tasks:
        update_task(db, task, actor_id, {"assignee_id": None}, source)
    return list(open_tasks)
