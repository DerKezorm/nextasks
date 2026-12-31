"""The installable web app: the manifest and the symbols the web ships (``frontend/public``), the head of ``index.html``,
and how the server hands them out (``main._mount_frontend``): the manifest with its type, the service worker always
fetched anew, both allowed by the Content Security Policy from the own origin only."""

from __future__ import annotations

import json
import os
import shutil
import struct
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.main import _mount_frontend, app
from app.services import locales
from app.services import manifest as manifest_service

WEB = Path(__file__).resolve().parents[2] / "frontend"
PUBLIC = WEB / "public"


def png(path: Path) -> tuple[int, int, int]:
    """Width, height and colour type (2 RGB, 6 RGBA) from the PNG's header."""
    head = path.read_bytes()[:26]
    assert head[:8] == b"\x89PNG\r\n\x1a\n" and head[12:16] == b"IHDR", path
    width, height = struct.unpack(">II", head[16:24])
    return width, height, head[25]


def test_the_manifest_makes_an_installable_app_that_starts_on_today() -> None:
    manifest = json.loads((PUBLIC / "manifest.webmanifest").read_text(encoding="utf-8"))
    assert manifest["name"] == "nextasks" and manifest["short_name"] == "nextasks"
    assert (manifest["start_url"], manifest["scope"], manifest["display"]) == ("/today", "/", "standalone")
    assert manifest["lang"] and manifest["id"]
    # The calm ground of "Aussehen" (principle 9), light: the splash and the frame are the page's own.
    assert manifest["background_color"] == "#f4f6f7" and manifest["theme_color"] == "#f4f6f7"
    icons = {(icon["sizes"], icon["purpose"]): icon["src"] for icon in manifest["icons"]}
    assert set(icons) == {("192x192", "any"), ("512x512", "any"), ("192x192", "maskable"), ("512x512", "maskable")}
    for (sizes, purpose), src in icons.items():
        assert src.endswith("?v=2"), src
        width, height, colour = png(PUBLIC / src.lstrip("/").split("?")[0])
        assert f"{width}x{height}" == sizes, src
        # A maskable symbol is cut to any shape: white to every edge, nothing clear.
        assert colour == (2 if purpose == "maskable" else 6), src
    shortcuts = {shortcut["name"]: shortcut["url"] for shortcut in manifest["shortcuts"]}
    assert shortcuts == {"New task": "/today?reminder=new", "Today": "/today"}


def test_the_apple_symbol_is_white_to_the_edges_and_180_wide() -> None:
    assert png(PUBLIC / "icons" / "apple-touch-icon.png") == (180, 180, 2)


def test_the_start_page_names_the_manifest_and_the_frame_light_and_dark() -> None:
    page = (WEB / "index.html").read_text(encoding="utf-8")
    for part in ('<link rel="manifest" href="/manifest.webmanifest" />',
                 '<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png?v=2" />',
                 '<link rel="icon" type="image/svg+xml" href="/logo.svg?v=2" />',
                 '<meta name="apple-mobile-web-app-capable" content="yes" />',
                 '<meta name="theme-color" media="(prefers-color-scheme: light)" content="#f4f6f7" />',
                 '<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#0f1417" />',
                 "viewport-fit=cover"):
        assert part in page, part


def _served(tmp_path: Path) -> TestClient:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_bytes(b"<!doctype html><title>nextasks</title>")
    for name in ("manifest.webmanifest", "sw.js", "logo.svg", "theme.js"):
        shutil.copy(PUBLIC / name, dist / name)
    shutil.copytree(PUBLIC / "icons", dist / "icons")
    served = FastAPI()
    _mount_frontend(served, dist)
    return TestClient(served)


def test_the_server_hands_out_manifest_worker_and_symbols_with_fitting_headers(tmp_path: Path) -> None:
    client = _served(tmp_path)
    manifest = client.get("/manifest.webmanifest")
    assert manifest.status_code == 200 and manifest.headers["content-type"].startswith("application/manifest+json")
    assert manifest.json()["start_url"] == "/today"
    worker = client.get("/sw.js")
    assert worker.headers["content-type"].startswith("text/javascript")
    assert worker.headers["cache-control"] == "no-cache", "an old worker would keep an old app"
    assert "addEventListener('fetch'" in worker.text
    symbol = client.get("/icons/maskable-512.png")
    assert symbol.status_code == 200 and symbol.headers["content-type"] == "image/png"


def test_every_file_of_public_is_asked_for_again(tmp_path: Path) -> None:
    """Mark, symbols, manifest and theme.js have no hash in their names: without no-cache a browser keeps an old mark."""
    client = _served(tmp_path)
    files = [p.relative_to(PUBLIC).as_posix() for p in PUBLIC.rglob("*") if p.is_file()]
    assert "logo.svg" in files and "icons/icon-192.png" in files
    for name in files:
        answer = client.get("/" + name)
        assert answer.status_code == 200, name
        assert answer.headers.get("cache-control") == "no-cache", name


def test_the_mark_follows_the_system_and_the_worker_names_the_versioned_symbols() -> None:
    mark = (PUBLIC / "logo.svg").read_text(encoding="utf-8")
    assert "@media (prefers-color-scheme: dark)" in mark and "#0b1619" in mark
    worker = (PUBLIC / "sw.js").read_text(encoding="utf-8")
    assert "icon: '/icons/icon-192.png?v=2'" in worker and "badge: '/logo.svg?v=2'" in worker


def test_the_policy_lets_manifest_and_worker_come_from_the_own_origin_only() -> None:
    csp = TestClient(app).get("/api/health").headers["content-security-policy"]
    directives = dict(part.strip().split(" ", 1) for part in csp.split(";"))
    assert directives["manifest-src"] == "'self'" and directives["worker-src"] == "'self'"
    assert directives["default-src"] == "'self'" and "script-src" not in directives


# --- The manifest in the language of the browser ------------------------------------------------------------

I18N = WEB / "src" / "i18n"


@pytest.fixture
def home_screen(tmp_path: Path) -> Iterator[TestClient]:
    """The built app with the real manifest, and an empty folder of the operator's languages."""
    folder = locales.locales_dir()
    folder.mkdir(parents=True, exist_ok=True)
    assert Path(os.environ["NEXTASKS_LOCALES_DIR"]) == folder, "never empty a directory that is not the test's own"

    def empty() -> None:
        for old in folder.iterdir():
            old.unlink()
        locales.forget()

    empty()
    yield _served(tmp_path)
    empty()


def shortcuts(browser: TestClient, accept: str | None) -> tuple[str, list[str], dict[str, Any]]:
    answer = browser.get("/manifest.webmanifest", headers={} if accept is None else {"Accept-Language": accept})
    assert answer.status_code == 200
    manifest = answer.json()
    assert answer.headers["content-type"] == "application/manifest+json"
    assert answer.headers["cache-control"] == "no-cache" and answer.headers["vary"] == "Accept-Language"
    assert answer.headers["content-language"] == manifest["lang"]
    return manifest["lang"], [item["name"] for item in manifest["shortcuts"]], manifest


GERMAN = ("de", ["Neue Aufgabe", "Heute"])
ENGLISH = ("en", ["New task", "Today"])
FRENCH = ("fr", ["Nouvelle tâche", "Aujourd’hui"])
SPANISH = ("es", ["Tarea nueva", "Hoy"])


@pytest.mark.parametrize(("accept", "wanted"), [
    ("de", GERMAN),
    ("de-DE,de;q=0.9,en;q=0.8", GERMAN),
    ("DE-at", GERMAN),
    ("en-US,en;q=0.9,de;q=0.8", ENGLISH),
    ("fr-FR,fr;q=0.9", FRENCH),
    ("es-MX,es;q=0.9", SPANISH),
    # The weight counts, in any case and wherever it stands; a language nextasks does not have is passed over.
    ("en;q=0.2, nl;q=1, de;q=0.7", GERMAN),
    ("de;level=1;Q=0.2, en;q=0.5", ENGLISH),
    # Every entry counts; a weight that is no number from 0 to 1 makes its entry broken.
    (", ".join(f"x{i:02d}" for i in range(30)) + ", de", GERMAN),
    ("de;q=abc, de;q=2, de;q=nan, fr;q=0.1", FRENCH),
    # Unknown, none, any, refused: English.
    ("ja,zh;q=0.9", ENGLISH),
    ("", ENGLISH),
    (None, ENGLISH),
    ("*", ENGLISH),
    ("de;q=0", ENGLISH),
])
def test_the_manifest_names_the_shortcuts_in_the_language_of_the_browser(
        home_screen: TestClient, accept: str | None, wanted: tuple[str, list[str]]) -> None:
    base = json.loads((PUBLIC / "manifest.webmanifest").read_text(encoding="utf-8"))
    language, names, manifest = shortcuts(home_screen, accept)
    assert (language, names) == wanted
    assert manifest["description"] == manifest_service.SHIPPED[language]["description"]
    # Everything else is the file as it was built: the icons, the addresses.
    own = ("lang", "description", "shortcuts")
    assert {k: v for k, v in manifest.items() if k not in own} == {k: v for k, v in base.items() if k not in own}
    for now, before in zip(manifest["shortcuts"], base["shortcuts"], strict=True):
        assert {k: v for k, v in now.items() if k not in ("name", "short_name")} == {
            k: v for k, v in before.items() if k not in ("name", "short_name")}
        assert now.keys() == before.keys() and now.get("short_name", now["name"]) == now["name"]


def test_every_shortcut_of_the_manifest_has_its_words() -> None:
    """A shortcut added to the file without words here would stay English everywhere."""
    base = json.loads((PUBLIC / "manifest.webmanifest").read_text(encoding="utf-8"))
    assert {item["url"] for item in base["shortcuts"]} == set(manifest_service.SHORTCUTS)
    # The file speaks English, the words of the fallback.
    english = manifest_service.SHIPPED["en"]
    assert base["description"] == english["description"]
    assert [item["name"] for item in base["shortcuts"]] == [
        english[manifest_service.SHORTCUTS[item["url"]]] for item in base["shortcuts"]]


def test_a_language_the_operator_added_names_the_shortcuts_too(home_screen: TestClient) -> None:
    folder = locales.locales_dir()

    def put(name: str, content: str) -> None:
        (folder / name).write_text(content, encoding="utf-8")

    # A key left out: English; a name far too long is no name.
    put("sv.json", json.dumps({"_meta": {"name": "Svenska"}, "manifest": {"newTask": "Ett", "today": "x" * 500}}))
    put("pt.json", json.dumps({"manifest": {"newTask": "Um"}}))
    put("pt-BR.json", json.dumps({"manifest": {"newTask": "Um BR"}}))
    put("de.json", json.dumps({"manifest": {"newTask": "Eigenes"}}))
    put("nl.json", "{ broken")
    locales.forget()
    rest = ENGLISH[1][1:]
    assert shortcuts(home_screen, "sv-SE,sv;q=0.9")[:2] == ("sv", ["Ett", *rest])
    # A region with a file of its own comes before the language alone and does not leak to other regions.
    assert shortcuts(home_screen, "pt-br,pt;q=0.9")[:2] == ("pt-BR", ["Um BR", *rest])
    assert shortcuts(home_screen, "pt-PT")[:2] == ("pt", ["Um", *rest])
    # A file for a shipped language lays itself over the shipped words.
    assert shortcuts(home_screen, "de")[:2] == ("de", ["Eigenes", *GERMAN[1][1:]])
    # A broken file is no language nextasks has.
    assert shortcuts(home_screen, "nl")[:2] == ENGLISH


def test_the_words_of_the_server_are_those_of_the_interface() -> None:
    """The template of a new language is the interface's en.json: its ``manifest`` section is what a translator sees."""
    assert set(manifest_service.SHIPPED) == set(locales.nexsprachen.current().built_in)
    for language, words in manifest_service.SHIPPED.items():
        shipped = json.loads((I18N / f"{language}.json").read_text(encoding="utf-8"))["manifest"]
        assert shipped == words and set(words) == set(manifest_service.KEYS), language
