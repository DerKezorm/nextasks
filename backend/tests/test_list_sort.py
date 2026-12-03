"""Sorting a list (``list_pref.sort``, contract 0.11): one person's own order per list, ``manual`` from the start,
kept in step on that person's devices; nobody else's order changes."""

from __future__ import annotations

from app.db import SessionLocal
from app.models import ListPref
from app.routers.app1 import features

from .sync_helpers import changes, make_list, now_ms, person, private_space, put, shared_space, state


def test_the_server_names_list_sort() -> None:
    with SessionLocal() as db:
        assert "list_sort" in features(db)


def test_a_list_is_sorted_by_hand_until_the_person_chooses_otherwise() -> None:
    _kim, kim = person("kim")
    _space, list_id = private_space(kim)
    result = put(kim, "list_pref", list_id, {"show_completed": True})
    assert result["ok"]
    assert result["current"]["data"]["sort"] == "manual"
    assert result["current"]["clock"]["sort"] == 0


def test_the_order_reaches_the_other_device_and_stays_ones_own() -> None:
    _kim, kim = person("kim")
    _lou, lou = person("lou")
    space = shared_space(kim, lou)
    list_id = make_list(kim, space)
    since = changes(kim)["cursor"]
    result = put(kim, "list_pref", list_id, {"sort": "due"})
    assert result["ok"] and result["applied"] == ["sort"]
    assert result["current"]["data"]["sort"] == "due"
    news = [item for item in changes(kim, since)["items"] if item["kind"] == "list_pref"]
    assert [item["data"]["sort"] for item in news] == ["due"]
    assert ("list_pref", list_id) not in state(lou), "nobody else ever sees it"
    with SessionLocal() as db:
        assert db.get(ListPref, (_kim.id, list_id)).sort == "due"


def test_an_unknown_order_is_refused() -> None:
    _kim, kim = person("kim")
    _space, list_id = private_space(kim)
    result = put(kim, "list_pref", list_id, {"sort": "colour"})
    assert not result["ok"]
    assert result["code"] == "invalid"


def test_the_later_clock_wins() -> None:
    _kim, kim = person("kim")
    _space, list_id = private_space(kim)
    moment = now_ms()
    assert put(kim, "list_pref", list_id, {"sort": "title"}, moment)["ok"]
    late = put(kim, "list_pref", list_id, {"sort": "priority"}, moment - 1000)
    assert late["applied"] == [] and late["current"]["data"]["sort"] == "title"
    assert put(kim, "list_pref", list_id, {"sort": "manual"}, moment + 1)["current"]["data"]["sort"] == "manual"
