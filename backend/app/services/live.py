"""Live updates. After a write commits, the people who can see it get a small event saying what to reload
("project X", "chat Y", "your notifications"), so their open pages refresh at once instead of at their next poll.

An event names what changed, never the data: the browser reloads it through the normal routes and access checks.

Events are found in one place, by watching what each database flush writes, so every write path (the task
service, chat, plans, members, meetings) is covered without code of its own. Recipients are resolved inside the
transaction, and the events go out only after commit; a rollback drops them.

shortcut: subscribers live in this process's memory, so events only reach browsers connected to the same process.
That suits one always-on server. On several processes or serverless functions, set LIVE_UPDATES=false and the web
app keeps polling; Postgres LISTEN/NOTIFY would be the upgrade.
"""

import asyncio
import json
import threading
import uuid
from collections import defaultdict

from sqlalchemy import event, select
from sqlalchemy.orm import Session, sessionmaker

from app.models import (
    Conversation,
    ConversationKind,
    ConversationMember,
    Meeting,
    Message,
    Milestone,
    Notification,
    Project,
    ProjectMember,
    Task,
    TaskDependency,
    TaskEvent,
)

# Anything in a project that someone could be looking at: a change to one reloads that project's pages.
PROJECT_PARTS = (ProjectMember, Milestone, Task, TaskEvent, Meeting)

Events = dict[uuid.UUID, set[str]]  # user id -> encoded events

_subscribers: dict[uuid.UUID, set[tuple[asyncio.AbstractEventLoop, asyncio.Queue]]] = defaultdict(set)
_lock = threading.Lock()


def _event(kind: str, id: uuid.UUID | None = None) -> str:
    return json.dumps({"t": kind, "id": str(id)} if id else {"t": kind})


# ── Subscribers (the open /api/live streams) ────────────────────────────────


def subscribe(user_id: uuid.UUID) -> asyncio.Queue:
    queue: asyncio.Queue = asyncio.Queue(maxsize=100)
    with _lock:
        _subscribers[user_id].add((asyncio.get_running_loop(), queue))
    return queue


def unsubscribe(user_id: uuid.UUID, queue: asyncio.Queue) -> None:
    with _lock:
        _subscribers[user_id] = {s for s in _subscribers[user_id] if s[1] is not queue}
        if not _subscribers[user_id]:
            del _subscribers[user_id]


def subscriber_count() -> int:
    with _lock:
        return sum(len(s) for s in _subscribers.values())


def _offer(queue: asyncio.Queue, item: str) -> None:
    try:
        queue.put_nowait(item)
    except asyncio.QueueFull:
        pass  # a stalled browser misses it; its slow poll and next reconnect catch up


def publish(events: Events) -> None:
    """Hand events to the streams. Safe from any thread: writes run in FastAPI's thread pool, streams on the loop."""
    with _lock:
        targets = [(subs, events[user]) for user in events if (subs := list(_subscribers.get(user, ())))]
    for subs, items in targets:
        for loop, queue in subs:
            for item in items:
                try:
                    loop.call_soon_threadsafe(_offer, queue, item)
                except RuntimeError:
                    pass  # that stream's loop has closed


# ── Finding what a transaction changed ──────────────────────────────────────


def _changed(session: Session, events: Events) -> None:
    projects: set[uuid.UUID] = set()
    chats: set[uuid.UUID] = set()
    dependency_tasks: set[uuid.UUID] = set()
    modified = [obj for obj in session.dirty if session.is_modified(obj)]
    for obj in [*session.new, *session.deleted, *modified]:
        added_or_removed = obj in session.new or obj in session.deleted
        if isinstance(obj, Project):
            projects.add(obj.id)
        elif isinstance(obj, PROJECT_PARTS):
            projects.add(obj.project_id)
            if isinstance(obj, ProjectMember) and added_or_removed:
                # Covers someone just removed, who is no longer a member below but should drop the project.
                events[obj.user_id].add(_event("project", obj.project_id))
        elif isinstance(obj, TaskDependency):
            dependency_tasks.add(obj.task_id)
        # Only new messages, new chats and new notifications count. Reading a chat or the bell also writes (read
        # marks, and a team chat's first read adds the reader's ConversationMember row), and an event for that
        # would make every reader reload, read and write again, forever.
        elif isinstance(obj, Message) and obj in session.new:
            chats.add(obj.conversation_id)
        elif isinstance(obj, Conversation) and obj in session.new:
            chats.add(obj.id)
        elif isinstance(obj, Notification) and obj in session.new:
            events[obj.user_id].add(_event("notifications"))

    if not (projects or chats or dependency_tasks):
        return
    # The flush has run, so this sees the new rows; these reads join the same transaction.
    conn = session.connection()
    if dependency_tasks:
        projects |= set(conn.scalars(select(Task.project_id).where(Task.id.in_(dependency_tasks))))
    if projects:
        rows = conn.execute(select(ProjectMember.user_id, ProjectMember.project_id).where(ProjectMember.project_id.in_(projects)))
        for user, project in rows:
            events[user].add(_event("project", project))
    if chats:
        # A project's chat is readable by everyone in the project; a direct chat by its members.
        project_chats = dict(
            conn.execute(
                select(Conversation.project_id, Conversation.id).where(Conversation.id.in_(chats), Conversation.kind == ConversationKind.project)
            ).all()
        )
        for user, project in conn.execute(select(ProjectMember.user_id, ProjectMember.project_id).where(ProjectMember.project_id.in_(project_chats))):
            events[user].add(_event("chat", project_chats[project]))
        for user, chat in conn.execute(select(ConversationMember.user_id, ConversationMember.conversation_id).where(ConversationMember.conversation_id.in_(chats))):
            events[user].add(_event("chat", chat))


def install(factory: sessionmaker) -> None:
    """Watch every session the factory makes: collect on flush, send on commit, drop on rollback."""

    @event.listens_for(factory, "after_flush")
    def _after_flush(session, _context):
        _changed(session, session.info.setdefault("live", defaultdict(set)))

    @event.listens_for(factory, "after_commit")
    def _after_commit(session):
        events = session.info.pop("live", None)
        if events:
            publish(events)

    @event.listens_for(factory, "after_rollback")
    def _after_rollback(session):
        session.info.pop("live", None)
