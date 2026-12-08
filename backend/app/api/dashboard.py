"""The home dashboard: how each of your projects stands, and your meetings this week."""

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.core.security import get_current_user
from app.models import Meeting, Project, ProjectMember, ProjectStatus, Task, TaskStatus, User
from app.schemas import DashboardOut, ProjectHealth, UpcomingMeeting
from app.services import metrics

router = APIRouter(prefix="/api", tags=["dashboard"])

MEETING_DAYS = 7


@router.get("/dashboard", response_model=DashboardOut)
def dashboard(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    """Drafts and started projects get their full forecast (one scheduler run each, as their Overview does); finished
    and archived ones are only on the projects list."""
    rows = db.execute(
        select(Project, ProjectMember.role)
        .join(ProjectMember, (ProjectMember.project_id == Project.id) & (ProjectMember.user_id == user.id))
        .where(Project.status.in_([ProjectStatus.planning, ProjectStatus.active]))
    ).all()
    mine = dict(db.execute(
        select(Task.project_id, func.count())
        .where(Task.assignee_id == user.id, Task.status != TaskStatus.done, Task.project_id.in_([p.id for p, _ in rows]))
        .group_by(Task.project_id)
    ).all())
    projects = []
    for project, role in rows:
        o = metrics.overview(db, project)
        projects.append(ProjectHealth(
            id=project.id, name=project.name, status=project.status, role=role, deadline=project.deadline,
            progress=o.progress, tasks_total=o.tasks_total, tasks_done=o.tasks_done, predicted_finish=o.predicted_finish,
            at_risk=o.at_risk, overdue=o.overdue, blocked=o.blocked, unassigned=o.unassigned,
            late_milestones=sum(m.late for m in o.milestones),
            next_milestone=next((m for m in o.milestones if m.done < m.total), None),
            my_open=mine.get(project.id, 0),
        ))
    projects.sort(key=lambda p: (p.status != ProjectStatus.active, p.deadline or datetime.max.date(), p.name))

    now = datetime.now(UTC)
    names = dict(db.execute(
        select(Project.id, Project.name).join(ProjectMember, (ProjectMember.project_id == Project.id) & (ProjectMember.user_id == user.id))
    ).all())
    upcoming = db.scalars(
        select(Meeting)
        .where(Meeting.project_id.in_(names), Meeting.ends_at > now, Meeting.starts_at < now + timedelta(days=MEETING_DAYS))
        .order_by(Meeting.starts_at)
    ).all()
    email = (user.email or "").lower()
    upcoming = [m for m in upcoming if m.organizer_id == user.id or email in {e.lower() for e in m.attendee_emails}]
    organisers = dict(db.execute(select(User.id, User.name).where(User.id.in_({m.organizer_id for m in upcoming if m.organizer_id}))).all())
    meetings = [
        UpcomingMeeting(id=m.id, title=m.title, starts_at=m.starts_at, ends_at=m.ends_at, location=m.location, organizer_id=m.organizer_id,
                        organizer_name=organisers.get(m.organizer_id), attendee_emails=m.attendee_emails, provider=m.provider,
                        project_id=m.project_id, project_name=names[m.project_id])
        for m in upcoming
    ]
    return DashboardOut(projects=projects, meetings=meetings)
