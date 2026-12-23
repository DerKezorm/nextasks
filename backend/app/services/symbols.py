"""The symbols a space, a list or an own filter can carry, in the order the picker shows them: the catalogue of the kit
(ui 1.8.0, ``frontend/src/vendor/nexui/symbolCatalogue.ts``), stored as lucide names (``shopping-cart``, ``book-open``).
A test compares the two lists.

Before 0.12.0 nextasks stored the short names of ``symbole.json`` (``nextasks-ios/docs``: ``cart``, ``book`` for the
closed book, ``open`` for the open one); 94 of them differ from the lucide name, one (``phone``, the smartphone) is a
lucide name that draws something else (the handset, before ``call``). ``migrate`` moves the stored names once. The
classic ``key`` of ui 1.7.0 bears the short name of the round one (``key-round``): a caller of the short names draws and
sends that instead.

The iPhone app of before and the programs on ``/api/v1`` of before (nexnotes' and nextime's marks of nextasks) still
speak the short names: ``/api/app/1`` and ``/api/v1`` translate both ways for a caller that does not say
``X-Nex-Symbols: lucide`` (``speaks_old``, set by ``SymbolNamesMiddleware``; ``features`` names ``lucide_symbols``)."""

from __future__ import annotations

import logging
from collections.abc import Callable
from contextvars import ContextVar
from typing import Any

from sqlalchemy import Engine, case, column, func, inspect, select, table, text, update

logger = logging.getLogger(__name__)

#: The catalogue of the kit, in its order (272 since ui 1.7.0).
SYMBOLS: tuple[str, ...] = (
    "list", "list-checks", "circle-check", "star", "heart", "bookmark", "flag", "bell", "inbox", "folder", "archive",
    "archive-x", "tag", "pin", "lightbulb", "lock", "key-round", "key", "search", "funnel", "target", "sparkles", "zap",
    "infinity", "puzzle", "gem", "crown", "shield", "link", "paperclip", "trash-2", "recycle", "info", "circle-help",
    "triangle-alert", "download", "upload", "send", "calendar-check", "house", "sofa", "bed-double", "bath",
    "shower-head", "toilet", "washing-machine", "refrigerator", "lamp", "spray-can", "hammer", "wrench", "paintbrush",
    "plug", "thermometer", "flame", "door-open", "package", "mail", "shirt", "scissors", "armchair", "fan", "blinds",
    "heater", "air-vent", "warehouse", "shopping-cart", "shopping-basket", "shopping-bag", "store", "receipt",
    "barcode", "truck", "chef-hat", "utensils", "coffee", "cooking-pot", "carrot", "apple", "fish", "wine", "beer",
    "cup-soda", "glass-water", "popcorn", "microwave", "briefcase", "layout-dashboard", "building-2", "file-text",
    "clipboard", "pen", "notebook-pen", "notepad-text", "printer", "chart-column", "chart-pie", "phone",
    "message-circle", "megaphone", "signature", "id-card", "landmark", "calculator", "presentation", "kanban", "scale",
    "graduation-cap", "book", "library-big", "backpack", "pencil-ruler", "brain", "languages", "flask-conical",
    "test-tube-diagonal", "atom", "glasses", "binoculars", "notebook", "book-open", "book-dashed", "users", "user",
    "users-round", "baby", "smile", "contact", "hand", "thumbs-up", "user-plus", "pill", "stethoscope", "hospital",
    "syringe", "heart-pulse", "bandage", "eye", "ear", "activity", "dumbbell", "footprints", "bike", "volleyball",
    "trophy", "medal", "mountain", "tent", "goal", "music", "headphones", "guitar", "mic", "gamepad-2", "dices", "film",
    "play", "tv", "ticket", "camera", "image", "palette", "drama", "newspaper", "clapperboard", "piano", "disc-3",
    "car", "plane", "train-front", "bus", "ship", "sailboat", "fuel", "square-parking", "map", "map-pin", "compass",
    "luggage", "globe", "tree-palm", "route", "tram-front", "car-taxi-front", "plug-zap", "signpost", "hotel", "leaf",
    "tree-pine", "flower", "sun", "moon", "cloud", "cloud-rain", "snowflake", "wind", "umbrella", "droplet", "earth",
    "rainbow", "waves", "bug", "sunrise", "sunset", "cloud-sun", "cloud-lightning", "tornado", "paw-print", "dog",
    "cat", "bird", "rabbit", "turtle", "laptop", "monitor", "smartphone", "tablet", "watch", "keyboard", "mouse",
    "wifi", "server", "cpu", "battery-full", "code", "code-xml", "terminal", "database", "database-backup", "settings",
    "speaker", "qr-code", "scan", "radio", "router", "network", "hard-drive", "git-branch", "banknote", "credit-card",
    "wallet", "euro", "trending-up", "percent", "dollar-sign", "bitcoin", "trending-down", "calendar", "clock",
    "alarm-clock", "timer", "hourglass", "history", "repeat", "cake", "party-popper", "gift", "circle", "square",
    "triangle", "hexagon", "plus", "hash", "at-sign", "pentagon", "octagon", "arrow-right", "arrow-up", "refresh-cw",
    "x", "minus", "equal",
)
#: The short names of before 0.12.0 that are not the lucide name, and the lucide name each became (the kit's
#: ``symbolFromAppName(name, 'nextasks')``, ``symbole.json`` column ``lucide``); every other short name is its lucide
#: name.
OLD_NAMES: dict[str, str] = {
    "aircon": "air-vent", "alarm": "alarm-clock", "arrowright": "arrow-right", "arrowup": "arrow-up", "at":
    "at-sign", "authority": "landmark", "bag": "shopping-bag", "ball": "volleyball", "basket": "shopping-basket",
    "battery": "battery-full", "beach": "tree-palm", "bed": "bed-double", "bolt": "zap", "books": "library-big",
    "branch": "git-branch", "call": "phone", "card": "credit-card", "cart": "shopping-cart", "charging": "plug-zap",
    "chart": "chart-column", "chat": "message-circle", "check": "circle-check", "checklist": "list-checks", "chip":
    "cpu", "clapper": "clapperboard", "cleaning": "spray-can", "computer": "laptop", "cooking": "cooking-pot",
    "cross": "x", "deadline": "calendar-check", "decline": "trending-down", "desktop": "monitor", "dice": "dices",
    "disc": "disc-3", "doctor": "stethoscope", "document": "file-text", "dollar": "dollar-sign", "door":
    "door-open", "drive": "hard-drive", "drop": "droplet", "family": "users-round", "filter": "funnel", "food":
    "utensils", "fridge": "refrigerator", "game": "gamepad-2", "garage": "warehouse", "growth": "trending-up",
    "health": "pill", "id": "id-card", "idea": "lightbulb", "invite": "user-plus", "key": "key-round", "lab":
    "flask-conical", "location": "map-pin", "money": "banknote", "note": "notebook-pen", "office": "building-2",
    "open": "book-open", "paint": "paintbrush", "parking": "square-parking", "partlysunny": "cloud-sun", "party":
    "cake", "people": "users", "person": "user", "pet": "paw-print", "phone": "smartphone", "pie": "chart-pie",
    "plant": "leaf", "popper": "party-popper", "pulse": "heart-pulse", "qr": "qr-code", "question": "circle-help",
    "rain": "cloud-rain", "refresh": "refresh-cw", "ruler": "pencil-ruler", "run": "footprints", "school":
    "graduation-cap", "shower": "shower-head", "snow": "snowflake", "sport": "dumbbell", "storm": "cloud-lightning",
    "suitcase": "luggage", "takeaway": "cup-soda", "taxi": "car-taxi-front", "theater": "drama", "thumbsup":
    "thumbs-up", "tools": "hammer", "train": "train-front", "tram": "tram-front", "trash": "trash-2", "tree":
    "tree-pine", "warning": "triangle-alert", "washer": "washing-machine", "water": "glass-water",
}

#: The other way, for a caller that still speaks the short names. ``chef-hat`` had no short name: it goes as it is (an
#: app of before draws its own fallback for it).
TO_OLD: dict[str, str] = {new: old for old, new in OLD_NAMES.items()}

#: The mark that says the stored names are lucide names (written by ``migrate``, once), in the table ``upkeep``: what
#: the start did once, apart from ``settings`` (a start adds no row there, ``test_bestand``).
MIGRATED = "symbol_names"
LUCIDE = "lucide"
#: The tables whose column ``icon`` holds a symbol.
TABLES = ("spaces", "lists", "filters")

#: The header with which a caller says it speaks lucide names.
HEADER = "x-nex-symbols"
#: The word in ``features`` of ``/api/app/1/me``, ``/api/app/1/hello`` and ``/api/v1/me``.
FEATURE = "lucide_symbols"
#: True while a call of a caller of the short names is answered (``/api/app/1`` or ``/api/v1`` without ``HEADER``).
speaks_old: ContextVar[bool] = ContextVar("speaks_old", default=False)


def from_old(name: str) -> str:
    """The lucide name of a short name of before 0.12.0 (one that was never different stays as it is)."""
    return OLD_NAMES.get(name, name)


def to_old(name: str) -> str:
    """The short name of before 0.12.0 for a lucide name, for a caller that still speaks them."""
    return TO_OLD.get(name, name)


def from_caller(name: Any) -> Any:
    """A symbol as a caller sends it: translated when it speaks the short names, else as it came."""
    if not isinstance(name, str) or not speaks_old.get():
        return name
    return from_old(name)


def old_names_out(value: Any) -> Any:
    """Every ``icon`` in an answer as a caller of the short names knows it (nested in lists and objects). Under
    ``/api/app/1`` and ``/api/v1`` only spaces, lists and filters carry an ``icon``."""
    if isinstance(value, dict):
        return {key: (to_old(item) if key == "icon" and isinstance(item, str) else old_names_out(item))
                for key, item in value.items()}
    if isinstance(value, list):
        return [old_names_out(item) for item in value]
    return value


def migrate(engine: Engine, backup: Callable[[], Any] | None = None) -> int:
    """0.12.0: the stored symbols become lucide names, once (``MIGRATED``). A database with a name to rename is backed
    up first (``backup``, the update kind of the backups); a new one is only marked. Answers how many rows changed.
    A restored backup of an older version has no mark and is moved at the start that swaps it in."""
    inspector = inspect(engine)
    if not inspector.has_table("settings"):
        return 0
    with engine.begin() as connection:
        connection.execute(text("CREATE TABLE IF NOT EXISTS upkeep (key VARCHAR(64) PRIMARY KEY, value TEXT NOT NULL)"))
        done = connection.execute(text("SELECT 1 FROM upkeep WHERE key = :key"), {"key": MIGRATED}).first()
    if done is not None:
        return 0
    tables = [table(name, column("icon")) for name in TABLES if inspector.has_table(name)]
    with engine.connect() as connection:
        due = sum(connection.execute(select(func.count()).select_from(rows).where(rows.c.icon.in_(OLD_NAMES)))
                  .scalar_one() for rows in tables)
    if due and backup is not None:
        # The way back if the renaming goes wrong: the whole state before it.
        backup()
    changed = 0
    with engine.begin() as connection:
        for rows in tables:
            # One statement per table: each name is read once, so ``phone`` (the smartphone, now ``smartphone``) and
            # ``call`` (now ``phone``) cannot run into each other.
            moved = connection.execute(update(rows).where(rows.c.icon.in_(OLD_NAMES))
                                       .values(icon=case(OLD_NAMES, value=rows.c.icon)))
            changed += moved.rowcount or 0
        connection.execute(text("INSERT INTO upkeep (key, value) VALUES (:key, :value)"),
                           {"key": MIGRATED, "value": LUCIDE})
    if changed:
        logger.info("Symbols renamed to lucide names count=%s", changed)
    return changed
