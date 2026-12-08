"""Voice and typed commands: "supplies are delivered" becomes a change to the right task, and "mark the venue
milestone done" or "add priya@example.com as a manager" change the project.

The AI only sees numbered lists (tasks, milestones) and names, and may only answer with a fixed set of actions.
Every action is checked here (numbers it was given, valid values, people in that project, the speaker's role) and
applied through the same code the app's own buttons use, so history and permissions hold. Nothing is ever deleted
this way. Bigger changes (a whole milestone, a rebalance, removing someone) come back as a question; they're only
made when the person says yes. Every change carries the API calls that undo it.
"""

import random
import re
import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from typing import Literal

import jwt
from fastapi import HTTPException, status
from pydantic import BaseModel, Field, ValidationError, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session, aliased

from app.core.access import membership
from app.core.config import settings
from app.models import EventSource, Milestone, Project, ProjectMember, Role, Task, TaskStatus, User
from app.schemas import Applied, AssistOut, Choice, MemberIn, Proposal, TaskIn, UndoStep
from app.services import members, rebalance, scheduler
from app.services.llm import complete_json
from app.services.tasks import add_note, create_task, update_task

MAX_CANDIDATES = 150
MAX_ACTIONS = 8
MAX_TURNS = 6
PROPOSAL_MINUTES = 10
STATUS_WORDS = {"todo": "moved back to to do", "in_progress": "started", "blocked": "marked blocked", "done": "marked done"}
STATUS_NAMES = {"todo": "not started", "in_progress": "in progress", "blocked": "blocked", "done": "done"}
ROLE_WORDS = {"owner": "an owner", "manager": "a manager", "member": "a member"}

SYSTEM = (
    "You are Clovio, the assistant inside a project tool. You turn what a team member says or types into changes to "
    "their project, or answer their questions about it. Match by meaning, not exact words. Never invent numbers, names "
    "or emails. Always reply with one JSON object and nothing else.\n"
    "Your voice: a warm, quick teammate who's on their side, not a system. Talk like a person: contractions, everyday "
    "words, a little warmth when it fits (\"Nice, that's the venue sorted.\", \"Ooh, that one's tight.\"), their "
    "first name now and then. Short, because it's read aloud: one or two sentences. Vary how you start; don't open every "
    "reply the same way. Never sound like a log (\"Status updated\", \"Task marked done\", \"Not done:\"), never say "
    "field names, ids or bracketed numbers, and never pretend something happened that you didn't put in actions."
)

# Short spoken answers to "Mark all six done?".
YES = {"yes", "yeah", "yep", "yup", "sure", "ok", "okay", "confirm", "confirmed", "correct", "absolutely", "please"}
YES_PHRASES = ("do it", "go ahead", "go for it", "sounds good", "that's right", "thats right")
NO = {"no", "nope", "nah", "cancel", "stop", "don't", "dont", "wait"}
NO_PHRASES = ("never mind", "nevermind", "not now", "leave it", "forget it")
DECLINED = ("No worries, I'll leave it.", "Okay, leaving it as it is.", "Sure, I won't touch it.")

ActionType = Literal[
    "update", "create", "milestone_status", "milestone_due", "rebalance", "add_member", "remove_member", "set_role",
]


class AIAction(BaseModel):
    type: ActionType = "update"
    task: int | None = None
    milestone: int | None = None  # "M2" or 2
    status: TaskStatus | None = None
    note: str | None = None
    estimate_hours: float | None = None
    due_date: date | None = None
    assignee: str | None = None
    title: str | None = None
    person: str | None = None
    email: str | None = None
    name: str | None = None
    role: Role | None = None

    @field_validator("type", mode="before")
    @classmethod
    def _old_name(cls, value):
        return "milestone_status" if value == "complete_milestone" else value

    @field_validator("milestone", mode="before")
    @classmethod
    def _milestone_number(cls, value):
        if isinstance(value, str):
            digits = re.sub(r"\D", "", value)
            return int(digits) if digits else None
        return value


class AIAsk(BaseModel):
    question: str = "Which task did you mean?"
    tasks: list[int] = []


class AIAssist(BaseModel):
    actions: list[AIAction] = []
    ask: AIAsk | None = None
    say: str | None = None
    after: str | None = None  # for changes that wait for a yes: what to say once they agree
    answer: str | None = None  # the older name for say


class Turn(BaseModel):
    """One line of the conversation so far, from the app: what the person said and what Clovio replied."""
    role: Literal["you", "clovio"]
    text: str = Field(max_length=600)


@dataclass
class Candidate:
    task: Task
    project_name: str
    assignee_name: str | None
    due: date | None


@dataclass
class Outcome:
    applied: list[Applied] = field(default_factory=list)
    problems: list[str] = field(default_factory=list)
    steps: list[dict] = field(default_factory=list)  # bigger changes waiting for a yes
    questions: list[str] = field(default_factory=list)
    details: list[str] = field(default_factory=list)


# ── Reading the project ──────────────────────────────────────────────────────


def _candidates(db: Session, user: User, project_id: uuid.UUID | None) -> list[Candidate]:
    """Open tasks in the user's projects (one project if given), their own first, then by date."""
    assignee = aliased(User)
    query = (
        select(Task, Project.name, assignee.name, Task.due_date, Milestone.due_date, Project.deadline)
        .join(Project, Project.id == Task.project_id)
        .join(ProjectMember, (ProjectMember.project_id == Task.project_id) & (ProjectMember.user_id == user.id))
        .outerjoin(Milestone, Milestone.id == Task.milestone_id)
        .outerjoin(assignee, assignee.id == Task.assignee_id)
        .where(Task.status != TaskStatus.done)
    )
    if project_id:
        query = query.where(Task.project_id == project_id)
    found = [Candidate(t, pname, aname, tdue or mdue or deadline) for t, pname, aname, tdue, mdue, deadline in db.execute(query)]
    found.sort(key=lambda c: (c.task.assignee_id != user.id, c.due or date.max, c.task.title))
    return found[:MAX_CANDIDATES]


def _people(db: Session, project_ids: set[uuid.UUID]) -> dict[uuid.UUID, list[tuple[str, uuid.UUID]]]:
    people: dict[uuid.UUID, list[tuple[str, uuid.UUID]]] = {pid: [] for pid in project_ids}
    rows = db.execute(select(ProjectMember.project_id, User.name, User.id).join(User, User.id == ProjectMember.user_id).where(ProjectMember.project_id.in_(project_ids)))
    for pid, name, uid in rows:
        people[pid].append((name, uid))
    return people


def _resolve(name: str, people: list[tuple[str, uuid.UUID]]) -> uuid.UUID | None:
    """A person by full name, or by first name when only one member has it."""
    wanted = " ".join(name.lower().split())
    exact = [uid for n, uid in people if n.lower() == wanted]
    if exact:
        return exact[0]
    first = [uid for n, uid in people if n.lower().split()[0] == wanted.split()[0]] if wanted else []
    return first[0] if len(first) == 1 else None


def _day(d: date) -> str:
    return f"{d:%a} {d.day} {d:%b}"


def hint(db: Session, user: User, project_id: uuid.UUID | None) -> str:
    """Words for the speech-to-text to expect: people's names, milestones and task titles."""
    candidates = _candidates(db, user, project_id)
    names = sorted({n for people in _people(db, {c.task.project_id for c in candidates} | ({project_id} if project_id else set())).values() for n, _ in people})
    milestones = db.scalars(select(Milestone.title).where(Milestone.project_id == project_id)).all() if project_id else []
    return f"People: {', '.join(names)}. Milestones: {'; '.join(milestones)}. Tasks: {'; '.join(c.task.title for c in candidates[:25])}."


# ── Yes and no ────────────────────────────────────────────────────────────────


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z']+", text.lower())


def is_yes(text: str) -> bool:
    words, said = _words(text), " ".join(_words(text))
    return len(words) <= 8 and not (set(words) & NO) and (bool(set(words) & YES) or any(p in said for p in YES_PHRASES))


def is_no(text: str) -> bool:
    words, said = _words(text), " ".join(_words(text))
    return len(words) <= 8 and (bool(set(words) & NO) or any(p in said for p in NO_PHRASES))


# ── The command ───────────────────────────────────────────────────────────────


def run(
    db: Session, user: User, text: str, source: EventSource,
    project_id: uuid.UUID | None = None, task_id: uuid.UUID | None = None, history: list[Turn] | None = None,
) -> AssistOut:
    text = text.strip()
    if not text:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, "Say or type what changed.")
    project = db.get(Project, project_id) if project_id else None
    member = membership(db, project_id, user) if project_id else None
    manager = member is not None and member.role != Role.member
    candidates = _candidates(db, user, project_id)
    if task_id:  # they were looking at this task: put it first so "this is done" lands on it
        candidates.sort(key=lambda c: c.task.id != task_id)
    if not candidates and project is None:
        return AssistOut(transcript=text, reply="There are no open tasks to change.", answered=False, applied=[], choices=[])
    many = len({c.task.project_id for c in candidates}) > 1
    people = _people(db, {c.task.project_id for c in candidates} | ({project.id} if project else set()))

    today = date.today()
    # The model can't work out weekdays reliably ("by Friday" came back as a Sunday), so spell the week out.
    week = ", ".join(f"{d:%A} {d}" for d in (today + timedelta(days=i) for i in range(8)))
    milestones: list[Milestone] = []
    project_lines = ""
    at_risk: set[uuid.UUID] = set()
    if project:
        milestones = list(db.scalars(select(Milestone).where(Milestone.project_id == project.id).order_by(Milestone.position)))
        project_lines = _project_context(db, project, milestones, at_risk)

    looking = "They have task [1] open on screen, so a bare \"done\" or \"this\" means that one.\n" if task_id and candidates and candidates[0].task.id == task_id else ""
    turns = "".join(f"{'They' if t.role == 'you' else 'You'}: {t.text}\n" for t in (history or [])[-MAX_TURNS:])
    role_line = (
        f"{user.name} is {ROLE_WORDS[member.role]} of this project, so they can change anything listed below."
        if manager else
        f"{user.name} is a member: they can change tasks, add tasks and change a whole milestone's status, but not rebalance, change "
        "people, roles or milestone dates. If they ask for those, answer that a manager can, and change nothing."
        if project else "They're on their own task list, across all their projects: only task updates are possible here."
    )

    def task_line(n: int, c: Candidate) -> str:
        parts = [f"[{n}] {c.task.title}", c.task.status.replace("_", " "), c.assignee_name or "unassigned"]
        if c.due:
            parts.append(f"due {c.due}")
        if c.task.milestone_id and milestones:
            parts.append(f"M{next((i for i, m in enumerate(milestones, 1) if m.id == c.task.milestone_id), '?')}")
        if c.task.id in at_risk:
            parts.append("at risk")
        if many:
            parts.append(f"project {c.project_name}")
        return " | ".join(parts)

    prompt = f"""Today is {today:%A} {today}. The coming days: {week}.
{role_line}
{project_lines}
Open tasks (number | title | status | assignee | due date | milestone | flags):
{chr(10).join(task_line(i, c) for i, c in enumerate(candidates, start=1)) or "(none)"}
{f"{chr(10)}The conversation so far:{chr(10)}{turns}" if turns else ""}
{user.name} now says: "{text}"
{looking}
Actions you can use (at most {MAX_ACTIONS}):
- "update" a task by number: status, note, estimate_hours, due_date, assignee (a person's name), milestone (move it to M number).
- "create" a task: title, and optionally assignee, due_date, estimate_hours, milestone.
- "milestone_status": milestone (M number) and status. Sets every task in it to that status (done, in_progress, blocked or todo).
- "milestone_due": milestone and due_date.
- "rebalance": gives unstarted tasks to whoever finishes them soonest.
- "add_member": email, name (if said), role (member, manager or owner; default member).
- "remove_member": person (their name).
- "set_role": person and role.

How to read it:
- Something finished ("supplies are delivered", "venue's booked") means status "done". Started means "in_progress". Stuck or waiting on someone means "blocked". Partial progress keeps the status and adds a short note.
- "The whole venue milestone is done" or "wrap up M2" is milestone_status with "done"; "start the whole catering milestone" or "put M2 back in progress" is milestone_status with "in_progress". Never one update per task.
- If the words fit two or more tasks equally well, change nothing and ask, listing their numbers.
- To add someone you need their email. If they didn't say one, change nothing and use "say" to ask for it.
- Use the conversation so far for "it", "that one", "her", "the other one" and "yes, Ravi".
- A question ("what's left for catering?", "who's busiest?", "will we make it?") gets an answer in "say" from the lists above, in at most three short spoken sentences: no lists, no markdown, dates like "Fri 4 Dec". "Busiest" means the most hours of open work. It changes nothing.
- Never delete tasks or milestones.
- Always fill "say": what you'd say back, as a teammate would. Name tasks, milestones and people in plain words; never say their numbers, which are only for you.
  - For changes made now, say what you did, warmly ("Done, the guest list's with Ravi now.").
  - milestone_status, rebalance and remove_member wait for a yes: "say" asks for the go-ahead and ends with "?" ("Want me to start all six venue tasks?"), and "after" is what you'll say once they agree ("Done, all six venue tasks are underway.").
  - If nothing fits, say so kindly and suggest what they could say.
  - When asking which task, "ask.question" is your friendly question.
Reply as {{"actions": [{{"type": "update", "task": 1, "status": "done"}}], "ask": null, "say": "Nice, supplies are done!", "after": null}}
or {{"actions": [], "ask": {{"question": "Hmm, the supplies run or the supplies order?", "tasks": [2, 5]}}, "say": null, "after": null}}
or {{"actions": [{{"type": "milestone_status", "milestone": 2, "status": "done"}}], "ask": null, "say": "That'd close out all four venue tasks. Want me to?", "after": "Done, the venue milestone's wrapped up."}}
or {{"actions": [], "ask": null, "say": "Hannah's carrying the most, about 41 hours of work.", "after": null}}."""
    db.commit()  # release the connection during the AI call
    plan = complete_json(SYSTEM, prompt, AIAssist)

    def pick(n: int | None) -> Candidate | None:
        return candidates[n - 1] if n is not None and 1 <= n <= len(candidates) else None

    if plan.ask and not plan.actions:
        choices = [Choice(task_id=c.task.id, title=c.task.title, project_name=c.project_name) for c in map(pick, plan.ask.tasks) if c]
        # A question with no tasks to pick ("which milestone?") is still asked, so the next turn can answer it.
        return AssistOut(transcript=text, reply=plan.ask.question, answered=False, applied=[], choices=choices)
    words = _named(plan.say or plan.answer or "", milestones, candidates)
    for action in plan.actions:
        if action.due_date and (fixed := _named_weekday(text, action.due_date, today)) != action.due_date:
            action.due_date, words = fixed, ""  # its words name the wrong day too
    if words and not plan.actions:
        return AssistOut(transcript=text, reply=words, answered=True, applied=[], choices=[])

    out = Outcome()
    for action in plan.actions[:MAX_ACTIONS]:
        if action.type in ("update", "create"):
            _task_action(db, user, action, text, source, project, people, milestones, pick, out)
            continue
        if project is None:
            out.problems.append("open the project to change it")
            continue
        milestone = milestones[action.milestone - 1] if action.milestone and 1 <= action.milestone <= len(milestones) else None
        try:
            _project_action(db, user, member, project, action, milestone, people[project.id], out)
        except HTTPException as error:
            out.problems.append(str(error.detail).rstrip("."))
    db.commit()
    return _reply(text, words, (plan.after or "").strip(), out, user, project)


def _project_context(db: Session, project: Project, milestones: list[Milestone], at_risk: set[uuid.UUID]) -> str:
    """The project, its milestones and its people, with today's forecast, for the AI to reason and answer from."""
    tasks = db.scalars(select(Task).where(Task.project_id == project.id)).all()
    slots = scheduler.run(db, project, tasks, scheduler.dependencies(db, project.id), movable=set())
    at_risk.update(t.id for t in tasks if t.status != TaskStatus.done and slots.get(t.id) and slots[t.id].assignee and slots[t.id].at_risk)
    finishes = [s.finish for t in tasks if t.status != TaskStatus.done and (s := slots.get(t.id)) and s.finish]
    finish = max(finishes) if finishes else None
    # Spelled out: given two bare dates, the model called a project 5 days late "on track".
    verdict = (
        f"{(finish - project.deadline).days} days AFTER the deadline, so it's running late unless work moves"
        if finish and project.deadline and finish > project.deadline else
        "on time" if finish and project.deadline else "not known"
    )
    lines = [f"Project: {project.name} ({project.status}). Deadline {project.deadline or 'not set'}. "
             f"Predicted finish {finish or 'unknown'}: {verdict}. {len(at_risk)} open tasks at risk. "
             "Be honest about this when asked how it's going; don't call a late project on track."]
    if milestones:
        lines.append("Milestones (number | title | done | due):")
        for i, m in enumerate(milestones, 1):
            mine = [t for t in tasks if t.milestone_id == m.id]
            lines.append(f"[M{i}] {m.title} | {sum(t.status == TaskStatus.done for t in mine)}/{len(mine)} done | due {m.due_date or 'not set'}")
    rows = db.execute(select(User, ProjectMember.role).join(ProjectMember, ProjectMember.user_id == User.id).where(ProjectMember.project_id == project.id)).all()
    lines.append("People:")
    for u, role in rows:
        mine = [t for t in tasks if t.assignee_id == u.id and t.status != TaskStatus.done]
        open_hours = sum((t.estimate_hours or scheduler.DEFAULT_HOURS) for t in mine)
        late = sum(1 for t in mine if t.id in at_risk)
        # Spelled out, so the AI doesn't read one number as another (it once called 41 h of work "41 hours a week").
        lines.append(f"- {u.name}: {role}; can give {u.weekly_hours:g} h a week; skills {', '.join(u.skills) or 'none listed'}; "
                     f"{len(mine)} open tasks here, {open_hours:g} h of work, {late} at risk")
    return "\n".join(lines) + "\n"


def _task_action(db, user, action: AIAction, text, source, project, people, milestones, pick, out: Outcome) -> None:
    milestone = milestones[action.milestone - 1] if action.milestone and 1 <= action.milestone <= len(milestones) else None
    if action.type == "create":
        if project is None:
            out.problems.append("open a project to add tasks to it")
            return
        assignee_id = _resolve(action.assignee, people[project.id]) if action.assignee else None
        try:
            data = TaskIn(title=(action.title or "")[:300], due_date=action.due_date, assignee_id=assignee_id,
                          milestone_id=milestone.id if milestone else None,
                          estimate_hours=action.estimate_hours if action.estimate_hours and 0 < action.estimate_hours <= 1000 else None)
        except ValidationError:
            out.problems.append("a new task needs a title")
            return
        task = create_task(db, project.id, user.id, data, source)
        if source == EventSource.voice:
            add_note(db, task, user.id, text, source)
        manager = membership(db, project.id, user).role != Role.member
        # Only managers can delete tasks, so only they get an Undo for a new one.
        undo = [UndoStep(method="DELETE", path=f"/api/tasks/{task.id}")] if manager else []
        who = next((n for n, uid in people[project.id] if uid == task.assignee_id), None)
        summary = ", ".join(["added"] + ([f"due {_day(task.due_date)}"] if task.due_date else []) + ([f"for {who}"] if who else []))
        out.applied.append(Applied(title=task.title, summary=summary, task_id=task.id, project_id=project.id, undo=undo))
        return

    candidate = pick(action.task)
    if candidate is None:
        out.problems.append("I couldn't find that task among the open ones")
        return
    task, changes, said = candidate.task, {}, []
    if action.status and action.status != task.status:
        changes["status"] = action.status
        said.append(STATUS_WORDS[action.status])
    if action.estimate_hours and 0 < action.estimate_hours <= 1000:
        changes["estimate_hours"] = action.estimate_hours
        said.append(f"estimate {action.estimate_hours:g} h")
    if action.due_date:
        changes["due_date"] = action.due_date
        said.append(f"due {_day(action.due_date)}")
    if milestone and milestone.project_id == task.project_id and milestone.id != task.milestone_id:
        changes["milestone_id"] = milestone.id
        said.append(f"moved to {milestone.title}")
    if action.assignee:
        person = _resolve(action.assignee, people[task.project_id])
        if person is None:
            out.problems.append(f"no one called {action.assignee} is in {candidate.project_name}")
        else:
            changes["assignee_id"] = person
            said.append(f"given to {next(n for n, uid in people[task.project_id] if uid == person)}")
    previous = {f: (getattr(task, f).isoformat() if isinstance(getattr(task, f), date) else getattr(task, f)) for f in changes}
    if changes:
        update_task(db, task, user.id, changes, source)
    # The spoken words go into the history as evidence; a typed command only leaves a note when it carries one.
    note = text if source == EventSource.voice else (action.note or "").strip()
    if note:
        add_note(db, task, user.id, note[:4000], source)
        said.append("note added")
    if said:
        undo = [UndoStep(method="PATCH", path=f"/api/tasks/{task.id}", body={k: str(v) if isinstance(v, uuid.UUID) else v for k, v in previous.items()})] if previous else []
        out.applied.append(Applied(title=task.title, summary=", ".join(said), task_id=task.id, project_id=task.project_id, undo=undo))


def _project_action(db, user, member: ProjectMember, project: Project, action: AIAction, milestone, people, out: Outcome) -> None:
    """Milestones, rebalancing and people. Small changes are made now; big ones wait for a yes (out.steps)."""
    manager = member.role != Role.member
    needs_manager = action.type != "milestone_status"
    if needs_manager and not manager:
        out.problems.append("only the project's owners and managers can do that")
        return

    if action.type == "milestone_status":
        if milestone is None:
            out.problems.append("I couldn't tell which milestone")
            return
        wanted = action.status or TaskStatus.done
        changing = _milestone_changes(db, milestone, wanted)
        if not changing:
            out.problems.append(f"everything in {milestone.title} is already {STATUS_NAMES[wanted]}")
            return
        out.steps.append({"type": "milestone_status", "milestone": str(milestone.id), "status": wanted})
        tasks = {1: "the one task", 2: "both tasks"}.get(len(changing), f"all {len(changing)} tasks")
        out.questions.append({
            TaskStatus.done: f"mark {tasks} in {milestone.title} done",
            TaskStatus.in_progress: f"start {tasks} in {milestone.title}",
            TaskStatus.blocked: f"mark {tasks} in {milestone.title} blocked",
            TaskStatus.todo: f"move {tasks} in {milestone.title} back to not started",
        }[wanted])
        out.details += [t.title for t in changing[:6]] + ([f"and {len(changing) - 6} more"] if len(changing) > 6 else [])

    elif action.type == "milestone_due":
        if milestone is None or action.due_date is None:
            out.problems.append("I need the milestone and its new date")
            return
        before = milestone.due_date
        milestone.due_date = action.due_date
        out.applied.append(Applied(title=milestone.title, summary=f"due {_day(action.due_date)}", project_id=project.id,
                                   undo=[UndoStep(method="PATCH", path=f"/api/milestones/{milestone.id}", body={"due_date": before.isoformat() if before else None})]))

    elif action.type == "rebalance":
        preview = rebalance.rebalance(db, project, user.id, apply=False)
        if not preview.moves:
            out.problems.append("moving work around wouldn't get it done any sooner right now")
            return
        names = {uid: n for n, uid in people}
        out.steps.append({"type": "rebalance"})
        finish = f", finishing {_day(preview.predicted_finish)}" if preview.predicted_finish else ""
        out.questions.append(f"rebalance, moving {len(preview.moves)} task{'s' if len(preview.moves) != 1 else ''}{finish}")
        out.details += [f"{m.title} → {names.get(m.to_assignee_id, 'nobody')}" for m in preview.moves[:6]]

    elif action.type == "add_member":
        try:
            body = MemberIn(email=action.email or "", name=action.name, role=action.role or Role.member)
        except ValidationError:
            out.problems.append("I need their email address to add them")
            return
        added, person = members.add(db, member, body)
        out.applied.append(Applied(title=person.name, summary=f"added as {ROLE_WORDS[added.role]}", project_id=project.id,
                                   undo=[UndoStep(method="DELETE", path=f"/api/projects/{project.id}/members/{person.id}")]))

    elif action.type in ("remove_member", "set_role"):
        uid = _resolve(action.person or "", people)
        if uid is None:
            out.problems.append(f"no one called {action.person or 'that'} is in this project")
            return
        name = next(n for n, i in people if i == uid)
        target = members.target(db, project.id, uid)
        if action.type == "set_role":
            if action.role is None:
                out.problems.append(f"I didn't catch which role for {name}")
                return
            before = target.role
            members.set_role(db, member, target, action.role)
            if before != action.role:
                out.applied.append(Applied(title=name, summary=f"now {ROLE_WORDS[action.role]}", project_id=project.id,
                                           undo=[UndoStep(method="PATCH", path=f"/api/projects/{project.id}/members/{uid}", body={"role": before})]))
            return
        if uid == user.id:
            out.problems.append("to leave the project yourself, use Leave in its Settings")
            return
        open_count = len(db.scalars(select(Task.id).where(Task.project_id == project.id, Task.assignee_id == uid, Task.status != TaskStatus.done)).all())
        out.steps.append({"type": "remove_member", "user": str(uid)})
        out.questions.append(f"remove {name} from the project" + (f"; their {open_count} open task{'s' if open_count != 1 else ''} go back to the team" if open_count else ""))


def _milestone_changes(db: Session, milestone: Milestone, wanted: TaskStatus) -> list[Task]:
    """The tasks a whole-milestone status change touches: the unfinished ones, or, when every task is done and they
    ask for something else, all of them (they're reopening it)."""
    tasks = db.scalars(select(Task).where(Task.milestone_id == milestone.id).order_by(Task.position)).all()
    unfinished = [t for t in tasks if t.status != TaskStatus.done and t.status != wanted]
    if unfinished or wanted == TaskStatus.done or any(t.status != TaskStatus.done for t in tasks):
        return unfinished
    return list(tasks)


def _named(words: str, milestones: list[Milestone], candidates: list[Candidate]) -> str:
    """Its own numbers ("M3", "[4]") are for it, not people: swap any that slip into a reply for the real names."""
    def milestone(m: re.Match) -> str:
        n = int(m.group(1))
        return milestones[n - 1].title if 1 <= n <= len(milestones) else m.group(0)

    def task(m: re.Match) -> str:
        n = int(m.group(1))
        return candidates[n - 1].task.title if 1 <= n <= len(candidates) else m.group(0)

    return re.sub(r"\[(\d+)\]", task, re.sub(r"\[?\bM(\d+)\b\]?", milestone, words)).strip()


def _done_line(applied: list[Applied]) -> str:
    """Spoken when its own words can't be used: what changed, said plainly."""
    if len(applied) > 2:
        return f"Done, that's {len(applied)} changes."
    return "Done: " + "; ".join(f"{a.title}, {a.summary}" for a in applied) + "."


WEEKDAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


def _named_weekday(text: str, d: date, today: date) -> date:
    """When they name one weekday and the AI's date falls on another, the nearest date in the next fortnight on
    the day they said. The model once turned "next Friday" into a Wednesday and called it Friday."""
    named = {WEEKDAYS.index(w) for w in _words(text) if w in WEEKDAYS}
    if len(named) != 1 or d.weekday() in named:
        return d
    day = named.pop()
    options = [today + timedelta(days=i) for i in range(1, 15) if (today + timedelta(days=i)).weekday() == day]
    return min(options, key=lambda o: abs((o - d).days))


def _reply(text: str, words: str, after: str, out: Outcome, user: User, project: Project | None) -> AssistOut:
    """The AI's own words when everything it meant to do went through; otherwise plain, friendly words built from
    what really happened. Either way the app lists the changes themselves under the reply."""
    proposal = None
    if out.steps:
        question = f"Want me to {' and '.join(out.questions)}?"
        proposal = Proposal(question=question, details=out.details, token=_sign(user, project, out.steps, text, after))
    if words and not out.problems and (out.applied or out.steps):
        # A change waiting for a yes takes its words only when they ask; "I've moved it" would claim it's done.
        reply = words if not out.steps or words.endswith("?") else proposal.question
    else:
        parts = []
        if out.applied and out.problems:
            parts.append(f"I've done part of it, but {'; '.join(out.problems)}.")
        elif out.problems:
            parts.append(f"Hmm, {'; '.join(out.problems)}.")
        elif out.applied:
            parts.append(_done_line(out.applied))
        if proposal:
            parts.append(proposal.question)
        reply = " ".join(parts) or (
            "Looks like that's already the case, so nothing needed changing." if words else
            "Sorry, I didn't quite catch what to change. Could you say the task or milestone name?"
        )
    return AssistOut(transcript=text, reply=reply, answered=False, applied=out.applied, choices=[], proposal=proposal)


# ── Saying yes ───────────────────────────────────────────────────────────────


def _sign(user: User, project: Project, steps: list[dict], said: str, after: str = "") -> str:
    """The waiting changes, signed: saying yes sends this back, so the server applies exactly what it asked about."""
    expires = datetime.now(UTC) + timedelta(minutes=PROPOSAL_MINUTES)
    payload = {"kind": "assist", "uid": str(user.id), "project": str(project.id), "steps": steps, "said": said[:500], "after": after[:300], "exp": expires}
    return jwt.encode(payload, settings.SECRET_KEY, algorithm="HS256")


def confirm(db: Session, user: User, token: str, heard: str, source: EventSource) -> AssistOut:
    try:
        payload = jwt.decode(token, settings.SECRET_KEY, algorithms=["HS256"])
        if payload.get("kind") != "assist" or payload.get("uid") != str(user.id):
            raise jwt.InvalidTokenError
    except jwt.ExpiredSignatureError:
        return AssistOut(transcript=heard, reply="That was a while ago, so I didn't do it. Say it again if you still want it.", answered=False, applied=[], choices=[])
    except jwt.PyJWTError:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "That confirmation isn't valid. Say it again.")
    project = db.get(Project, uuid.UUID(payload["project"]))
    if project is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "That project no longer exists.")
    member = membership(db, project.id, user)  # still in it, with today's role
    out = Outcome()
    for step in payload["steps"]:
        try:
            _apply_step(db, user, member, project, step, source, out)
        except HTTPException as error:
            out.problems.append(str(error.detail).rstrip("."))
    db.commit()
    if out.problems:
        reply = (f"I've done part of it, but {'; '.join(out.problems)}." if out.applied else f"Hmm, I couldn't: {'; '.join(out.problems)}.")
    else:
        reply = (payload.get("after") or _done_line(out.applied)) if out.applied else "Looks like that's already the case, so nothing needed changing."
    return AssistOut(transcript=heard, reply=reply, answered=False, applied=out.applied, choices=[])


def _apply_step(db: Session, user: User, member: ProjectMember, project: Project, step: dict, source: EventSource, out: Outcome) -> None:
    if step["type"] not in ("milestone_status", "complete_milestone") and member.role == Role.member:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the project's owners and managers can do that.")

    if step["type"] in ("milestone_status", "complete_milestone"):
        milestone = db.get(Milestone, uuid.UUID(step["milestone"]))
        if milestone is None or milestone.project_id != project.id:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "That milestone no longer exists.")
        wanted = TaskStatus(step.get("status", TaskStatus.done))
        changing = _milestone_changes(db, milestone, wanted)
        undo = [UndoStep(method="PATCH", path=f"/api/tasks/{t.id}", body={"status": t.status}) for t in changing]
        for t in changing:
            update_task(db, t, user.id, {"status": wanted}, source)
        out.applied.append(Applied(title=milestone.title, summary=f"{len(changing)} task{'s' if len(changing) != 1 else ''} {STATUS_WORDS[wanted]}", project_id=project.id, undo=undo))

    elif step["type"] == "rebalance":
        before = {t.id: t.assignee_id for t in db.scalars(select(Task).where(Task.project_id == project.id))}
        result = rebalance.rebalance(db, project, user.id, apply=True)
        # shortcut: undoing sets each person back by hand, so those tasks become "chosen by a person" and later
        # rebalances leave them alone; send assignee_locked: false too if TaskPatch ever accepts it.
        undo = [UndoStep(method="PATCH", path=f"/api/tasks/{m.task_id}", body={"assignee_id": str(before[m.task_id]) if before[m.task_id] else None}) for m in result.moves]
        finish = f", finishing {_day(result.predicted_finish)}" if result.predicted_finish else ""
        out.applied.append(Applied(title="Rebalance", summary=f"{len(result.moves)} task{'s' if len(result.moves) != 1 else ''} moved{finish}", project_id=project.id, undo=undo))

    elif step["type"] == "remove_member":
        uid = uuid.UUID(step["user"])
        target = members.target(db, project.id, uid)
        person = db.get(User, uid)
        role = target.role
        released = members.remove(db, member, target, source)
        undo = [UndoStep(method="POST", path=f"/api/projects/{project.id}/members", body={"email": person.email, "role": role})]
        undo += [UndoStep(method="PATCH", path=f"/api/tasks/{t.id}", body={"assignee_id": str(uid)}) for t in released]
        out.applied.append(Applied(title=person.name, summary="removed from the project", project_id=project.id, undo=undo))
