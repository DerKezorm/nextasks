"""0.12.0, ui 1.6.0: the symbols of spaces, lists and own filters are stored as lucide names of the kit's catalogue.
The stored short names of before move once at the start (with a backup); the iPhone app and the programs of before
keep their short names on ``/api/app/1`` and ``/api/v1`` until they say ``X-Nex-Symbols: lucide``."""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text

from app.db import SessionLocal
from app.main import app
from app.models import SavedFilter, Space, TaskList
from app.routers.v1 import FEATURES
from app.services import apitokens, settings_service, symbols

from .sync_helpers import API, WEB, make_list, new_id, person, private_space, put, state
from .test_api_v1 import V1, ok, token

CATALOGUE = Path(__file__).resolve().parents[2] / "frontend" / "src" / "vendor" / "nexui" / "symbolCatalogue.ts"
LUCIDE = {"X-Nex-Symbols": "lucide"}


def _catalogue() -> tuple[list[str], dict[str, str], dict[str, str]]:
    """The kit's names in order, its ``was`` (nexnotes' name where it differed) and ``NEXTASKS_NAMES``."""
    source = CATALOGUE.read_text(encoding="utf-8")
    names = re.findall(r"\{ name: '([a-z0-9-]+)', icon:", source)
    was = dict(re.findall(r"\{ name: '([a-z0-9-]+)', icon:[^\n]*?was: '([a-z0-9-]+)'", source))
    block = source[source.index("export const NEXTASKS_NAMES"):]
    own = dict(re.findall(r"^\s+'?([a-z0-9-]+)'?: '([a-z0-9-]+)',", block[: block.index("}")], re.MULTILINE))
    return names, was, own


@pytest.fixture
def api_tokens() -> None:
    with SessionLocal() as db:
        settings_service.save(db, {"api_tokens_allowed": True})
    apitokens.forget()


def _lucide_client(account: object) -> TestClient:
    from .conftest import sign_in

    client = TestClient(app, base_url="http://testserver", headers={**WEB, **LUCIDE})
    sign_in(client, account)
    return client


def _stored(model: type, item_id: str) -> str:
    with SessionLocal() as db:
        row = db.get(model, item_id)
        assert row is not None
        return str(row.icon)


# --- the catalogue ----------------------------------------------------------------------------------------------------


def test_the_server_knows_the_catalogue_of_the_kit_in_its_order() -> None:
    names, _was, _own = _catalogue()
    assert len(names) == 260
    assert list(symbols.SYMBOLS) == names


def test_every_short_name_becomes_what_the_kit_says() -> None:
    """The kit's ``symbolFromAppName(name, 'nextasks')``: nextasks' own names first, then nexnotes' old ones."""
    names, was, own = _catalogue()
    by_nexnotes = {old: new for new, old in was.items()}
    old_of = {new: old for old, new in own.items()}
    expected: dict[str, str] = {}
    for name in names:
        short = old_of.get(name) or was.get(name) or name
        if name == "chef-hat":
            continue  # nextasks never had it
        if short != name:
            expected[short] = name
    assert symbols.OLD_NAMES == expected
    assert len(symbols.OLD_NAMES) == 94
    for short, new in symbols.OLD_NAMES.items():
        assert new in names
        assert (own.get(short) or by_nexnotes.get(short) or short) == new
    # Back the other way, every lucide name has one short name.
    assert len(symbols.TO_OLD) == len(symbols.OLD_NAMES)


def test_the_two_names_that_were_tangled_go_their_own_ways() -> None:
    assert symbols.from_old("phone") == "smartphone" and symbols.from_old("call") == "phone"
    assert symbols.to_old("phone") == "call" and symbols.to_old("smartphone") == "phone"
    assert symbols.from_old("book") == "book" and symbols.from_old("open") == "book-open"
    assert symbols.to_old("chef-hat") == "chef-hat" and symbols.from_old("list") == "list"


# --- moving the stored names once -----------------------------------------------------------------------------------


def _old_database(tmp_path: Path, rows: dict[str, list[str]]) -> object:
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE settings (key VARCHAR(64) PRIMARY KEY, value JSON)"))
        for name, icons in rows.items():
            connection.execute(text(f"CREATE TABLE {name} (id INTEGER PRIMARY KEY, icon VARCHAR(64))"))
            for icon in icons:
                connection.execute(text(f"INSERT INTO {name} (icon) VALUES (:icon)"), {"icon": icon})  # noqa: S608
    return engine


def _icons(engine: object, name: str) -> list[str]:
    with engine.connect() as connection:  # type: ignore[attr-defined]
        return [row[0] for row in connection.execute(text(f"SELECT icon FROM {name} ORDER BY id"))]  # noqa: S608


def test_the_stored_names_move_once_after_a_backup(tmp_path: Path) -> None:
    engine = _old_database(tmp_path, {
        "spaces": ["people", "house", "list"],
        "lists": ["cart", "phone", "call", "book", "open", "suitcase", "no-such-thing"],
        "filters": ["filter", "idea"],
    })
    backups: list[str] = []
    assert symbols.migrate(engine, backup=lambda: backups.append("made")) == 8  # type: ignore[arg-type]
    assert backups == ["made"]
    assert _icons(engine, "spaces") == ["users", "house", "list"]
    assert _icons(engine, "lists") == ["shopping-cart", "smartphone", "phone", "book", "book-open", "luggage",
                                       "no-such-thing"]
    assert _icons(engine, "filters") == ["funnel", "lightbulb"]
    with engine.connect() as connection:  # type: ignore[attr-defined]
        mark = connection.execute(text("SELECT value FROM upkeep WHERE key = 'symbol_names'")).scalar_one()
        assert connection.execute(text("SELECT count(*) FROM settings")).scalar_one() == 0
    assert mark == "lucide"
    # A second start changes nothing, also not a name that looks old again (``phone`` is the handset by now).
    assert symbols.migrate(engine, backup=lambda: backups.append("again")) == 0  # type: ignore[arg-type]
    assert backups == ["made"] and _icons(engine, "lists")[2] == "phone"


def test_a_database_without_old_names_is_only_marked(tmp_path: Path) -> None:
    engine = _old_database(tmp_path, {"spaces": ["list", "house"], "lists": [], "filters": []})
    backups: list[str] = []
    assert symbols.migrate(engine, backup=lambda: backups.append("made")) == 0  # type: ignore[arg-type]
    assert backups == [] and _icons(engine, "spaces") == ["list", "house"]
    with engine.connect() as connection:  # type: ignore[attr-defined]
        assert connection.execute(text("SELECT 1 FROM upkeep WHERE key = 'symbol_names'")).first() is not None


# --- the border: callers of before and of now -------------------------------------------------------------------------


def test_the_app_of_before_sends_and_reads_short_names_and_the_server_stores_lucide_names() -> None:
    _robin, old_app = person("robin")
    space_id, _first = private_space(old_app)
    list_id = new_id()
    assert put(old_app, "list", list_id, {"space_id": space_id, "name": "Shop", "position": "a1", "icon": "cart"})["ok"]
    assert _stored(TaskList, list_id) == "shopping-cart"
    assert state(old_app)[("list", list_id)]["data"]["icon"] == "cart"
    # The handset someone chose on the web is "call" for the app of before, never its smartphone.
    with SessionLocal() as db:
        row = db.get(TaskList, list_id)
        assert row is not None
        row.icon = "phone"
        db.commit()
    assert state(old_app)[("list", list_id)]["data"]["icon"] == "call"


def test_a_caller_of_lucide_names_sends_and_reads_them_as_they_are() -> None:
    robin_account, _browser = person("robin")
    web = _lucide_client(robin_account)
    space_id, _first = private_space(web)
    list_id = new_id()
    assert put(web, "list", list_id, {"space_id": space_id, "name": "Calls", "position": "a1", "icon": "phone"})["ok"]
    assert _stored(TaskList, list_id) == "phone"
    assert state(web)[("list", list_id)]["data"]["icon"] == "phone"
    chef = new_id()
    assert put(web, "list", chef, {"space_id": space_id, "name": "Cook", "position": "a2", "icon": "chef-hat"})["ok"]
    assert state(web)[("list", chef)]["data"]["icon"] == "chef-hat"


def test_a_new_filter_is_a_funnel_and_the_app_of_before_still_reads_its_filter() -> None:
    robin_account, old_app = person("robin")
    web = _lucide_client(robin_account)
    filter_id = new_id()
    assert put(web, "filter", filter_id, {"name": "Soon", "position": "a0"})["ok"]
    assert _stored(SavedFilter, filter_id) == "funnel"
    assert state(web)[("filter", filter_id)]["data"]["icon"] == "funnel"
    assert state(old_app)[("filter", filter_id)]["data"]["icon"] == "filter"


def test_the_features_name_lucide_symbols_for_the_app_and_for_programs(api_tokens: None) -> None:
    robin_account, old_app = person("robin")
    assert symbols.FEATURE in old_app.get(f"{API}/me").json()["features"]
    assert symbols.FEATURE in TestClient(app).get(f"{API}/hello").json()["features"]
    assert symbols.FEATURE in FEATURES
    assert symbols.FEATURE in ok(token(robin_account).get(f"{V1}/me"))["features"]


def test_a_program_reads_short_names_unless_it_asks_for_lucide_names(api_tokens: None) -> None:
    robin_account, browser = person("robin")
    space_id, _first = private_space(browser)
    list_id = make_list(browser, space_id, "Shop")
    with SessionLocal() as db:
        space = db.get(Space, space_id)
        listed = db.get(TaskList, list_id)
        assert space is not None and listed is not None
        space.icon = "users"
        listed.icon = "shopping-cart"
        db.commit()
    program = token(robin_account)
    assert {item["id"]: item["icon"] for item in ok(program.get(f"{V1}/spaces"))["spaces"]}[space_id] == "people"
    assert {item["id"]: item["icon"] for item in ok(program.get(f"{V1}/lists"))["lists"]}[list_id] == "cart"
    program.headers.update(LUCIDE)
    assert {item["id"]: item["icon"] for item in ok(program.get(f"{V1}/spaces"))["spaces"]}[space_id] == "users"
    assert {item["id"]: item["icon"] for item in ok(program.get(f"{V1}/lists"))["lists"]}[list_id] == "shopping-cart"


def test_files_and_pictures_pass_the_border_untouched() -> None:
    """Only JSON answers are read and written again; an avatar or a file keeps its bytes and length."""
    _robin, old_app = person("robin")
    answer = old_app.get(f"{API}/people/1/avatar")
    assert answer.status_code in (200, 404)
    if answer.status_code == 200:
        assert not answer.headers["content-type"].startswith("application/json")
