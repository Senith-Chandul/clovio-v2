import uuid
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.access import project_manager, project_member
from app.core.db import get_db
from app.core.security import get_current_user
from app.models import (
    Conversation, ConversationKind, Milestone, Notification, Project, ProjectMember, ProjectStatus, Role, Task, TaskStatus, User,
)
from app.schemas import MemberIn, MemberOut, MemberPatch, MilestoneOut, MyMembershipPatch, ProjectIn, ProjectOut, ProjectPatch, ProjectSummary
from app.services import members, notify

router = APIRouter(prefix="/api", tags=["projects"])


def _member_out(member: ProjectMember, user: User) -> MemberOut:
    return MemberOut(
        user_id=user.id, name=user.name, email=user.email, role=member.role, skills=user.skills,
        weekly_hours=user.weekly_hours, invited=user.last_login_at is None,
    )


def _project_out(db: Session, project: Project, role: Role, muted: bool = False) -> ProjectOut:
    rows = db.execute(
        select(ProjectMember, User).join(User, User.id == ProjectMember.user_id)
        .where(ProjectMember.project_id == project.id).order_by(ProjectMember.joined_at)
    ).all()
    milestones = db.scalars(select(Milestone).where(Milestone.project_id == project.id).order_by(Milestone.position)).all()
    return ProjectOut(
        id=project.id, name=project.name, brief=project.brief, status=project.status, deadline=project.deadline,
        created_at=project.created_at, role=role, muted=muted,
        members=[_member_out(m, u) for m, u in rows],
        milestones=[MilestoneOut.model_validate(m) for m in milestones],
    )


@router.get("/projects", response_model=list[ProjectSummary])
def list_projects(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    done = func.count(Task.id).filter(Task.status == TaskStatus.done)
    rows = db.execute(
        select(Project, ProjectMember.role, func.count(Task.id), done)
        .join(ProjectMember, (ProjectMember.project_id == Project.id) & (ProjectMember.user_id == user.id))
        .outerjoin(Task, Task.project_id == Project.id)
        .group_by(Project.id, ProjectMember.role)
        .order_by(Project.created_at.desc())
    ).all()
    ids = [p.id for p, *_ in rows]
    today = date.today()
    names: dict[uuid.UUID, list[str]] = {}
    for pid, name in db.execute(
        select(ProjectMember.project_id, User.name).join(User, User.id == ProjectMember.user_id)
        .where(ProjectMember.project_id.in_(ids)).order_by(ProjectMember.joined_at)
    ):
        names.setdefault(pid, []).append(name)
    # A task without its own date is due with its milestone.
    due = func.coalesce(Task.due_date, Milestone.due_date)
    overdue = dict(db.execute(
        select(Task.project_id, func.count(Task.id)).outerjoin(Milestone, Milestone.id == Task.milestone_id)
        .where(Task.project_id.in_(ids), Task.status != TaskStatus.done, due < today).group_by(Task.project_id)
    ).all())
    # The next milestone is the earliest-dated one that still has open work.
    upcoming: dict[uuid.UUID, Milestone] = {}
    for m in db.scalars(
        select(Milestone).where(
            Milestone.project_id.in_(ids), Milestone.due_date.is_not(None),
            select(Task.id).where(Task.milestone_id == Milestone.id, Task.status != TaskStatus.done).exists(),
        ).order_by(Milestone.due_date)
    ):
        upcoming.setdefault(m.project_id, m)
    return [
        ProjectSummary(
            id=p.id, name=p.name, status=p.status, deadline=p.deadline, role=role, tasks_total=total, tasks_done=finished,
            members=names.get(p.id, [])[:5], member_count=len(names.get(p.id, [])), overdue=overdue.get(p.id, 0),
            next_milestone=upcoming[p.id].title if p.id in upcoming else None,
            next_milestone_due=upcoming[p.id].due_date if p.id in upcoming else None,
        )
        for p, role, total, finished in rows
    ]


@router.post("/projects", response_model=ProjectOut, status_code=status.HTTP_201_CREATED)
def create_project(body: ProjectIn, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    project = Project(name=body.name, brief=body.brief, deadline=body.deadline, created_by=user.id)
    db.add(project)
    db.flush()
    db.add(ProjectMember(project_id=project.id, user_id=user.id, role=Role.owner))
    # Every project has one team chat; who can read it is whoever is in the project.
    db.add(Conversation(project_id=project.id, kind=ConversationKind.project))
    seen = {user.email}
    for member in body.members:
        if member.email.lower() not in seen:
            seen.add(member.email.lower())
            members.add_unchecked(db, project.id, member)
    db.commit()
    return _project_out(db, project, Role.owner)


@router.get("/projects/{project_id}", response_model=ProjectOut)
def get_project(member: ProjectMember = Depends(project_member), db: Session = Depends(get_db)):
    return _project_out(db, db.get(Project, member.project_id), member.role, member.muted)


@router.patch("/projects/{project_id}", response_model=ProjectOut)
def update_project(body: ProjectPatch, member: ProjectMember = Depends(project_manager), db: Session = Depends(get_db)):
    project = db.get(Project, member.project_id)
    starting = project.status == ProjectStatus.planning and body.status == ProjectStatus.active
    for field, value in body.model_dump(exclude_unset=True).items():
        if value is None and field in ("name", "brief", "status"):
            raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, f"{field.capitalize()} can't be empty.")
        setattr(project, field, value)
    if starting:
        # The draft plan made no noise; now each person hears once what's theirs.
        counts = db.execute(
            select(Task.assignee_id, func.count()).where(
                Task.project_id == project.id, Task.assignee_id.is_not(None), Task.status != TaskStatus.done
            ).group_by(Task.assignee_id)
        )
        for user_id, n in counts:
            if user_id != member.user_id and notify.wants(db, user_id, project.id, "started"):
                db.add(Notification(user_id=user_id, project_id=project.id, kind="started",
                                    text=f"{project.name} has started. You have {n} task{'s' if n != 1 else ''}."))
    db.commit()
    return _project_out(db, project, member.role, member.muted)


@router.delete("/projects/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_project(member: ProjectMember = Depends(project_member), db: Session = Depends(get_db)):
    if member.role != Role.owner:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the project's owners can delete it.")
    db.delete(db.get(Project, member.project_id))
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/projects/{project_id}/members", response_model=MemberOut, status_code=status.HTTP_201_CREATED)
def add_member(body: MemberIn, member: ProjectMember = Depends(project_manager), db: Session = Depends(get_db)):
    added, user = members.add(db, member, body)
    db.commit()
    return _member_out(added, user)


@router.patch("/projects/{project_id}/members/{user_id}", response_model=MemberOut)
def update_member(
    user_id: uuid.UUID, body: MemberPatch, member: ProjectMember = Depends(project_manager), db: Session = Depends(get_db)
):
    target = members.target(db, member.project_id, user_id)
    if body.role is not None:
        members.set_role(db, member, target, body.role)
    user = db.get(User, user_id)
    members.set_invitee_details(user, body)
    db.commit()
    return _member_out(target, user)


@router.delete("/projects/{project_id}/members/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_member(user_id: uuid.UUID, member: ProjectMember = Depends(project_manager), db: Session = Depends(get_db)):
    members.remove(db, member, members.target(db, member.project_id, user_id))
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.patch("/projects/{project_id}/me", response_model=ProjectOut)
def update_my_membership(body: MyMembershipPatch, member: ProjectMember = Depends(project_member), db: Session = Depends(get_db)):
    member.muted = body.muted
    db.commit()
    return _project_out(db, db.get(Project, member.project_id), member.role, member.muted)


@router.post("/projects/{project_id}/leave", status_code=status.HTTP_204_NO_CONTENT)
def leave_project(member: ProjectMember = Depends(project_member), db: Session = Depends(get_db)):
    if member.role == Role.owner and members.owner_count(db, member.project_id) == 1:
        raise HTTPException(status.HTTP_409_CONFLICT, "You're its only owner. Make someone else an owner first, or delete the project.")
    members.release(db, member.project_id, member.user_id, member.user_id)
    db.delete(member)
    db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
