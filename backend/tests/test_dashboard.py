import uuid
from datetime import UTC, date, datetime, timedelta

from app.core.db import SessionLocal
from app.models import Meeting


def test_dashboard_shows_each_open_project_and_my_meetings(client, login):
    maya = login("maya@example.com", "Maya Fernando")
    me = client.get("/api/me", headers=maya).json()["id"]
    late = (date.today() + timedelta(days=2)).isoformat()
    pid = client.post("/api/projects", json={"name": "Launch", "deadline": late}, headers=maya).json()["id"]
    client.patch(f"/api/projects/{pid}", json={"status": "active"}, headers=maya)
    milestone = client.post(f"/api/projects/{pid}/milestones", json={"title": "Venue", "due_date": late}, headers=maya).json()
    for i in range(6):  # 48 hours of work for one person can't fit in two days: the forecast runs past the deadline
        client.post(f"/api/projects/{pid}/tasks", json={"title": f"Task {i}", "estimate_hours": 8, "assignee_id": me, "milestone_id": milestone["id"]}, headers=maya)
    done = client.post(f"/api/projects/{pid}/tasks", json={"title": "Done already", "estimate_hours": 2}, headers=maya).json()
    client.patch(f"/api/tasks/{done['id']}", json={"status": "done"}, headers=maya)
    blocked = client.post(f"/api/projects/{pid}/tasks", json={"title": "Waiting on venue"}, headers=maya).json()
    client.patch(f"/api/tasks/{blocked['id']}", json={"status": "blocked"}, headers=maya)
    finished = client.post("/api/projects", json={"name": "Old one"}, headers=maya).json()["id"]
    client.patch(f"/api/projects/{finished}", json={"status": "done"}, headers=maya)

    # Meetings: mine this week show; next month's and one I'm not in don't.
    now = datetime.now(UTC)
    with SessionLocal() as db:
        for title, start, attendees in [("Venue walk-through", now + timedelta(days=1), ["MAYA@example.com"]),
                                        ("Far off", now + timedelta(days=30), ["maya@example.com"]),
                                        ("Not mine", now + timedelta(days=1), ["someone@example.com"])]:
            db.add(Meeting(id=uuid.uuid4(), project_id=uuid.UUID(pid), title=title, starts_at=start, ends_at=start + timedelta(hours=1), attendee_emails=attendees))
        db.commit()

    out = client.get("/api/dashboard", headers=maya).json()
    assert [p["name"] for p in out["projects"]] == ["Launch"]  # finished projects stay on the list only
    launch = out["projects"][0]
    assert launch["tasks_total"] == 8 and launch["tasks_done"] == 1 and launch["blocked"] == 1 and launch["my_open"] == 6
    assert launch["predicted_finish"] > late and launch["at_risk"] > 0
    assert launch["next_milestone"]["title"] == "Venue" and launch["late_milestones"] == 1
    assert [m["title"] for m in out["meetings"]] == ["Venue walk-through"] and out["meetings"][0]["project_name"] == "Launch"

    stranger = login("stranger@example.com")
    assert client.get("/api/dashboard", headers=stranger).json() == {"projects": [], "meetings": []}
