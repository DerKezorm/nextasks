"""Several times in one day (``times``, issue #9; ``services/times.py``): one task, a notification at each time, and
ticking off completes only the time it stands on."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest

from app.services import notify, times
from app.services.wiederholung import copy_id

from .sync_helpers import API, batch, make_list, make_reminder, now_ms, person, private_space, put, shared_space
from .test_api_v1 import V1, api_on, token  # noqa: F401  (``api_on`` is a fixture)
from .test_notify import Relay, phone_of, relay  # noqa: F401  (``relay`` is a fixture)
from .test_rotation import data

FOUR = ["07:30", "12:30", "14:30", "16:30"]
DAY, NEXT = "2026-11-06", "2026-11-09"
WEEKDAYS = {"due_date": DAY, "due_time": "07:30", "repeat": "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "repeat_from": "due"}


def tick(browser: Any, reminder: str, now: str | None = None, *, day: str = DAY, on: str = DAY, **more: Any) -> dict:
    op = {"type": "complete", "id": reminder, "occurrence": day, "at": f"{on}T12:00:00.000Z", "on": on, **more}
    [result] = batch(browser, {**op, **({"now": now} if now else {})})
    return result


def one(**fields: Any) -> tuple[Any, str, str]:
    _account, browser = person("anna")
    _space, list_id = private_space(browser)
    return browser, list_id, make_reminder(browser, list_id, "Drops", **{**WEEKDAYS, "times": FOUR, **fields})


def due(browser: Any, reminder: str) -> tuple[str | None, str | None, list[str]]:
    held = data(browser, reminder)
    return held["due_date"], held["due_time"], held["times"]


def test_each_tick_completes_one_time_and_the_last_one_the_day() -> None:
    browser, _list, reminder = one()
    assert "times" in browser.get(f"{API}/me").json()["features"]
    for now, following in (("07:31", "12:30"), ("12:00", "14:30"), ("14:35", "16:30")):
        stood = data(browser, reminder)["due_time"]
        result = tick(browser, reminder, now, time=stood)
        assert result["ok"] and result["next_due"] == {"due_date": DAY, "due_time": following}
        copy = result["copy"]["data"]
        assert (copy["due_date"], copy["due_time"], copy["repeat"], copy["times"]) == (DAY, stood, None, [])
        assert copy["completed_at"] and result["copy"]["id"] == copy_id(reminder, f"{DAY}T{stood}")
        assert due(browser, reminder) == (DAY, following, FOUR)
    result = tick(browser, reminder, "16:40", time="16:30")
    assert result["next_due"] == {"due_date": NEXT, "due_time": "07:30"}
    assert result["copy"]["data"]["due_time"] == "16:30"
    assert due(browser, reminder) == (NEXT, "07:30", FOUR)


def test_times_that_have_passed_are_done_with_the_one_ticked_off() -> None:
    browser, _list, reminder = one()
    assert tick(browser, reminder, "12:31")["next_due"] == {"due_date": DAY, "due_time": "14:30"}
    # A day later the whole day is through.
    assert tick(browser, reminder, "06:00", on="2026-11-07")["next_due"] == {"due_date": NEXT, "due_time": "07:30"}


def test_without_repeating_the_last_time_completes_the_task_itself() -> None:
    browser, _list, reminder = one(repeat=None, times=["07:30", "12:30"])
    assert tick(browser, reminder, "07:31")["next_due"] == {"due_date": DAY, "due_time": "12:30"}
    assert data(browser, reminder)["completed_at"] is None
    result = tick(browser, reminder, "12:31")
    assert result["ok"] and result["copy_id"] is None
    assert data(browser, reminder)["completed_at"]


def test_somebody_faster_leaves_the_next_time_alone() -> None:
    browser, _list, reminder = one()
    assert tick(browser, reminder, "07:31", time="07:30")["ok"]
    again = tick(browser, reminder, "07:32", time="07:30")
    assert (again["ok"], again["code"]) == (False, "already_done")
    assert due(browser, reminder)[1] == "12:30"
    # A time that was never done by itself: the task moved on, nothing to complete.
    assert tick(browser, reminder, "07:33", time="14:30")["code"] == "due_changed"


def test_an_app_that_knows_nothing_of_times_ticks_at_the_time_of_its_account() -> None:
    browser, _list, reminder = one()
    zone = browser.get(f"{API}/me").json()["account"]["timezone"]
    local = datetime(2026, 11, 6, 12, 0, tzinfo=UTC).astimezone(notify.clock.zone_of(zone)).strftime("%H:%M")
    wanted = next(item for item in FOUR if item > max("07:30", local))
    assert tick(browser, reminder)["next_due"] == {"due_date": DAY, "due_time": wanted}


def test_what_such_an_app_writes_keeps_the_times_in_line() -> None:
    browser, _list, reminder = one()
    clock = now_ms() + 1000

    def write(**fields: Any) -> tuple[str | None, str | None, list[str]]:
        nonlocal clock
        clock += 10
        held = data(browser, reminder)
        same = {name: held[name] for name in ("due_date", "due_time", "repeat", "repeat_from")}
        assert put(browser, "reminder", reminder, {**same, **fields}, clock)["ok"]
        return due(browser, reminder)

    assert write(due_time="08:00") == (DAY, "08:00", ["08:00", "12:30", "14:30", "16:30"])
    tick(browser, reminder, "08:01")
    # Another date begins the day anew; a time named with it stands.
    assert write(due_date=NEXT) == (NEXT, "08:00", ["08:00", "12:30", "14:30", "16:30"])
    assert write(due_date="2026-11-10", due_time="14:30") == ("2026-11-10", "14:30", ["08:00", "12:30", "14:30", "16:30"])
    assert write(due_time=None) == ("2026-11-10", None, [])


def test_the_times_are_sorted_each_once_and_a_single_one_is_none() -> None:
    assert times.clean(["12:30", "07:30", "12:30"]) == ["07:30", "12:30"]
    assert times.clean(["07:30", "07:30"]) == [] == times.clean(None)
    for wrong in ("07:30", ["7:30"], ["24:00"], [730], [f"{hour:02}:00" for hour in range(13)]):
        with pytest.raises(ValueError):
            times.clean(wrong)
    browser, list_id, reminder = one(due_time="13:00")
    assert due(browser, reminder)[1] == "14:30", "a time that is none of them becomes the next that is"
    other = make_reminder(browser, list_id, "No date", times=FOUR)
    assert due(browser, other) == (None, None, [])


def test_the_turn_goes_on_with_the_day_not_with_each_time() -> None:
    (anna, one_browser), (ben, two) = person("anna"), person("ben")
    list_id = make_list(one_browser, shared_space(one_browser, two))
    reminder = make_reminder(one_browser, list_id, "Feed the cat", rotation=[anna.id, ben.id],
                             **{**WEEKDAYS, "times": ["07:30", "18:00"]})
    assert tick(one_browser, reminder, "07:31")["current"]["data"]["assignees"] == [anna.id]
    assert tick(one_browser, reminder, "18:01")["current"]["data"]["assignees"] == [ben.id]


def test_every_time_rings_also_when_the_one_before_was_not_ticked_off(relay: Relay) -> None:  # noqa: F811
    browser, _list, reminder = one()
    phone_of(browser)
    zone = notify.clock.zone_of(browser.get(f"{API}/me").json()["account"]["timezone"])

    def at(clock_time: str) -> int:
        hour, minute = map(int, clock_time.split(":"))
        return notify.due_round(datetime(2026, 11, 6, hour, minute, 30, tzinfo=zone).astimezone(UTC))

    assert [at("07:30"), at("07:31"), at("12:30"), at("12:00")] == [1, 0, 1, 0]
    tick(browser, reminder, "12:31")
    assert [at("14:30"), at("16:30")] == [1, 1]


def test_a_program_reads_and_sets_the_times() -> None:
    account, browser = person("anna")
    _space, list_id = private_space(browser)
    api = token(account)
    assert "due_times" in api.get(f"{V1}/me").json()["features"]
    made = api.post(f"{V1}/tasks", json={
        "title": "Drops", "list_id": list_id, "due_date": "2099-01-01", "due_times": ["12:30", "07:30"]})
    assert made.status_code == 201, made.text
    task = made.json()
    assert (task["due_time"], task["due_times"]) == ("07:30", ["07:30", "12:30"])
    where = f"{V1}/tasks/{task['id']}"
    done = api.patch(where, json={"completed": True})
    assert done.status_code == 200, done.text
    held = api.get(where).json()
    assert held["due_time"] == "12:30" and held["completed_at"] is None
    assert api.patch(where, json={"due_times": []}).json()["due_times"] == []
    assert api.patch(where, json={"due_date": None, "due_times": FOUR}).status_code == 422
