"""The operator's own languages: JSON files in ``<data_dir>/locales`` (``NEXTASKS_LOCALES_DIR``), now the shared
module ``nexsprachen`` (sprachen 1.0.0, E51). English, German, French and Spanish ship inside the frontend; every
further language is one file named after its code (``nl.json``, ``pt-BR.json``), and a file for ``en`` or ``de`` lays
its texts over the shipped ones. The folder stayed where it was, so files of before count as they did.

Configured here, once, when anything first imports this module; the names of before (``available``, ``load``,
``valid_code``, ``save``, ``remove``, ``forget``, ``MAX_BYTES`` …) come from the module unchanged.
"""

from __future__ import annotations

import re
from pathlib import Path

from ..config import get_settings
from ..vendor import nexsprachen
from ..vendor.nexsprachen import *  # the names of before, from the module


def _folder() -> Path:
    folder = get_settings().locales_dir
    assert folder is not None  # the settings fill it in: <data_dir>/locales
    return folder


CONFIG = nexsprachen.configure(nexsprachen.AppConfig(
    app_name="nextasks",
    folder=_folder,
    built_in={"de": "Deutsch", "en": "English", "fr": "Français", "es": "Español"},
    # The template comes from the page, which knows the English texts (as nexnotes).
))


def start() -> int:
    """At the app's start (``main.lifespan``): the module's settings once more, and right after them away with what a
    stopped upload left in the folder (hidden ``.part`` files only, E52). Returns how many it removed."""
    nexsprachen.configure(CONFIG)
    return nexsprachen.tidy_at_start()


def codes() -> set[str]:
    """Every language nextasks speaks: built in, and every usable file of the operator."""
    return {entry.code for entry in nexsprachen.languages()}


# --- The browser's languages ------------------------------------------------------------------------------------------

#: How much of ``Accept-Language`` is read. A browser sends well under 200 characters; every entry within this counts.
MAX_ACCEPT = 4096
#: A language range: a language, then subtags of letters and digits (``de``, ``pt-BR``, ``zh-Hant-TW``).
_RANGE = re.compile(r"^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8})*$")


def _weight(params: list[str]) -> float | None:
    """The weight among the parameters of an entry: ``q`` in any case and at any place (1 without one). None when the
    weight is not a number from 0 to 1: such an entry is broken and counts not at all."""
    for param in params:
        name, _, value = param.partition("=")
        if name.strip().lower() != "q":
            continue
        try:
            weight = float(value.strip())
        except ValueError:
            return None
        return weight if 0 <= weight <= 1 else None
    return 1.0


def accepted(header: str) -> list[str]:
    """The languages of ``Accept-Language`` by their weight, the order of the header among equal weights. ``*``, a
    weight of 0 and broken entries are left out."""
    found: list[tuple[float, int, str]] = []
    for position, part in enumerate((header or "")[:MAX_ACCEPT].split(",")):
        code, *params = part.split(";")
        code = code.strip()
        weight = _weight(params)
        if weight and code != "*" and _RANGE.match(code):
            found.append((-weight, position, code))
    return [code for _weight, _position, code in sorted(found)]


def _canonical(subtags: list[str]) -> str:
    """``PT-br`` as ``pt-BR``, ``zh-hant`` as ``zh-Hant``: the way the files are named."""
    out = [subtags[0].lower()]
    for tag in subtags[1:]:
        out.append(tag.upper() if len(tag) == 2 else tag.title() if len(tag) == 4 else tag.lower())
    return "-".join(out)


def best_match(header: str, known: set[str]) -> str:
    """The first language of the browser that is in ``known``: with its region or script (``pt-BR``), else the
    language alone (``pt``). Empty when none is."""
    for code in accepted(header):
        subtags = code.split("-")
        for size in range(len(subtags), 0, -1):
            candidate = _canonical(subtags[:size])
            if candidate in known:
                return candidate
    return ""
