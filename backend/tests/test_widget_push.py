"""The push to the app's widgets, nextasks' part (``services/widget_push.py``): what its widgets draw, that every way a
task can change is heard of, and who is told. When and how often one goes, and what happens when the relay refuses, is
the shared module's (``tests/nexgeraete``, and its own tests)."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update

from app.db import SessionLocal
from app.main import app
from app.models import Account, Reminder, WidgetPush, utcnow
from app.services import clock, cursor, devices, push, records, settings_service, trash
from app.services.widget_push import WIDGETS, picture

from .conftest import make_account
from .sync_helpers import (
    API,
    batch,
    make_list,
    make_reminder,
    new_id,
    now_ms,
    person,
    private_space,
    put,
    shared_space,
)
from .test_api_v1 import token
from .test_app_devices import _device

#: Long enough for the next push to the same account.
NEXT = WIDGETS.gap + WIDGETS.quiet
DAY_MS = 86_400_000


class Relay:
    """What went out to widgets."""

    def __init__(self) -> None:
        self.posts: list[dict[str, Any]] = []
        self.now = 1000.0

    def send(self, url: str, body: dict[str, Any]) -> int:
        if body.get("widget"):
            assert url.endswith("/v1/send")
            self.posts.append(body)
        return 200

    def after(self, seconds: float = NEXT) -> list[str]:
        """The tickets told once ``seconds`` have passed."""
        self.now += seconds
        self.posts.clear()
        WIDGETS.flush()
        return sorted(post["ticket"] for post in self.posts)


@pytest.fixture
def relay(monkeypatch: pytest.MonkeyPatch) -> Iterator[Relay]:
    found = Relay()
    monkeypatch.setattr(push, "POST", found.send)
    monkeypatch.setattr(WIDGETS, "clock", lambda: found.now)
    WIDGETS.forget()
    yield found
    WIDGETS.forget()


def phone(browser: TestClient, ticket: str) -> TestClient:
    _key, device = _device(browser, ticket)
    assert device.put(f"{API}/widgets/push", json={"ticket": ticket}).is_success
    return device


def complete(client: TestClient, task: str, occurrence: str | None = None) -> None:
    [result] = batch(client, {"type": "complete", "id": task, "occurrence": occurrence,
                              "at": records.format_stamp(clock.now()), "on": clock.today().isoformat()})
    assert result["ok"], result


def day(offset: int = 0) -> str:
    return (clock.today() + timedelta(days=offset)).isoformat()


def shown(account_id: int) -> dict[str, Any]:
    with SessionLocal() as db:
        return picture(devices.GeraeteStore(db), account_id)


def test_the_way_is_named_only_while_there_is_a_relay(monkeypatch: pytest.MonkeyPatch) -> None:
    _account, browser = person("kim")
    _key, device = _device(browser)
    for address, named in (("https://relay.example", True), ("", False)):
        monkeypatch.setattr(push, "relay_url", lambda address=address: address)
        assert ("widget_push" in device.get(f"{API}/hello").json()["features"]) is named
        assert ("widget_push" in device.get(f"{API}/me").json()["features"]) is named


def test_the_widgets_of_everybody_in_the_space_hear_nothing_but_that(relay: Relay) -> None:
    _kim, kims = person("kim")
    _anna, annas = person("anna")
    _olli, ollis = person("olli")
    phone(kims, "w-kim")
    phone(annas, "w-anna")
    phone(ollis, "w-olli")
    family = make_list(annas, shared_space(annas, kims))
    relay.after()
    make_reminder(annas, family, "Milk")
    assert relay.after() == ["w-anna", "w-kim"]
    assert all(set(post) == {"ticket", "widget", "collapse"} for post in relay.posts)


def test_every_way_a_task_changes_is_told(relay: Relay) -> None:
    kim, kims = person("kim")
    _anna, annas = person("anna")
    family = shared_space(annas, kims)
    groceries = make_list(annas, family)
    phone(kims, "w-kim")
    with SessionLocal() as db:
        settings_service.save(db, {"api_tokens_allowed": True})
    program = token(kim)
    made: dict[str, str] = {}

    def add() -> None:
        made["milk"] = make_reminder(annas, groceries, "Milk", due_date=day())

    def change(kind: str, thing: str, **fields: Any) -> Callable[[], None]:
        def run() -> None:
            result = put(annas, kind, made.get(thing, thing), fields, now_ms() + len(told))
            assert result["ok"], result
        return run

    def repeat() -> None:
        made["bins"] = make_reminder(annas, groceries, "Bins", due_date=day(), repeat="FREQ=DAILY")

    def by_program() -> None:
        answer = program.post("/api/v1/tasks", json={"title": "Bread", "list_id": groceries})
        assert answer.status_code == 201, answer.text

    def remove(kind: str, thing: str) -> Callable[[], None]:
        def run() -> None:
            [result] = batch(kims, {"type": "delete", "kind": kind, "id": made[thing]})
            assert result["ok"], result
        return run

    def own_filter() -> None:
        made["filter"] = new_id()
        assert put(kims, "filter", made["filter"], {"name": "Mine", "position": "a0", "rules": {"flagged": True}})["ok"]

    def place() -> None:
        [result] = batch(kims, {"type": "position", "space_id": family, "position": "a5"})
        assert result["ok"], result

    def leave() -> None:
        assert kims.delete(f"{API}/spaces/{family}/members/{kim.id}").status_code == 204

    stamp = records.format_stamp(clock.now())
    steps: list[tuple[str, Callable[[], None]]] = [
        ("a new task", add),
        ("its title", change("reminder", "milk", title="Oat milk")),
        ("its flag", change("reminder", "milk", flagged=True)),
        ("its date", change("reminder", "milk", due_date=day(1), due_time="18:00", repeat=None, repeat_from="due")),
        ("given to me", change("reminder", "milk", assignees=[kim.id])),
        ("done", lambda: complete(annas, made["milk"])),
        ("open again", change("reminder", "milk", completed_at=None, completed_by=None)),
        ("in the bin", change("reminder", "milk", deleted_at=stamp)),
        ("out of the bin", change("reminder", "milk", deleted_at=None)),
        ("a repeating one", repeat),
        ("its occurrence done: the next one", lambda: complete(annas, made["bins"], day())),
        ("a program's", by_program),
        ("the list's name", change("list", groceries, name="Food")),
        ("the list's look", change("list", groceries, color="teal")),
        ("an own filter", own_filter),
        ("what a filter asks for", change("reminder", "milk", priority=3)),
        ("the filter gone", remove("filter", "filter")),
        ("the own order of spaces", place),
        ("a space hidden", lambda: put(kims, "space_pref", family, {"hidden": True})),
        ("and shown", lambda: put(kims, "space_pref", family, {"hidden": False}, now_ms() + 1)),
        ("a tile hidden", lambda: put(kims, "tile_pref", "00000000-0000-4000-8000-0000000000a1", {"hidden": True})),
        ("the list in the bin", change("list", groceries, deleted_at=stamp)),
        ("and back", change("list", groceries, deleted_at=None)),
        ("left the space", leave),
    ]
    told: list[str] = []
    relay.after()
    for name, step in steps:
        step()
        if relay.after() == ["w-kim"]:
            told.append(name)
        else:
            pytest.fail(f"nobody was told of: {name}")
    assert len(told) == len(steps)


def test_only_what_a_widget_draws_counts(relay: Relay) -> None:
    _kim, kims = person("kim")
    _anna, annas = person("anna")
    groceries = make_list(annas, shared_space(annas, kims))
    phone(kims, "w-kim")
    milk = make_reminder(annas, groceries, "Milk", due_date=day(), repeat="FREQ=DAILY")
    assert relay.after() == ["w-kim"]

    def quiet(result: dict[str, Any]) -> None:
        assert result["ok"], result
        assert relay.after() == []

    quiet(put(annas, "reminder", milk, {"notes": "the green one"}))
    quiet(put(annas, "reminder", milk, {"priority": 3}))
    quiet(put(annas, "reminder", milk, {"tags": ["shop"]}))
    quiet(put(annas, "comment", new_id(), {"reminder_id": milk, "text": "Really?"}))
    quiet(put(annas, "list", groceries, {"view": "columns"}))
    quiet(put(kims, "list_pref", groceries, {"notify_changes": True}))
    private, own = private_space(annas)
    assert private and make_reminder(annas, own, "Annas own")
    assert relay.after() == [], "what is not Kim's to see"
    slip = make_reminder(annas, groceries, "By mistake")
    quiet(put(annas, "reminder", slip, {"deleted_at": records.format_stamp(clock.now())}))


def test_the_day_changing_costs_no_push(relay: Relay) -> None:
    kim, kims = person("kim")
    _space, own = private_space(kims)
    phone(kims, "w-kim")
    done = make_reminder(kims, own, "Bread", due_date=day())
    make_reminder(kims, own, "Milk", due_date=day(1), due_time="09:00")
    complete(kims, done)
    before = shown(kim.id)
    assert before["done"] == [day(), 1]
    relay.after()
    clock.shift(2 * DAY_MS)
    assert shown(kim.id) == before
    WIDGETS.catch_up()
    assert relay.after() == []


def test_the_device_that_did_it_knows_already(relay: Relay) -> None:
    _kim, kims = person("kim")
    _space, own = private_space(kims)
    device, _pad = phone(kims, "w-phone"), phone(kims, "w-pad")
    make_reminder(kims, own, "Milk")
    assert relay.after() == ["w-pad", "w-phone"]
    make_reminder(device, own, "Eggs")
    assert relay.after() == ["w-pad"]
    # Somebody else at it in the same burst: both hear.
    make_reminder(device, own, "Salt")
    make_reminder(kims, own, "Bread")
    assert relay.after() == ["w-pad", "w-phone"]


def test_what_was_undone_is_told_to_nobody() -> None:
    heard: list[int | None] = []
    cursor.CHANGED.append(heard.append)
    try:
        with SessionLocal() as db:
            cursor.take(db)
            db.rollback()
            db.commit()
            assert heard == []
            db.info[cursor.DEVICE] = 7
            cursor.take(db)
            db.commit()
            db.commit()
        assert heard == [7]
    finally:
        cursor.CHANGED.remove(heard.append)


def test_the_bin_running_out_is_a_change_too() -> None:
    """The server's own writers (nobody asked for it over ``/api``) go through the same counter."""
    _kim, kims = person("kim")
    _space, own = private_space(kims)
    milk = make_reminder(kims, own, "Milk")
    put(kims, "reminder", milk, {"deleted_at": records.format_stamp(clock.now())})
    heard: list[int | None] = []
    cursor.CHANGED.append(heard.append)
    try:
        with SessionLocal() as db:
            db.execute(update(Reminder).values(trashed_at=utcnow() - timedelta(days=40)))
            db.commit()
        assert heard == []
        trash.run_once()
        assert heard == [None]
    finally:
        cursor.CHANGED.remove(heard.append)


def test_a_ticket_goes_with_the_device_and_the_account() -> None:
    kim, kims = person("kim")

    def kept() -> int:
        with SessionLocal() as db:
            return db.query(WidgetPush).count()

    device = phone(kims, "w-kim")
    assert kept() == 1
    assert device.delete(f"{API}/device").status_code == 204
    assert kept() == 0
    phone(kims, "w-kim")
    with SessionLocal() as db:
        db.delete(db.get(Account, kim.id))
        db.commit()
    assert kept() == 0


def test_a_browser_has_no_widgets() -> None:
    _kim, kims = person("kim")
    assert kims.put(f"{API}/widgets/push", json={"ticket": "w"}).status_code == 401


def test_the_server_starts_the_beat(monkeypatch: pytest.MonkeyPatch) -> None:
    """Without it no widget ever hears, and no other test would notice."""
    from app.config import get_settings

    started: list[Any] = []

    async def beat(stop: Any) -> None:
        started.append(stop)

    make_account("kim")
    monkeypatch.setattr(get_settings(), "disable_background", False)
    monkeypatch.setattr(WIDGETS, "run_forever", beat)
    with TestClient(app):
        pass
    assert len(started) == 1
