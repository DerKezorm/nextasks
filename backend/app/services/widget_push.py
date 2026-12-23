"""The widgets of the iPhone and iPad app follow without the app being opened: WidgetKit's own push (iOS 26), through
the shared module geraete (``nexgeraete.WidgetPushes``: when, how often and to whom one goes; the ticket of a device at
``PUT /api/app/1/widgets/push``). nextasks' own part is here: what its widgets draw of an account (``picture``) and
that every change is heard of (``cursor.CHANGED``: whatever takes a number of the change counter, whichever way it
came). The rows are ``GeraeteStore``'s (``models.WidgetPush``).

**Everybody with a widget is noted at every change**, as ``/wait`` is told everybody: who sees the thing that changed is
not worked out here. ``picture`` decides in the end, so nobody hears of what their widgets do not show.

**The day changing is no change here.** What is due today, what comes next, the week and the numbers of the tiles are
worked out on the device from the same tasks, and its timelines turn at midnight by themselves.

**No switch of its own**: the kind ``changed`` is a notification people see and turn off for that reason; the widgets
hear all the same.
"""

from __future__ import annotations

from contextlib import contextmanager
from datetime import date
from typing import Any

from sqlalchemy import select

from ..db import SessionLocal
from ..models import (
    Account,
    Member,
    Reminder,
    SavedFilter,
    Section,
    Space,
    SpacePref,
    TaskList,
    TilePref,
)
from ..vendor import nexgeraete
from . import clock, cursor, devices, records


def picture(store: devices.GeraeteStore, account_id: Any) -> dict[str, Any]:
    """What the widgets of this account draw (today, next, week, a list, the overview): the open tasks of the spaces it
    does not hide with their title, place, date and flag, whether they are its own, the names, symbols and colours of
    the lists, the tiles and own filters, and how much of the latest day's work is done (the ring). Not a note, a
    comment, a picture, a repetition or who made it: the widgets need not hear of those. What only a filter asks for
    (priority, tags, the other assignees) counts while the account has a filter that is shown.

    An order says itself by the keys it is sorted by. No clock in here: the same tasks give the same picture."""
    db = store.db
    me = int(account_id)
    hidden = set(db.scalars(select(SpacePref.space_id).where(SpacePref.account_id == me, SpacePref.hidden.is_(True))))
    spaces = [(space, position) for space, position in db.execute(
        select(Space, Member.position).join(Member, Member.space_id == Space.id)
        .where(Member.account_id == me, Space.deleted_at.is_(None)).order_by(Space.id)) if space.id not in hidden]
    seen = [space.id for space, _position in spaces]
    lists = db.scalars(select(TaskList).where(TaskList.space_id.in_(seen), TaskList.deleted_at.is_(None))
                       .order_by(TaskList.id)).all()
    there = [row.id for row in lists]
    filters = db.scalars(select(SavedFilter).where(SavedFilter.account_id == me, SavedFilter.hidden.is_(False))
                         .order_by(SavedFilter.id)).all()
    tiles = db.scalars(select(TilePref.tile_id).where(TilePref.account_id == me, TilePref.hidden.is_(True))
                       .order_by(TilePref.tile_id)).all()
    sections = db.execute(select(Section.id, Section.position).where(Section.list_id.in_(there)).order_by(Section.id))

    def task(row: Reminder) -> list[Any]:
        assignees = list(row.assignees or [])
        drawn = [row.id, row.list_id, row.section_id, row.parent_id, row.position, row.title, row.due_date,
                 row.due_time, row.flagged, me in assignees]
        return [*drawn, row.priority, row.tags or [], sorted(assignees)] if filters else drawn

    tasks = db.scalars(select(Reminder).where(Reminder.list_id.in_(there), Reminder.deleted_at.is_(None),
                                              Reminder.completed_at.is_(None)).order_by(Reminder.id))
    return {
        "spaces": [[space.id, space.name, space.private, position] for space, position in spaces],
        "lists": [[row.id, row.space_id, row.name, row.icon, row.color, row.position] for row in lists],
        "sections": [list(row) for row in sections],
        "tasks": [task(row) for row in tasks],
        "filters": [[row.id, row.name, row.icon, row.color, row.position, row.rules] for row in filters],
        "tiles": list(tiles),
        "done": _done(store, me, there),
    }


def _done(store: devices.GeraeteStore, account_id: int, lists: list[str]) -> list[Any]:
    """The ring of "today": how many tasks due by then were done on the latest day anything was, and that day. The last
    one instead of today, so that midnight alone changes nothing (the device shows its empty ring by itself)."""
    account = store.db.get(Account, account_id)
    zone = clock.zone_of(account.timezone if account is not None else "")
    rows = store.db.execute(select(Reminder.completed_at, Reminder.due_date).where(
        Reminder.list_id.in_(lists), Reminder.deleted_at.is_(None), Reminder.completed_at.is_not(None),
        Reminder.due_date.is_not(None)))
    days: dict[date, int] = {}
    for stamp, due in rows:
        day = records.parse_stamp(stamp).astimezone(zone).date()
        if due <= day.isoformat():
            days[day] = days.get(day, 0) + 1
    return [max(days).isoformat(), days[max(days)]] if days else []


#: The one of this server: its routes come with ``routers/geraete.py``, ``main`` starts its beat.
WIDGETS = nexgeraete.WidgetPushes(devices.LIVE, contextmanager(devices.store), picture, send=devices.send)


def changed(device_id: int | None) -> None:
    """Something changed on this server (``cursor.CHANGED``), made on this paired device."""
    if not WIDGETS.config.relay():
        return
    with SessionLocal() as db:
        accounts = devices.GeraeteStore(db).widget_accounts()
    WIDGETS.note(accounts, device_id)


if changed not in cursor.CHANGED:
    cursor.CHANGED.append(changed)


__all__ = ["WIDGETS", "changed", "picture"]
