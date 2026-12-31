"""The manifest of the installed app, in the language of the browser.

A long press on the app's symbol (Android) or a right click on it (a desktop) shows its shortcuts, "New task" and
"Today"; those names and the description come in the first language of the browser's ``Accept-Language`` that nextasks
has: the ones it ships and those the operator added (``services/locales.py``). Anything else gets English. The rest of
the manifest is the file of the built interface, unchanged.

The words for the shipped languages are the ones under ``manifest`` in the interface's ``de.json``, ``en.json`` and
``fr.json`` (a test holds them the same). A language file of the operator may bring its own ``manifest`` texts, also
for a shipped language, as for every other text; what it leaves out comes from English (or from the shipped language
it lays itself over).
"""

from __future__ import annotations

import copy
from typing import Any

from . import locales

FALLBACK = "en"
KEYS = ("description", "newTask", "today")
SHIPPED: dict[str, dict[str, str]] = {
    "de": {"description": "Aufgaben für Familien und kleine Gruppen.",
           "newTask": "Neue Aufgabe", "today": "Heute"},
    "en": {"description": "Tasks for families and small groups.",
           "newTask": "New task", "today": "Today"},
    "fr": {"description": "Des tâches pour les familles et les petits groupes.",
           "newTask": "Nouvelle tâche", "today": "Aujourd’hui"},
    "es": {"description": "Tareas para familias y grupos pequeños.",
           "newTask": "Tarea nueva", "today": "Hoy"},
}
#: The shortcuts by their address: which word names them.
SHORTCUTS = {"/today?reminder=new": "newTask", "/today": "today"}
#: A name on the home screen; longer is no name but a mistake in a file.
MAX_TEXT = 120


def choose(accept_language: str) -> str:
    """The first language of the browser that nextasks has (``pt-BR``, else ``pt``), else English."""
    return locales.best_match(accept_language, locales.codes()) or FALLBACK


def texts(language: str) -> dict[str, str]:
    """The words for ``language``: the operator's file over the shipped words, English for what neither has."""
    words = {**SHIPPED[FALLBACK], **SHIPPED.get(language, {})}
    try:
        section = locales.load(language).get("manifest")
    except (OSError, ValueError):  # no file of the operator for it, or none that can be used
        return words
    if isinstance(section, dict):
        for key in KEYS:
            value = section.get(key)
            if isinstance(value, str) and value.strip() and len(value) <= MAX_TEXT:
                words[key] = value.strip()
    return words


def localized(base: dict[str, Any], language: str) -> dict[str, Any]:
    """The manifest of the built interface with the words of ``language``."""
    words = texts(language)
    manifest = copy.deepcopy(base)
    manifest["lang"] = language
    manifest["description"] = words["description"]
    for shortcut in manifest.get("shortcuts") or []:
        key = SHORTCUTS.get(shortcut.get("url", "")) if isinstance(shortcut, dict) else None
        if key:
            shortcut["name"] = words[key]
            if "short_name" in shortcut:
                shortcut["short_name"] = words[key]
    return manifest
