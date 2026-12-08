"""Whether someone wants a notification: not if they turned that kind off (Settings) or muted the project."""

import uuid

from sqlalchemy.orm import Session

from app.models import ProjectMember, User


def wants(db: Session, user_id: uuid.UUID, project_id: uuid.UUID, kind: str) -> bool:
    user = db.get(User, user_id)
    member = db.get(ProjectMember, (project_id, user_id))
    return user is not None and kind not in user.notify_off and not (member is not None and member.muted)
