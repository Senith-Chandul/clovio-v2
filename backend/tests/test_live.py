import asyncio
import json
import threading
import uuid

import pytest

from app.api import live as live_api
from app.core.config import settings
from app.services import live


@pytest.fixture
def sent(monkeypatch):
    """Every event that would go out, as {user id: [decoded events]}, in place of the streams."""
    out: dict[str, list[dict]] = {}

    def record(events):
        for user, items in events.items():
            out.setdefault(str(user), []).extend(sorted((json.loads(i) for i in items), key=str))

    monkeypatch.setattr(live, "publish", record)
    return out


def test_changes_reach_the_people_who_can_see_them(client, login, sent):
    owner, member, stranger = login("owner@example.com", "Olu Owner"), login("member@example.com", "Mia Member"), login("x@example.com")
    me = lambda h: client.get("/api/me", headers=h).json()["id"]  # noqa: E731
    olu, outsider = me(owner), me(stranger)
    pid = client.post("/api/projects", json={"name": "Gala"}, headers=owner).json()["id"]
    mia = client.post(f"/api/projects/{pid}/members", json={"email": "member@example.com"}, headers=owner).json()["user_id"]
    (chat,) = client.get("/api/chats", headers=owner).json()["chats"]
    client.patch(f"/api/projects/{pid}", json={"status": "active"}, headers=owner)
    sent.clear()

    # A task change: everyone in the project reloads it; the person it was given to also hears about it.
    client.post(f"/api/projects/{pid}/tasks", json={"title": "Book venue", "assignee_id": mia}, headers=owner)
    assert sent[olu] == [{"t": "project", "id": pid}]
    assert sent[mia] == [{"t": "notifications"}, {"t": "project", "id": pid}]
    assert outsider not in sent
    sent.clear()

    # A message in the team chat reaches the team.
    client.post(f"/api/chats/{chat['id']}/messages", json={"body": "Venue is booked"}, headers=member)
    assert sent[olu] == sent[mia] == [{"t": "chat", "id": chat["id"]}]
    sent.clear()

    # Reading writes read marks, but must send nothing: otherwise every reader reloads, reads and writes again.
    client.get(f"/api/chats/{chat['id']}/messages", headers=owner)
    client.get("/api/chats", headers=member)
    client.post("/api/notifications/read", headers=member)
    client.get(f"/api/projects/{pid}/tasks", headers=owner)
    client.get(f"/api/projects/{pid}/overview", headers=owner)
    assert sent == {}

    # Someone removed from the project is told too, so their pages drop it.
    client.delete(f"/api/projects/{pid}/members/{mia}", headers=owner)
    assert {"t": "project", "id": pid} in sent[mia]


def test_a_direct_message_reaches_only_the_two_people(client, login, sent):
    owner, member, other = login("owner@example.com", "Olu Owner"), login("member@example.com", "Mia Member"), login("other@example.com", "Ola Other")
    pid = client.post("/api/projects", json={"name": "Gala"}, headers=owner).json()["id"]
    for email in ("member@example.com", "other@example.com"):
        client.post(f"/api/projects/{pid}/members", json={"email": email}, headers=owner)
    mia = client.get("/api/me", headers=member).json()["id"]
    ola = client.get("/api/me", headers=other).json()["id"]
    dm = client.post("/api/chats/direct", json={"user_id": mia}, headers=owner).json()["id"]
    sent.clear()

    client.post(f"/api/chats/{dm}/messages", json={"body": "Can you call the caterer?"}, headers=owner)
    assert sent[mia] == [{"t": "chat", "id": dm}]
    assert ola not in sent


def test_a_rolled_back_write_sends_nothing(client, login, sent):
    from app.core.db import SessionLocal
    from app.models import Task

    owner = login("owner@example.com", "Olu Owner")
    pid = client.post("/api/projects", json={"name": "Gala"}, headers=owner).json()["id"]
    sent.clear()
    with SessionLocal() as db:
        db.add(Task(project_id=uuid.UUID(pid), title="Never saved"))
        db.flush()
        db.rollback()
        db.commit()
    assert sent == {}


def test_events_cross_from_a_worker_thread_to_a_stream():
    user = uuid.uuid4()

    async def main():
        queue = live.subscribe(user)
        # Writes run in FastAPI's thread pool; the stream waits on the event loop.
        threading.Thread(target=live.publish, args=({user: {'{"t": "notifications"}'}},)).start()
        try:
            return await asyncio.wait_for(queue.get(), 2)
        finally:
            live.unsubscribe(user, queue)

    assert asyncio.run(main()) == '{"t": "notifications"}'
    assert live.subscriber_count() == 0


def test_the_stream_needs_sign_in_and_can_be_turned_off(client, login, monkeypatch):
    assert client.get("/api/live").status_code == 401
    monkeypatch.setattr(settings, "LIVE_UPDATES", False)
    assert client.get("/api/live", headers=login("owner@example.com")).status_code == 404


def test_the_stream_pings_then_ends_for_a_reconnect(client, login, monkeypatch):
    monkeypatch.setattr(live_api, "PING_SECONDS", 0.05)
    monkeypatch.setattr(live_api, "MAX_SECONDS", 0.3)
    res = client.get("/api/live", headers=login("owner@example.com"))
    assert res.status_code == 200 and res.headers["content-type"].startswith("text/event-stream")
    assert res.text.startswith(": connected") and ": ping" in res.text
    assert live.subscriber_count() == 0
