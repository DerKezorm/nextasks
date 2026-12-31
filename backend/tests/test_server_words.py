"""The words the server says itself (mails, notifications, reports, the insights, the names of a new private space,
requests of AI programs) exist in every language nextasks ships.

Most of the texts are the page's; these stand in dictionaries by language next to the code that says them, and a new
language forgets them easily: French was offered and they stayed English. The dictionaries are read from the source,
so one that is added later is checked as well.
"""

from __future__ import annotations

import ast
import re
from datetime import date
from pathlib import Path
from typing import Any

import pytest
from sqlalchemy import update

from app.db import SessionLocal
from app.models import Account
from app.routers.auth import SHIPPED
from app.services import messages, spaces

from .sync_helpers import make_list, make_reminder, person, shared_space
from .test_notifications import Postbox, confirmed, mail_server, postbox, send_all, text_of, turn_on  # noqa: F401

ROOT = Path(__file__).resolve().parents[2]
APP = ROOT / "backend" / "app"
FRONTEND = ROOT / "frontend" / "src"
LANGUAGES = SHIPPED
PLACEHOLDER = re.compile(r"\{\{?(\w+)\}?\}")


def dictionaries(source: str) -> list[tuple[int, dict[str, ast.expr]]]:
    """Every dictionary by language in a source: a literal with the keys ``de`` and ``en``."""
    found = []
    for node in ast.walk(ast.parse(source)):
        if isinstance(node, ast.Dict):
            entries = {key.value: value for key, value in zip(node.keys, node.values, strict=True)
                       if isinstance(key, ast.Constant) and isinstance(key.value, str)}
            if {"de", "en"} <= set(entries):
                found.append((node.lineno, entries))
    return found


def shape(value: ast.expr) -> Any:
    """What has to be the same in every language: the keys, how many texts, and the placeholders of each. ``x_dative``
    is ``x`` in another case, which one language needs and another does not."""
    if isinstance(value, ast.Dict):
        return {key.value: shape(entry) for key, entry in zip(value.keys, value.values, strict=True)
                if isinstance(key, ast.Constant)}
    if isinstance(value, (ast.Tuple, ast.List)):
        return [shape(entry) for entry in value.elts]
    if isinstance(value, ast.Constant) and isinstance(value.value, str):
        return {name.removesuffix("_dative") for name in PLACEHOLDER.findall(value.value)}
    return None


def problems(source: str, languages: tuple[str, ...] = LANGUAGES) -> list[str]:
    said = []
    for line, entries in dictionaries(source):
        for language in languages:
            if language not in entries:
                said.append(f"{line}: no {language}")
            elif shape(entries[language]) != shape(entries["en"]):
                said.append(f"{line}: {language} differs from en")
    return said


def test_every_dictionary_of_the_server_has_every_shipped_language():
    counted, said = 0, []
    for path in sorted(APP.rglob("*.py")):
        if "vendor" in path.parts:
            continue
        source = path.read_text(encoding="utf-8")
        counted += len(dictionaries(source))
        said += [f"{path.relative_to(APP)}:{entry}" for entry in problems(source)]
    assert said == []
    # The reading finds them: the ones there were on 29.12.2026, and not a handful by accident.
    assert counted >= 30


@pytest.mark.parametrize("source", [
    'A = {"de": "Kopie", "en": "Copy"}',
    'A = {"de": {"a": "x", "b": "y"}, "en": {"a": "x", "b": "y"}, "fr": {"a": "x"}}',
    'A = {"de": "von {name}", "en": "by {name}", "fr": "par {nom}"}',
    'A = {"de": ("a", "{key}"), "en": ("a", "{key}"), "fr": ("a", "")}',
])
def test_the_guard_sees_a_missing_language_a_missing_key_and_another_placeholder(source):
    assert problems(source, ("de", "en", "fr"))


def test_the_lists_of_shipped_languages_agree():
    assert set(SHIPPED) == set(LANGUAGES)
    assert {path.stem for path in (FRONTEND / "i18n").glob("??.json")} == set(LANGUAGES)


# --- What people of each language get -----------------------------------------------------------------------------------


@pytest.mark.parametrize("language", LANGUAGES)
def test_an_account_gets_the_words_of_its_language(language: str) -> None:
    tag = f"{language}-{language.upper()}"
    assert spaces.language_of(Account(language="", browser_language=tag)) == language
    assert spaces.language_of(Account(language=language, browser_language="de")) == language


def test_a_language_the_server_has_no_words_in_gets_english() -> None:
    assert spaces.language_of(Account(language="nl", browser_language="de")) == "en"
    assert spaces.language_of(Account(language="", browser_language="")) == "en"


@pytest.mark.parametrize("language", LANGUAGES)
def test_a_day_is_written_as_the_language_does(language: str) -> None:
    day = date(2026, 12, 9)
    assert messages.day_label(day, language) == {
        "de": "Mi, 9.12.", "en": "Wed, Dec 9", "fr": "mer. 9 déc.",
        "es": "mié, 9 dic"}[language]
    assert messages.long_day(day, language) == {
        "de": "Mittwoch, 9.12.2026", "en": "Wednesday, Dec 9, 2026", "fr": "Mercredi 9 décembre 2026",
        "es": "Miércoles, 9 de diciembre de 2026"}[language]
    until = messages.invite(language, base="https://tasks.example.com", link="https://tasks.example.com/invite/x",
                            by="Robin", space=None, until=day)
    assert {"de": "bis 09.12.2026", "en": "until 2026-12-09", "fr": "jusqu’au 09/12/2026",
            "es": "hasta el 09/12/2026"}[language] in until.text


def test_the_first_of_a_month_is_the_first_in_french() -> None:
    assert messages.day_label(date(2026, 5, 1), "fr") == "ven. 1er mai"
    assert messages.long_day(date(2026, 8, 1), "fr") == "Samedi 1er août 2026"


def test_a_french_account_reads_french_from_the_server(postbox: type[Postbox]) -> None:  # noqa: F811
    account, browser = person("robin")
    with SessionLocal() as db:
        db.execute(update(Account).where(Account.id == account.id).values(language="fr"))
        db.commit()
    before = {entry["kind"]: entry for entry in browser.get("/api/notify").json()["channels"]}
    assert (before["mail"]["name"], before["mail"]["summary"]) == ("E-mail", "Pas de messagerie")
    mail_server()
    confirmed(browser, postbox, "robin@example.test")
    turn_on(browser, "assigned")
    _alex, alex = person("alex")
    chores = make_list(alex, shared_space(alex, browser), "Chores")
    make_reminder(alex, chores, "Take the bins out", assignees=[account.id], due_date="2026-12-09")
    assert send_all() == 1
    mail = postbox.sent[-1]
    assert (mail["To"], mail["Subject"]) == ("robin@example.test", "alex vous a attribué une tâche")
    assert "alex vous a attribué « Take the bins out »." in text_of(mail) and "mer. 9 déc." in text_of(mail)
