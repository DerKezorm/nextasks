""""Skip this time" on a repeating task (issue #6): the web moves the date on to the next one by the rule and counts the
rule on, a change the app knows already. The history tells it as skipped for that date (``services/history.py``),
taking turns stays with whose turn it was, and the notice's "Undo" within ten minutes leaves nothing behind."""

from __future__ import annotations

from datetime import timedelta

from app.services import clock

from . import test_history
from .sync_helpers import entry, make_reminder, put
from .test_history import family, fields, later


def setup_function() -> None:
    test_history.clock_offset[0] = 0


def skip(client, task: str, due: str, repeat: str, repeat_from: str = "due", due_time: str | None = None) -> None:
    result = put(client, "reminder", task, {"due_date": due, "due_time": due_time, "repeat": repeat,
                                            "repeat_from": repeat_from})
    assert result["ok"], result


def test_skipping_says_skipped_for_the_date_and_whose_turn_it_was_stays() -> None:
    anna_account, anna, ben_account, ben, _space, first, _task = family()
    bins = make_reminder(anna, first, title="Bins", position="a1", due_date="2026-11-24", due_time="07:00",
                         repeat="FREQ=WEEKLY;BYDAY=TU", assignees=[anna_account.id],
                         rotation=[anna_account.id, ben_account.id])
    later(11)
    skip(ben, bins, "2026-12-01", "FREQ=WEEKLY;BYDAY=TU", due_time="07:00")
    assert fields(anna, bins)[1:] == [("skip", None, "2026-11-24")]
    assert entry(anna, "reminder", bins)["data"]["assignees"]  # type: ignore[index] == [anna_account.id]


def test_a_rule_with_a_count_counts_on_and_a_move_by_hand_elsewhere_stays_a_new_date() -> None:
    _a, anna, _b, ben, _space, first, _task = family()
    pills = make_reminder(anna, first, title="Pills", position="a1", due_date="2026-11-24",
                          repeat="FREQ=DAILY;COUNT=3")
    later(11)
    skip(ben, pills, "2026-11-25", "FREQ=DAILY;COUNT=2")
    later(11)
    skip(ben, pills, "2026-11-28", "FREQ=DAILY;COUNT=2")
    later(11)
    skip(ben, pills, "2026-11-29", "FREQ=DAILY;COUNT=2")
    assert fields(anna, pills)[1:] == [
        ("skip", None, "2026-11-24"),
        ("due", {"due_date": "2026-11-25", "due_time": None}, {"due_date": "2026-11-28", "due_time": None}),
        ("due", {"due_date": "2026-11-28", "due_time": None}, {"due_date": "2026-11-29", "due_time": None}),
    ]


def test_two_skips_in_a_row_are_two_rows() -> None:
    _a, anna, _b, ben, _space, first, _task = family()
    water = make_reminder(anna, first, title="Water", position="a1", due_date="2026-11-24", repeat="FREQ=DAILY")
    later(11)
    skip(ben, water, "2026-11-25", "FREQ=DAILY")
    skip(ben, water, "2026-11-26", "FREQ=DAILY")
    assert fields(anna, water)[1:] == [("skip", None, "2026-11-24"), ("skip", None, "2026-11-25")]


def test_a_rule_from_completing_skips_from_today() -> None:
    _a, anna, _b, ben, _space, first, _task = family()
    today = clock.today()
    plants = make_reminder(anna, first, title="Plants", position="a1", due_date=(today - timedelta(days=3)).isoformat(),
                           repeat="FREQ=DAILY;INTERVAL=4", repeat_from="completion")
    later(11)
    skip(ben, plants, (clock.today() + timedelta(days=4)).isoformat(), "FREQ=DAILY;INTERVAL=4", "completion")
    assert fields(anna, plants)[1:] == [("skip", None, (today - timedelta(days=3)).isoformat())]


def test_undo_within_ten_minutes_leaves_nothing_later_it_is_a_new_date() -> None:
    _a, anna, _b, ben, _space, first, _task = family()
    bins = make_reminder(anna, first, title="Bins", position="a1", due_date="2026-11-24", repeat="FREQ=DAILY;COUNT=5")
    later(11)
    skip(ben, bins, "2026-11-25", "FREQ=DAILY;COUNT=4")
    later(1)
    skip(ben, bins, "2026-11-24", "FREQ=DAILY;COUNT=5")
    assert fields(anna, bins)[1:] == []
    skip(ben, bins, "2026-11-25", "FREQ=DAILY;COUNT=4")
    later(11)
    skip(ben, bins, "2026-11-24", "FREQ=DAILY;COUNT=5")
    assert fields(anna, bins)[1:] == [
        ("skip", None, "2026-11-24"),
        ("due", {"due_date": "2026-11-25", "due_time": None}, {"due_date": "2026-11-24", "due_time": None}),
    ]


def test_someone_else_setting_the_date_back_does_not_take_the_skip_away() -> None:
    _a, anna, _b, ben, _space, first, _task = family()
    bins = make_reminder(anna, first, title="Bins", position="a1", due_date="2026-11-24", repeat="FREQ=DAILY")
    later(11)
    skip(ben, bins, "2026-11-25", "FREQ=DAILY")
    skip(anna, bins, "2026-11-24", "FREQ=DAILY")
    assert [field for field, _old, _new in fields(anna, bins)[1:]] == ["skip", "due"]
