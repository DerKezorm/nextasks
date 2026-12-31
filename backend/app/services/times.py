"""Several times in one day (field ``times`` of a reminder, issue #9): one task that is due at 07:30, 12:30 and 16:30
stays one task and rings at each of them.

**What is stored.** ``times`` holds every time of the day, sorted, each once; empty means the task has at most the one
in ``due_time``. ``due_time`` is always the time it stands on now, one of ``times``: a client that knows nothing of
several times sees an ordinary task with the time that is next. ``times`` has a clock of its own, so what such a client
writes (``due``) never empties it.

**Ticking off** (``following``) completes the time the task stands on, and every time that has passed by then: whoever
missed 07:30 and ticks at 12:31 is done with both. The task moves on to the next time of the same day; the time that
was done stays behind as a completed copy, like the date of a repeating task. After the last time of the day the task
is done, or a repeating one goes to its next date, at the first time.

**After every write** (``settle``) the server puts the two fields in line: no date or no time, no several times; a time
written by a client that knows only ``due_time`` replaces the one the task stood on; another date begins the day anew.
"""

from __future__ import annotations

import re
from typing import Any

from .rotation import bump

#: The most times in one day.
MOST = 12
_TIME = re.compile(r"^(?:[01]\d|2[0-3]):[0-5]\d$")


def clean(value: Any) -> list[str]:
    """The times as stored: "HH:MM", sorted, each once; a single one is none (``due_time`` says it already)."""
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > MOST:
        raise ValueError
    if any(not isinstance(item, str) or not _TIME.match(item) for item in value):
        raise ValueError
    out = sorted(set(value))
    return out if len(out) > 1 else []


def active(times: list[str] | None, due_date: str | None, due_time: str | None) -> bool:
    return bool(times) and bool(due_date) and bool(due_time)


def ringing(times: list[str] | None, due_time: str) -> list[str]:
    """The times that ring on the day: the one the task stands on and those after it. One nobody ticked off does not
    keep the next one from ringing."""
    return [due_time, *(item for item in times or [] if item > due_time)]


def following(times: list[str] | None, due_date: str | None, due_time: str | None, on: str,
              now: str | None) -> str | None:
    """The next time of the same day after ticking off on the day ``on`` at ``now`` (both where the person is), or
    None: the day is through (or has only one time)."""
    if not active(times, due_date, due_time) or on > str(due_date):
        return None
    done = str(due_time)
    if on == due_date and now is not None and now > done:
        done = now
    return next((item for item in times or [] if item > done), None)


def occurrence(due_date: str, due_time: str) -> str:
    """What the copy of one time of a day is named after (``wiederholung.copy_id``)."""
    return f"{due_date}T{due_time}"


def settle(row: Any, now_ms: int, before_date: str | None, before_time: str | None, written: bool) -> None:
    """Puts ``times`` and ``due_time`` in line after a write (see above). ``written``: this write named ``times``."""
    times = list(row.times or [])
    if not times:
        return
    if not row.due_date or not row.due_time:
        row.times = []
        bump(row, "times", now_ms)
        return
    if row.due_time not in times:
        if written:
            row.due_time = next((item for item in times if item > row.due_time), times[0])
            bump(row, "due", now_ms)
        else:
            row.times = clean([*(item for item in times if item != before_time), row.due_time][:MOST])
            bump(row, "times", now_ms)
    elif before_date and row.due_date != before_date and row.due_time == before_time and row.due_time != times[0]:
        row.due_time = times[0]
        bump(row, "due", now_ms)
