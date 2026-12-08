"""Who does what, and when it will be done. The AI writes the plan; this assigns it.

`plan()` is pure and deterministic (same input, same answer), so it's cheap to run on every read and easy to test.
The functions under it load its input from the database.
"""

import functools
import heapq
import math
import re
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import ConnectedAccount, Milestone, Project, ProjectMember, Task, TaskDependency, TaskStatus, User
from app.services import calendars

DEFAULT_HOURS = 1.0  # a task with no estimate still takes some time
HORIZON_DAYS = 365
DAILY_CAP = 8.0  # nobody works more than this in one day, however many hours a week they give


@dataclass(frozen=True)
class Person:
    id: uuid.UUID
    name: str
    skills: frozenset[str]
    weekly_hours: float
    booked: float = 0.0  # open hours already assigned in other projects, worked first
    busy: tuple[float, ...] = ()  # calendar hours taken in each working day, from today; unknown days count as free
    work_days: frozenset[int] = frozenset(range(7))  # weekdays they work, 0 = Monday
    day_hours: float = DAILY_CAP  # the length of their working day, which their calendar's busy time comes out of


@dataclass(frozen=True)
class Job:
    id: uuid.UUID
    hours: float
    due: date | None
    skills: frozenset[str]
    depends_on: frozenset[uuid.UUID]
    assignee: uuid.UUID | None
    movable: bool  # the scheduler may choose the person


@dataclass(frozen=True)
class Slot:
    assignee: uuid.UUID | None
    finish: date | None  # None: no person, or it doesn't fit within the horizon
    at_risk: bool
    note: str  # the reason with its dates, for the rebalance preview
    start: date | None = None  # the first day work on it is planned
    reason: str = ""  # just why this person (stored on the task; dates there would go stale as the forecast moves)


def _fmt(day: date) -> str:
    return f"{day:%a} {day.day} {day:%b}"


def _join(words) -> str:
    return ", ".join(sorted(words))


class _Time:
    """One person's free hours: their weekly hours to spend in each 7-day block from today, only on the days they
    work, at most DAILY_CAP a day and no more than their working day less what their calendar has booked. A budget,
    not an even spread: 10 hours a week can all go on Monday, unless Monday is full of meetings."""

    def __init__(self, person: Person, horizon: int, first_weekday: int = 0):
        busy, weekly = person.busy, person.weekly_hours

        def free(i: int) -> float:
            if (first_weekday + i) % 7 not in person.work_days:
                return 0.0
            taken = busy[i] if i < len(busy) else 0.0
            return max(0.0, min(DAILY_CAP, weekly, person.day_hours - taken))

        self.day = [free(i) for i in range(horizon)]
        self.week = [weekly] * (horizon // 7 + 1)

    def fill(self, start: int, hours: float) -> tuple[int | None, list[tuple[int, float]]]:
        """The day index work started on `start` is done (None if it doesn't fit), and the hours it uses per day."""
        if hours <= 0:
            return start, []
        takes, left = [], hours
        spent = defaultdict(float)  # this job's hours per week so far, so a week's budget isn't spent twice
        for i in range(start, len(self.day)):
            free = min(self.day[i], self.week[i // 7] - spent[i // 7])
            if free > 1e-9:
                used = min(free, left)
                takes.append((i, used))
                spent[i // 7] += used
                left -= used
                if left <= 1e-9:
                    return i, takes
        return None, takes

    def book(self, takes: list[tuple[int, float]]) -> None:
        for i, used in takes:
            self.day[i] -= used
            self.week[i // 7] -= used


def _order(jobs: list[Job]) -> list[Job]:
    """Prerequisites first; otherwise the earliest due date, then the biggest job."""
    index = {job.id: i for i, job in enumerate(jobs)}
    by_id = {job.id: job for job in jobs}
    waiting = {job.id: {d for d in job.depends_on if d in by_id} for job in jobs}
    dependents = defaultdict(list)
    for job in jobs:
        for d in waiting[job.id]:
            dependents[d].append(job.id)

    def key(job: Job):
        return (job.due or date.max, -job.hours, index[job.id])

    ready = [(key(job), job.id) for job in jobs if not waiting[job.id]]
    heapq.heapify(ready)
    order: list[Job] = []
    while ready:
        _, job_id = heapq.heappop(ready)
        order.append(by_id[job_id])
        for other in dependents[job_id]:
            waiting[other].discard(job_id)
            if not waiting[other]:
                heapq.heappush(ready, (key(by_id[other]), other))
    # The write path refuses loops, but a job caught in one is still scheduled rather than dropped.
    placed = {job.id for job in order}
    return order + sorted((job for job in jobs if job.id not in placed), key=key)


FILLER = frozenset({"a", "an", "and", "or", "of", "the", "for", "to", "in", "on", "with", "at", "by"})


@functools.cache
def _words(skill: str) -> frozenset[str]:
    return frozenset(w for w in re.split(r"[^a-z0-9+#]+", skill.lower()) if w and w not in FILLER)


def _related(need: str, has: str) -> bool:
    """Whether a skill someone lists covers one a task needs: the same skill, or all of one's words are in the other.
    So "design" covers "event design" and "catering" covers "catering management", but matching is by whole
    words: "av" isn't in "travel", "pr" isn't in "procurement", and sharing "and" or only "event" isn't enough."""
    if need == has:
        return True
    a, b = _words(need), _words(has)
    return bool(a and b) and (a <= b or b <= a)


def plan(jobs: list[Job], people: list[Person], today: date, horizon_days: int = HORIZON_DAYS) -> dict[uuid.UUID, Slot]:
    """Assign movable jobs and forecast every job's finish.

    For a movable job the candidates are the people with the best skill match; if none of them can make the due
    date, someone with a weaker match who can is preferred. Among equals, whoever finishes first gets it.
    """
    time = {person.id: _Time(person, horizon_days, today.weekday()) for person in people}
    for person in people:
        time[person.id].book(time[person.id].fill(0, person.booked)[1])
    booked = {person.id: person.booked for person in people}
    by_id = {person.id: person for person in people}
    finished_on: dict[uuid.UUID, int] = {}
    slots: dict[uuid.UUID, Slot] = {}

    for job in _order(jobs):
        start = max((finished_on[d] for d in job.depends_on if d in finished_on), default=0)

        def matched_skills(person: Person) -> set[str]:
            """The person's skills that cover something this job needs."""
            return {s for s in person.skills if any(_related(need, s) for need in job.skills)}

        def score(person: Person) -> float:
            covered = sum(any(_related(need, s) for s in person.skills) for need in job.skills)
            return covered / len(job.skills) if job.skills else 1.0

        if job.movable and people:
            best = max(score(p) for p in people)
            pool = [p for p in people if score(p) > 0] if best > 0 else people
            options = []
            for person in pool:
                end, takes = time[person.id].fill(start, job.hours)
                late = end is None or (job.due is not None and today + timedelta(days=end) > job.due)
                rank = (late, -score(person), end if end is not None else math.inf, booked[person.id], person.name, str(person.id))
                options.append((rank, person, end, takes))
            _, person, end, takes = min(options, key=lambda option: option[0])
        else:
            person = by_id.get(job.assignee) if job.assignee else None
            if person is None:
                note = "Unassigned" if job.assignee is None else "Assigned to someone who's no longer in the project"
                slots[job.id] = Slot(job.assignee, None, False, note)
                continue
            end, takes = time[person.id].fill(start, job.hours)

        time[person.id].book(takes)
        booked[person.id] += job.hours
        finished_on[job.id] = end if end is not None else horizon_days
        finish = today + timedelta(days=end) if end is not None else None
        at_risk = finish is None or (job.due is not None and finish > job.due)

        if job.movable:
            if job.skills and best == 0:
                why = f"No one lists {_join(job.skills)}; {person.name} can finish it soonest"
            elif job.skills:
                why = f"Has {_join(matched_skills(person))}"
                if score(person) < best:
                    why += " (closer matches can't make the due date)"
            else:
                why = "Free soonest"
        else:
            why = "Assigned"
        note = f"{why} · finishes {_fmt(finish)}" if finish else f"{why} · doesn't fit in the next {horizon_days} days"
        if finish and at_risk:
            note += f" · at risk: due {_fmt(job.due)}"
        slots[job.id] = Slot(person.id, finish, at_risk, note, today + timedelta(days=takes[0][0]) if takes else None, why)
    return slots


def free_hours(person: Person, days: int, today: date | None = None) -> float:
    """Hours a person can still give over the next `days` days (today included), after their other projects."""
    time = _Time(person, max(days, 0), (today or date.today()).weekday())
    time.book(time.fill(0, person.booked)[1])
    return sum(used for _, used in time.fill(0, math.inf)[1])


# ── Loading the input from the database ─────────────────────────────────────


def people(db: Session, project_id: uuid.UUID) -> list[Person]:
    users = db.scalars(select(User).join(ProjectMember, ProjectMember.user_id == User.id).where(ProjectMember.project_id == project_id)).all()
    elsewhere = dict(
        db.execute(
            select(Task.assignee_id, func.sum(func.coalesce(Task.estimate_hours, DEFAULT_HOURS)))
            .where(Task.assignee_id.in_([u.id for u in users]), Task.project_id != project_id, Task.status != TaskStatus.done)
            .group_by(Task.assignee_id)
        ).all()
    )
    today = date.today()
    # One query for who has a calendar, so people without one cost nothing (each lookup is a round trip to the database).
    connected = set(
        db.scalars(
            select(ConnectedAccount.user_id).where(
                ConnectedAccount.user_id.in_([u.id for u in users]), ConnectedAccount.needs_reconnect.is_(False), ConnectedAccount.refresh_token.is_not(None)
            )
        )
    )
    out = []
    for u in users:
        times = calendars.busy(db, u) if u.id in connected else None  # None: every day counts as free
        busy = calendars.busy_hours_by_day(times, u.timezone, today, u.work_start, u.work_end) if times else ()
        out.append(Person(u.id, u.name, frozenset(u.skills), u.weekly_hours, float(elsewhere.get(u.id) or 0), busy,
                          frozenset(u.work_days), (u.work_end - u.work_start) / 60))
    return out


def dependencies(db: Session, project_id: uuid.UUID) -> dict[uuid.UUID, list[uuid.UUID]]:
    deps: dict[uuid.UUID, list[uuid.UUID]] = defaultdict(list)
    rows = db.execute(
        select(TaskDependency.task_id, TaskDependency.depends_on_id)
        .join(Task, Task.id == TaskDependency.task_id)
        .where(Task.project_id == project_id)
    )
    for task_id, depends_on_id in rows:
        deps[task_id].append(depends_on_id)
    return deps


def run(db: Session, project: Project, tasks: list[Task], deps: dict, movable: set[uuid.UUID]) -> dict[uuid.UUID, Slot]:
    """Plan the project's open tasks. Due dates fall back to the milestone's, then the project deadline."""
    milestone_due = dict(db.execute(select(Milestone.id, Milestone.due_date).where(Milestone.project_id == project.id)).all())
    jobs = [
        Job(
            id=t.id,
            hours=t.estimate_hours or DEFAULT_HOURS,
            due=t.due_date or milestone_due.get(t.milestone_id) or project.deadline,
            skills=frozenset(t.required_skills),
            depends_on=frozenset(deps.get(t.id, ())),
            assignee=t.assignee_id,
            movable=t.id in movable,
        )
        for t in tasks
        if t.status != TaskStatus.done
    ]
    return plan(jobs, people(db, project.id), date.today())


def movable_ids(tasks: list[Task]) -> set[uuid.UUID]:
    """What a rebalance may move: tasks nobody has started and nobody assigned by hand."""
    return {t.id for t in tasks if t.status == TaskStatus.todo and not t.assignee_locked}
