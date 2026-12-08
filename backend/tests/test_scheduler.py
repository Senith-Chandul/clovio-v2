import uuid
from datetime import date, timedelta

from app.services.scheduler import Job, Person, free_hours, plan

TODAY = date(2026, 11, 23)


def person(name, skills=(), weekly=40.0, booked=0.0):
    return Person(uuid.uuid5(uuid.NAMESPACE_DNS, name), name, frozenset(skills), weekly, booked)


def job(name, hours=4.0, due=None, skills=(), depends_on=(), assignee=None, movable=True):
    return Job(uuid.uuid5(uuid.NAMESPACE_DNS, name), hours, due, frozenset(skills), frozenset(depends_on), assignee, movable)


def day(n):
    return TODAY + timedelta(days=n)


def test_best_skill_match_gets_the_task():
    ana, ben = person("ana", {"catering"}), person("ben", {"design"})
    task = job("menu", skills={"catering"})
    slot = plan([task], [ana, ben], TODAY)[task.id]
    assert slot.assignee == ana.id
    assert slot.finish == TODAY
    assert slot.note.startswith("Has catering")


def test_weekly_hours_are_a_budget_not_an_even_spread():
    ana = person("ana", weekly=10)
    first, second = job("first", hours=6), job("second", hours=6)
    slots = plan([first, second], [ana], TODAY)
    assert slots[first.id].finish == TODAY  # 6 of this week's 10 hours, today
    assert slots[second.id].finish == day(7)  # 4 hours this week, the last 2 in next week's block


def test_whoever_finishes_first_among_equals():
    busy, free = person("busy", booked=40), person("free")
    task = job("flyers", hours=4)
    assert plan([task], [busy, free], TODAY)[task.id].assignee == free.id


def test_weaker_match_wins_when_the_best_match_would_be_late():
    expert = person("expert", {"catering", "budgeting"}, booked=40)  # a full week of other work
    helper = person("helper", {"catering"})
    task = job("quotes", hours=4, due=day(2), skills={"catering", "budgeting"})
    slot = plan([task], [expert, helper], TODAY)[task.id]
    assert slot.assignee == helper.id
    assert not slot.at_risk
    assert "closer matches can't make the due date" in slot.note


def test_skill_gap_is_assigned_and_flagged():
    ana = person("ana", {"design"})
    task = job("sound check", skills={"sound engineering"})
    slot = plan([task], [ana], TODAY)[task.id]
    assert slot.assignee == ana.id
    assert slot.note.startswith("No one lists sound engineering")


def test_dependency_waits_for_its_prerequisite():
    ana = person("ana")
    first = job("book venue", hours=12)  # 8 h today, 4 h tomorrow
    second = job("send invites", hours=6, depends_on={first.id})
    slots = plan([second, first], [ana], TODAY)
    assert slots[first.id].finish == day(1)
    assert slots[second.id].finish == day(2)  # tomorrow's 4 free hours, then 2 the day after


def test_locked_task_keeps_its_person_and_uses_their_time():
    ana, ben = person("ana"), person("ben")
    locked = job("pinned", hours=8, assignee=ana.id, movable=False)
    other = job("open", hours=4)
    slots = plan([locked, other], [ana, ben], TODAY)
    assert slots[locked.id].assignee == ana.id
    assert slots[other.id].assignee == ben.id  # ana's day is taken


def test_late_task_is_at_risk():
    ana = person("ana", weekly=2)
    task = job("big job", hours=10, due=day(1))
    slot = plan([task], [ana], TODAY)[task.id]
    assert slot.at_risk
    assert "at risk: due" in slot.note


def test_same_input_same_answer():
    people = [person("ana", {"catering"}), person("ben", {"catering"}), person("cy")]
    jobs = [job(f"t{i}", hours=3, due=day(i % 4), skills={"catering"} if i % 2 else set()) for i in range(12)]
    assert plan(jobs, people, TODAY) == plan(list(jobs), list(people), TODAY)


def test_unassigned_fixed_task_and_no_people():
    task = job("orphan", movable=False)
    assert plan([task], [], TODAY)[task.id].note == "Unassigned"


def test_free_hours_respect_the_weekly_budget_daily_cap_and_other_work():
    def person(weekly, booked=0.0):
        return Person(uuid.uuid4(), "P", frozenset(), weekly, booked)

    assert free_hours(person(10), 14) == 20  # two weekly budgets
    assert free_hours(person(40), 3) == 24  # three days at the daily cap
    assert free_hours(person(10, booked=5), 7) == 5  # other projects come first
    assert free_hours(person(10), 0) == 0


def test_calendar_busy_days_push_work_later():
    today = date(2026, 11, 23)
    job = Job(uuid.uuid4(), 4.0, None, frozenset(), frozenset(), None, True)
    free = Person(uuid.uuid4(), "Free", frozenset(), 40)
    booked = Person(uuid.uuid4(), "Booked", frozenset(), 40, busy=(8.0, 6.0))  # all of Monday, most of Tuesday
    assert plan([job], [booked], today)[job.id].finish == today + timedelta(days=2)  # 2 h Tue, 2 h Wed
    assert plan([job], [booked, free], today)[job.id].assignee == free.id
    assert free_hours(booked, 3) == 0 + 2 + 8


def test_slots_say_when_work_starts():
    today = date(2026, 11, 23)
    first = Job(uuid.uuid4(), 12.0, None, frozenset(), frozenset(), None, True)
    second = Job(uuid.uuid4(), 4.0, None, frozenset(), frozenset({first.id}), None, True)
    slots = plan([first, second], [Person(uuid.uuid4(), "A", frozenset(), 40)], today)
    assert (slots[first.id].start, slots[first.id].finish) == (today, today + timedelta(days=1))  # 8 h, then 4 h
    assert slots[second.id].start == today + timedelta(days=1)  # waits for the first; the 4 h left that day


def test_skills_match_by_whole_words():
    def winner(need, decoy, right):
        """The decoy sorts first by name, so it wins any tie: it only loses if its skill truly doesn't match."""
        job = Job(uuid.uuid4(), 2.0, None, frozenset([need]), frozenset(), None, True)
        people = [Person(uuid.uuid4(), "A decoy", frozenset(decoy), 10), Person(uuid.uuid4(), "Z right", frozenset(right), 10)]
        slot = plan([job], people, date(2026, 11, 30))[job.id]
        return next(p.name for p in people if p.id == slot.assignee), slot.note.split(" · ")[0]

    assert winner("av", ["travel booking"], ["sound", "av"]) == ("Z right", "Has av")  # not a letter match
    assert winner("pr", ["procurement"], ["pr"])[0] == "Z right"
    assert winner("sales and marketing", ["research and development"], ["marketing"]) == ("Z right", "Has marketing")
    assert winner("event design", ["event security"], ["design"]) == ("Z right", "Has design")  # "event" alone isn't enough
    assert winner("catering", ["cooking"], ["catering management"])[0] == "Z right"


def test_a_false_match_is_a_skill_gap():
    job = Job(uuid.uuid4(), 2.0, None, frozenset(["av"]), frozenset(), None, True)
    slot = plan([job], [Person(uuid.uuid4(), "Travel agent", frozenset(["travel booking"]), 10)], date(2026, 11, 30))[job.id]
    assert slot.note.startswith("No one lists av")


def test_work_waits_for_the_persons_working_days_and_fits_their_day():
    # TODAY is a Monday. Someone who works Monday to Friday, 6-hour days, 40 hours a week: 32 hours of work takes
    # Monday to Friday (30 hours) and two more on the next Monday, never the weekend.
    weekdays = Person(uuid.uuid4(), "Weekdays", frozenset(), 40, work_days=frozenset(range(5)), day_hours=6)
    slot = plan([job("Big", hours=32)], [weekdays], TODAY)[job("Big").id]
    assert slot.finish == day(7)
    assert free_hours(weekdays, 7, TODAY) == 30

    # Starting on a Saturday, a weekdays-only person begins on Monday.
    saturday = TODAY + timedelta(days=5)
    later = plan([job("Small", hours=2)], [weekdays], saturday)[job("Small").id]
    assert later.start == saturday + timedelta(days=2)
