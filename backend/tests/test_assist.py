import pytest

from app.api import assist as assist_api
from app.services import assist


@pytest.fixture
def ai(monkeypatch):
    """A stand-in for the AI: returns the queued answer and records the prompt."""
    answer, prompts = {}, []

    def fake(system, user, schema):
        prompts.append(user)
        return schema.model_validate(answer)

    monkeypatch.setattr(assist, "complete_json", fake)
    return answer, prompts


@pytest.fixture
def setup(client, login):
    """Kasun's project with two open tasks, started, plus a stranger's project."""
    kasun = login("kasun@example.com", "Kasun Perera")
    pid = client.post("/api/projects", json={"name": "Launch", "deadline": "2026-12-18", "members": [{"email": "ravi@example.com", "name": "Ravi"}]}, headers=kasun).json()["id"]
    me = client.get("/api/me", headers=kasun).json()["id"]
    supplies = client.post(f"/api/projects/{pid}/tasks", json={"title": "Collect supplies delivery", "assignee_id": me}, headers=kasun).json()
    chairs = client.post(f"/api/projects/{pid}/tasks", json={"title": "Rent chairs"}, headers=kasun).json()
    client.patch(f"/api/projects/{pid}", json={"status": "active"}, headers=kasun)
    stranger = login("stranger@example.com")
    other = client.post("/api/projects", json={"name": "Secret"}, headers=stranger).json()["id"]
    client.post(f"/api/projects/{other}/tasks", json={"title": "Secret task"}, headers=stranger)
    return client, kasun, pid, supplies, chairs


def say(client, headers, **form):
    return client.post("/api/assist", data=form, headers=headers)


def test_typed_command_marks_the_task_done(setup, ai):
    client, kasun, pid, supplies, _ = setup
    answer, prompts = ai
    answer.update(actions=[{"type": "update", "task": 1, "status": "done"}])
    res = say(client, kasun, text="supplies are delivered").json()
    assert "[1] Collect supplies delivery" in prompts[0]  # their own task comes first
    assert "Secret task" not in prompts[0]  # never another project's tasks
    assert res["applied"][0]["summary"] == "marked done"
    # Undo is an ordinary API call the app sends back as is.
    assert res["applied"][0]["undo"] == [{"method": "PATCH", "path": f"/api/tasks/{supplies['id']}", "body": {"status": "todo"}}]
    task = next(t for t in client.get(f"/api/projects/{pid}/tasks", headers=kasun).json() if t["id"] == supplies["id"])
    assert task["status"] == "done"
    kinds = [e["kind"] for e in client.get(f"/api/tasks/{supplies['id']}/events", headers=kasun).json()]
    assert "note" not in kinds  # a typed command without a note leaves no note


def test_voice_keeps_the_words_as_a_note(setup, ai, monkeypatch):
    client, kasun, _, supplies, _ = setup
    answer, _ = ai
    answer.update(actions=[{"type": "update", "task": 1, "status": "done"}])
    monkeypatch.setattr(assist_api, "transcribe", lambda audio, name, hint: "supplies are delivered")
    res = client.post("/api/assist", files={"audio": ("voice.webm", b"fake audio")}, headers=kasun).json()
    assert res["transcript"] == "supplies are delivered"
    notes = [e for e in client.get(f"/api/tasks/{supplies['id']}/events", headers=kasun).json() if e["kind"] == "note"]
    assert notes[0]["data"]["text"] == "supplies are delivered" and notes[0]["source"] == "voice"


def test_unsure_means_asking_not_changing(setup, ai):
    client, kasun, pid, supplies, chairs = setup
    answer, _ = ai
    answer.update(actions=[], ask={"question": "Which one?", "tasks": [1, 2, 99]})
    res = say(client, kasun, text="it's done").json()
    assert res["reply"] == "Which one?" and {c["task_id"] for c in res["choices"]} == {supplies["id"], chairs["id"]}
    assert all(t["status"] == "todo" for t in client.get(f"/api/projects/{pid}/tasks", headers=kasun).json())


def test_unknown_task_numbers_and_people_change_nothing(setup, ai):
    client, kasun, pid, _, _ = setup
    answer, _ = ai
    answer.update(actions=[{"type": "update", "task": 99, "status": "done"}, {"type": "update", "task": 2, "assignee": "Nobody"}])
    res = say(client, kasun, text="give chairs to nobody").json()
    assert res["applied"] == [] and "no one called Nobody" in res["reply"]
    assert all(t["status"] == "todo" and t["assignee_id"] is None or t["title"] != "Rent chairs" for t in client.get(f"/api/projects/{pid}/tasks", headers=kasun).json())


def test_assign_by_first_name_and_create_needs_a_project(setup, ai):
    client, kasun, pid, _, chairs = setup
    answer, _ = ai
    answer.update(actions=[{"type": "update", "task": 2, "assignee": "ravi"}, {"type": "create", "title": "Book a DJ"}])
    res = say(client, kasun, text="chairs go to Ravi and add booking a DJ").json()
    assert res["applied"][0]["summary"] == "given to Ravi" and "open a project to add tasks" in res["reply"]
    res = say(client, kasun, text="add booking a DJ", project_id=pid).json()
    assert [a["summary"] for a in res["applied"]][-1] == "added"
    assert any(t["title"] == "Book a DJ" for t in client.get(f"/api/projects/{pid}/tasks", headers=kasun).json())


def test_questions_get_answers(setup, ai):
    client, kasun, _, _, _ = setup
    answer, _ = ai
    answer.update(actions=[], answer="Two tasks are open: supplies and chairs.")
    res = say(client, kasun, text="what's left?").json()
    assert res["answered"] and res["reply"].startswith("Two tasks")


def test_my_tasks_lists_open_work_in_started_projects(setup):
    client, kasun, _, supplies, _ = setup
    mine = client.get("/api/my/tasks", headers=kasun).json()
    assert [t["id"] for t in mine] == [supplies["id"]] and mine[0]["project_name"] == "Launch" and mine[0]["due"] == "2026-12-18"


def test_a_whole_milestone_waits_for_a_yes_then_is_done_and_undoable(setup, ai):
    client, kasun, pid, supplies, chairs = setup
    answer, prompts = ai
    m = client.post(f"/api/projects/{pid}/milestones", json={"title": "Venue booked", "due_date": "2026-12-10"}, headers=kasun).json()
    for task in (supplies, chairs):
        client.patch(f"/api/tasks/{task['id']}", json={"milestone_id": m["id"]}, headers=kasun)
    answer.update(actions=[{"type": "complete_milestone", "milestone": "M1"}])
    res = say(client, kasun, text="the venue milestone is all done", project_id=pid).json()
    assert "[M1] Venue booked | 0/2 done" in prompts[0]
    assert res["applied"] == [] and res["proposal"]["question"] == "Want me to mark both tasks in Venue booked done?"
    statuses = lambda: {t["status"] for t in client.get(f"/api/projects/{pid}/tasks", headers=kasun).json()}  # noqa: E731
    assert statuses() == {"todo"}  # nothing yet

    # "No" drops it; anything else is a new command; "yes" (spoken, with the pending token) makes it.
    token = res["proposal"]["token"]
    assert say(client, kasun, text="no, leave it", pending=token, project_id=pid).json()["reply"] in assist.DECLINED
    done = say(client, kasun, text="yes please", pending=token, project_id=pid).json()
    assert done["applied"][0]["summary"] == "2 tasks marked done" and statuses() == {"done"}
    for step in done["applied"][0]["undo"]:
        client.request(step["method"], step["path"], json=step["body"], headers=kasun)
    assert statuses() == {"todo"}

    # A finished milestone can be put back in progress as a whole.
    client.post("/api/assist", data={"confirm": token}, headers=kasun)
    assert statuses() == {"done"}
    answer.update(actions=[{"type": "milestone_status", "milestone": 1, "status": "in_progress"}])
    res = say(client, kasun, text="make the entire venue milestone in progress", project_id=pid).json()
    assert res["proposal"]["question"] == "Want me to start both tasks in Venue booked?"
    reopened = client.post("/api/assist", data={"confirm": res["proposal"]["token"]}, headers=kasun).json()
    assert reopened["applied"][0]["summary"] == "2 tasks started" and statuses() == {"in_progress"}
    answer.update(actions=[{"type": "milestone_status", "milestone": 1, "status": "in_progress"}])
    assert "already in progress" in say(client, kasun, text="start the venue milestone", project_id=pid).json()["reply"]


def test_a_question_without_tasks_to_pick_is_still_asked(setup, ai):
    client, kasun, pid, *_ = setup
    answer, _ = ai
    answer.update(actions=[], ask={"question": "Which milestone?", "tasks": []})
    assert say(client, kasun, text="start the milestone", project_id=pid).json()["reply"] == "Which milestone?"


def test_a_confirmation_is_only_good_for_the_person_it_was_made_for(setup, ai, login):
    client, kasun, pid, supplies, _ = setup
    answer, _ = ai
    m = client.post(f"/api/projects/{pid}/milestones", json={"title": "Venue booked"}, headers=kasun).json()
    client.patch(f"/api/tasks/{supplies['id']}", json={"milestone_id": m["id"]}, headers=kasun)
    answer.update(actions=[{"type": "complete_milestone", "milestone": 1}])
    token = say(client, kasun, text="venue's all done", project_id=pid).json()["proposal"]["token"]
    stranger = login("someone@example.com")
    assert client.post("/api/assist", data={"confirm": token}, headers=stranger).status_code == 400
    assert client.post("/api/assist", data={"confirm": token + "x"}, headers=kasun).status_code == 400


def test_people_changes_by_voice_follow_the_people_tab_rules(setup, ai, login):
    client, kasun, pid, *_ = setup
    answer, _ = ai
    answer.update(actions=[{"type": "add_member", "email": "priya@example.com", "name": "Priya", "role": "manager"}])
    res = say(client, kasun, text="add priya@example.com as a manager", project_id=pid).json()
    assert res["applied"][0]["summary"] == "added as a manager"
    people = {m["name"]: m["role"] for m in client.get(f"/api/projects/{pid}", headers=kasun).json()["members"]}
    assert people["Priya"] == "manager"

    # Removing waits for a yes, then gives their work back and can be undone.
    answer.clear()
    answer.update(actions=[{"type": "remove_member", "person": "Priya"}])
    res = say(client, kasun, text="take Priya off the project", project_id=pid).json()
    assert res["proposal"]["question"] == "Want me to remove Priya from the project?"
    gone = client.post("/api/assist", data={"confirm": res["proposal"]["token"]}, headers=kasun).json()
    assert "Priya" not in {m["name"] for m in client.get(f"/api/projects/{pid}", headers=kasun).json()["members"]}
    for step in gone["applied"][0]["undo"]:
        assert client.request(step["method"], step["path"], json=step["body"], headers=kasun).status_code < 300
    assert "Priya" in {m["name"] for m in client.get(f"/api/projects/{pid}", headers=kasun).json()["members"]}

    # A plain member can't change people, by voice either.
    ravi = login("ravi@example.com", "Ravi")
    answer.clear()
    answer.update(actions=[{"type": "add_member", "email": "x@example.com"}])
    res = say(client, ravi, text="add x@example.com", project_id=pid).json()
    assert res["applied"] == [] and "only the project's owners and managers" in res["reply"]


def test_the_conversation_so_far_reaches_the_ai(setup, ai):
    client, kasun, pid, *_ = setup
    answer, prompts = ai
    answer.update(answer="Ravi has nothing open.")
    history = '[{"role": "you", "text": "who has the chairs?"}, {"role": "clovio", "text": "Nobody yet."}]'
    res = say(client, kasun, text="give it to Ravi", project_id=pid, history=history).json()
    assert "They: who has the chairs?" in prompts[0] and "You: Nobody yet." in prompts[0]
    assert res["answered"]


def test_clovio_speaks_in_its_own_words_only_when_everything_went_through(setup, ai):
    client, kasun, pid, *_ = setup
    answer, _ = ai
    answer.update(actions=[{"type": "update", "task": 1, "status": "done"}], say="Nice, supplies are in!")
    assert say(client, kasun, text="supplies are here").json()["reply"] == "Nice, supplies are in!"
    # Something failed: its words might claim it worked, so the reply says what really happened.
    answer.update(actions=[{"type": "update", "task": 1, "assignee": "Nobody"}], say="Done, chairs are with Nobody.")
    assert say(client, kasun, text="chairs to nobody").json()["reply"] == "Hmm, no one called Nobody is in Launch."
    # A change that waits for a yes uses its question, then its "after" line once they agree.
    m = client.post(f"/api/projects/{pid}/milestones", json={"title": "Venue"}, headers=kasun).json()
    client.patch(f"/api/tasks/{setup[4]['id']}", json={"milestone_id": m["id"]}, headers=kasun)
    answer.update(actions=[{"type": "milestone_status", "milestone": 1}], say="That closes out the venue. Want me to?", after="Done, venue's wrapped up.")
    res = say(client, kasun, text="venue's done", project_id=pid).json()
    assert res["reply"] == "That closes out the venue. Want me to?"
    assert client.post("/api/assist", data={"confirm": res["proposal"]["token"]}, headers=kasun).json()["reply"] == "Done, venue's wrapped up."


def test_a_named_weekday_wins_over_the_ais_date(setup, ai):
    from datetime import date, timedelta
    client, kasun, pid, *_ = setup
    answer, _ = ai
    today = date.today()
    friday = next(today + timedelta(days=i) for i in range(1, 8) if (today + timedelta(days=i)).weekday() == 4)
    wrong = friday - timedelta(days=2)
    answer.update(actions=[{"type": "create", "title": "Brief the photographer", "due_date": str(wrong)}], say=f"Added it for Friday {wrong.day}.")
    res = say(client, kasun, text="add briefing the photographer for friday", project_id=pid).json()
    assert res["applied"][0]["summary"] == f"added, due {friday:%a} {friday.day} {friday:%b}"
    assert res["reply"] == f"Done: Brief the photographer, added, due {friday:%a} {friday.day} {friday:%b}."  # its own words named the wrong day


def test_milestone_and_task_numbers_never_reach_people(setup, ai):
    client, kasun, pid, *_ = setup
    answer, _ = ai
    client.post(f"/api/projects/{pid}/milestones", json={"title": "Venue booked"}, headers=kasun)
    answer.update(actions=[], say="M1 is empty and [2] is still open.")
    assert say(client, kasun, text="how's it going?", project_id=pid).json()["reply"] == "Venue booked is empty and Rent chairs is still open."
