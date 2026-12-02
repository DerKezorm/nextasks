"""SQLite connection and the addition of new columns at start.

There is no Alembic. New tables come from ``create_all``, new columns from ``_add_missing_columns``.
Renaming or dropping never happens automatically.
"""

from __future__ import annotations

import logging
import re
import unicodedata
from collections.abc import Iterator
from enum import Enum
from typing import Any

from sqlalchemy import create_engine, event, inspect, text
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import NullPool

from . import (
    models_accounts,  # noqa: F401  (its tables belong to the schema of every start)
    models_connect,  # noqa: F401  (the connections with other nex apps, verbinden 0.1.1)
    models_immich,  # noqa: F401  (the table of the shared module immich)
    models_mcp,  # noqa: F401  (the tables of the AI tools, mcp 1.1.0)
)
from .config import get_settings
from .models import Base

logger = logging.getLogger("nextasks.db")

_settings = get_settings()
_settings.data_dir.mkdir(parents=True, exist_ok=True)

#: How long a write waits for another one to finish. Every writer keeps its transactions short; this is the margin
#: for a slow disk, not a wait anybody should see.
BUSY_SECONDS = 15

# No pool with an upper bound: with the default pool the sixteenth concurrent request would block the event
# loop waiting for a connection. Opening a SQLite connection costs a fraction of a millisecond.
engine = create_engine(
    f"sqlite:///{_settings.database_path}",
    connect_args={"check_same_thread": False, "timeout": BUSY_SECONDS},
    poolclass=NullPool,
    # A failed statement names its values in the exception, and exceptions reach the log: never note texts or hashes.
    hide_parameters=True,
)


@event.listens_for(engine, "connect")
def _pragmas(dbapi_connection: Any, _record: Any) -> None:
    cursor = dbapi_connection.cursor()
    cursor.execute("PRAGMA journal_mode=WAL")
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute(f"PRAGMA busy_timeout={BUSY_SECONDS * 1000}")
    cursor.execute("PRAGMA synchronous=NORMAL")
    cursor.close()
    # SQLite's own lower() and LIKE fold only ASCII: "Ä" never met "ä". This folds like ``paths.fold``.
    dbapi_connection.create_function("nx_fold", 1, _fold, deterministic=True)
    dbapi_connection.create_function("nx_sort", 1, _sort, deterministic=True)


def _fold(value: Any) -> str | None:
    return None if value is None else unicodedata.normalize("NFC", str(value)).casefold()


#: A run of digits, compared by its value.
_DIGITS = re.compile(r"\d+")


def sort_key(value: str) -> str:
    """A text as a reader sorts it: case and accents only break ties (`Ärger` with the A, not after `Zodiac`), and
    numbers as numbers (`Topic 2` before `Topic 10`, review P4.15)."""
    folded = unicodedata.normalize("NFKD", value.casefold())
    plain = "".join(char for char in folded if not unicodedata.combining(char)).replace("ß", "ss")
    natural = _DIGITS.sub(lambda found: found.group().zfill(20), plain)
    return f"{natural}\x00{value.casefold()}"


def _sort(value: Any) -> str | None:
    return None if value is None else sort_key(str(value))


SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Iterator[Session]:
    with SessionLocal() as session:
        yield session


#: Tables only the nextasks before November 2026 had. Its data do not move over (there was no release, only test
#: data): a data folder holding them is refused at start, so that nothing of it is quietly thrown away.
OLD_TABLES = ("task_lists", "tasks", "handovers", "teams", "absences", "memberships")


class OldDatabase(RuntimeError):
    """The data folder holds a database of the old nextasks."""


def refuse_old_database() -> None:
    inspector = inspect(engine)
    found = [name for name in OLD_TABLES if inspector.has_table(name)]
    if found:
        raise OldDatabase(
            f"The data folder holds a database of the old nextasks ({', '.join(found)}). This version starts with a "
            f"new one and does not take the old data over. Move {_settings.database_path} away (or point "
            "NEXTASKS_DATA_DIR at an empty folder) and start again."
        )


def init_db() -> None:
    refuse_old_database()
    # The first start of the shared account module 1.1.0 is the one that adds the column ``theme``: then the addresses
    # of before are marked proven once (``konten_wanderung``, decided E23).
    inspector = inspect(engine)
    first_110 = inspector.has_table("accounts") and "theme" not in {
        column["name"] for column in inspector.get_columns("accounts")}
    Base.metadata.create_all(engine)
    _add_missing_columns()
    # create_all makes the indexes of new tables only; one added to an existing table comes here.
    for table in Base.metadata.sorted_tables:
        for table_index in table.indexes:
            table_index.create(engine, checkfirst=True)
    # What the shared account module needs of a database of an older version (only adding).
    from .services import konten_wanderung

    konten_wanderung.run(engine, first_110=first_110)
    # The levels of a space by the names of the module teilen (0.10.0: ``manager`` → ``manage``, ``member`` → ``edit``).
    from .services import teilen_store

    teilen_store.migrate_levels(engine)
    # 0.12.0, ui 1.6.0: the stored symbols become lucide names, once, with a backup before.
    from .services import symbols

    symbols.migrate(engine, backup=_backup_before_symbols)
    # The record of completions, filled once from what is done already (``services/completions.py``).
    from .services import completions

    completions.fill_once()


def _backup_before_symbols() -> None:
    from .services import backups

    backups.create(kind=backups.UPDATE, note="before renaming symbols")


def _sql_literal(value: Any) -> str:
    if isinstance(value, bool):
        return "1" if value else "0"
    if isinstance(value, int | float):
        return str(value)
    if isinstance(value, Enum):
        value = value.value
    return "'" + str(value).replace("'", "''") + "'"


def _add_missing_columns() -> None:
    inspector = inspect(engine)
    missing = [
        column
        for table in Base.metadata.sorted_tables
        if inspector.has_table(table.name)
        for column in table.columns
        if column.name not in {existing["name"] for existing in inspector.get_columns(table.name)}
    ]
    if missing:
        # A schema change is the moment a backup is worth most: the way back if the new version goes wrong.
        from .services import backups

        backups.create(kind=backups.UPDATE, note="before adding columns")
    with engine.begin() as connection:
        for table in Base.metadata.sorted_tables:
            existing = {column["name"] for column in inspector.get_columns(table.name)}
            for column in table.columns:
                if column.name in existing:
                    continue
                default = None
                if column.default is not None and not callable(column.default.arg):
                    default = column.default.arg
                if not column.nullable and default is None:
                    raise RuntimeError(
                        f"Column {table.name}.{column.name} is required but has no default. "
                        "Give it a default before starting."
                    )
                column_type = column.type.compile(dialect=engine.dialect)
                statement = f'ALTER TABLE "{table.name}" ADD COLUMN "{column.name}" {column_type}'
                if default is not None:
                    statement += f" DEFAULT {_sql_literal(default)}"
                connection.execute(text(statement))
                logger.info("Added column name=%s", f"{table.name}.{column.name}")
