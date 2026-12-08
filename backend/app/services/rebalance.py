"""Rebalance: rerun the scheduler on unstarted tasks nobody assigned by hand, to preview or apply who does what.
The Rebalance button and voice commands both come here."""

from dataclasses import dataclass
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import EventSource, Project, Task
from app.schemas import Move
from app.services import scheduler
from app.services.tasks import update_task


@dataclass
class Result:
    moves: list[Move]  # only tasks whose person changes
    predicted_finish: date | None
    at_risk: int


def _summary(slots: dict) -> tuple[date | None, int]:
    finishes = [s.finish for s in slots.values() if s.assignee and s.finish]
    return (max(finishes) if finishes else None), sum(1 for s in slots.values() if s.assignee and s.at_risk)


def rebalance(db: Session, project: Project, actor_id, apply: bool) -> Result:
    tasks = db.scalars(select(Task).where(Task.project_id == project.id)).all()
    movable = scheduler.movable_ids(tasks)
    deps = scheduler.dependencies(db, project.id)
    now = scheduler.run(db, project, tasks, deps, set())
    slots = scheduler.run(db, project, tasks, deps, movable)
    moves = [
        Move(task_id=t.id, title=t.title, from_assignee_id=t.assignee_id, to_assignee_id=slots[t.id].assignee,
             note=slots[t.id].note, finish=slots[t.id].finish, at_risk=slots[t.id].at_risk)
        for t in tasks if t.id in movable and slots[t.id].assignee != t.assignee_id
    ]
    # The scheduler gives each task to whoever finishes *it* soonest, one at a time, so the plan as a whole can come
    # out later than today's (seen with people busy in another project: 20 Jan became 27 Jan). Offer moves only when
    # they finish sooner or leave fewer tasks at risk, and make neither worse; work nobody has is always handed out.
    (finish_now, risk_now), (finish_after, risk_after) = _summary(now), _summary(slots)
    later = bool(finish_now and finish_after and finish_after > finish_now)
    sooner = bool(finish_now and finish_after and finish_after < finish_now)
    helps = (sooner or risk_after < risk_now) and not later and risk_after <= risk_now
    if moves and not helps and not any(m.from_assignee_id is None for m in moves):
        return Result([], finish_now, risk_now)
    if apply:
        for t in tasks:
            if t.id in movable:
                update_task(db, t, actor_id, {"assignee_id": slots[t.id].assignee, "assignment_note": slots[t.id].reason}, EventSource.ai)
    return Result(moves, finish_after, risk_after)
