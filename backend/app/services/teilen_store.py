"""The shared module teilen (``vendor/nexteilen``) over nextasks' own tables: a space is the thing, ``members`` holds
who has it at which level, the accounts are the people.

A space has no owner (plan "Teilen – Modul", T3): the people with ``manage`` share it, and the last of them stays
while others are in it. Alone in a space, its last person may leave it (``alone_may_leave``, teilen 0.1.1): the space
then waits 30 days for nobody and goes (``spaces.leave``), as "Leave the space" always did. The space "Private" of an
account is never shared and never left. There are two levels, ``edit`` (lists, sections, tasks) and ``manage``
(that, and sharing, renaming, deleting the space); no guest link (decision 7).

The levels are the module's names since 0.10.0; before they were ``member`` and ``manager``. ``migrate_levels`` turns
stored rows over once at start (``db.init_db``, after a restored backup too). The app interface ``/api/app/1`` keeps
the old words for the iPhone app of before (``models.CONTRACT_ROLES``, ``records.contract_role``).

Sharing with an account makes it a member at once (``spaces.join``: it gets the whole space at its next sync, the others
hear of it as of somebody who came through an invitation); taking it back or leaving is ``spaces.leave`` (it hears that
everything of the space went, falls out of every ``assignees``). The module adds the mail "X shared Y with you" (on
from the start, switched off per person as the event ``shared`` by mail on My account › Notifications, ``share_mail``)
and the people of the server with their pictures, never their addresses. Invitations into a space are no more in the
page (decision 6); the routes of the iPhone app of before stay (``routers/app1.py``).
"""

from __future__ import annotations

import logging
from collections.abc import Iterator
from datetime import tzinfo
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import HTTPException, Request
from sqlalchemy import Engine, select, text
from sqlalchemy.orm import Session

from ..models import LEGACY_ROLES, MANAGER, SPACE_MEMBER, Account, Member, Space
from ..vendor import nexpost, nexteilen
from . import accounts, clock, cursor, records, settings_service, spaces

logger = logging.getLogger("nextasks.sharing")

KIND = "space"
LEVELS = (SPACE_MEMBER, MANAGER)


def _space_id(text: str) -> str:
    """A space's id from a route: a UUID, else no space (``share_not_found``)."""
    if not records.is_uuid(text):
        raise ValueError(text)
    return text


def configure() -> None:
    nexteilen.configure(nexteilen.AppConfig(
        app_name="nextasks",
        kinds=(nexteilen.Kind(
            KIND,
            levels=LEVELS,
            guest=False,
            phrase={"de": "den Bereich „{name}“", "en": "the space “{name}”", "fr": "l’espace « {name} »",
                    "es": "el espacio «{name}»"},
            thing_id=_space_id,
            alone_may_leave=True,
        ),),
    ))


# --- The levels of before -------------------------------------------------------------------------------------------


def migrate_levels(engine: Engine) -> int:
    """Stored levels of before 0.10.0 (``manager``, ``member``) become the module's (``manage``, ``edit``), once; a
    backup comes first when there is anything to turn. Nothing else changes: who is in which space stays. Returns the
    rows turned (0 on every later start)."""
    old = tuple(LEGACY_ROLES)
    with engine.connect() as connection:
        waiting = connection.execute(
            text("SELECT COUNT(*) FROM members WHERE role IN (:first, :second)"),
            {"first": old[0], "second": old[1]}).scalar_one()
    if not waiting:
        return 0
    from . import backups

    backups.create(kind=backups.UPDATE, note="before the levels of sharing")
    turned = 0
    with engine.begin() as connection:
        for before, after in LEGACY_ROLES.items():
            turned += connection.execute(text("UPDATE members SET role = :after WHERE role = :before"),
                                         {"after": after, "before": before}).rowcount or 0
    logger.info("Levels of sharing taken over rows=%s", turned)
    return turned


# --- The store --------------------------------------------------------------------------------------------------


class TeilenStore:
    """``nexteilen.Store`` inside one session. ``app`` true under ``/api/app/1``: the pictures' addresses are the app's
    (a device opens no way of the browser). ``base`` the server's address for the button of the mail."""

    def __init__(self, db: Session, *, base: str = "", app: bool = False) -> None:
        self.db = db
        self.base = base.rstrip("/")
        self.app = app
        self._post: Any = None
        self._queued = False

    # --- Things and shares --------------------------------------------------------------------------------------

    def _space(self, thing_id: Any) -> Space | None:
        if not records.is_uuid(str(thing_id)):
            return None
        space = self.db.get(Space, str(thing_id))
        return space if space is not None and space.deleted_at is None else None

    def thing(self, kind: str, thing_id: Any) -> nexteilen.Thing | None:
        if kind != KIND:
            return None
        space = self._space(thing_id)
        if space is None:
            return None
        # "Private" is one account's own: never shared (``share_not_shareable`` for its account).
        return nexteilen.Thing(kind=KIND, id=space.id, name=space.name, owner=None,
                               levels=() if space.private else None, guest=False, link=f"/?space={space.id}")

    def shares(self, kind: str, thing_id: Any) -> list[nexteilen.Share]:
        # A deleted space lists nobody: it went for all its members at once, nobody leaves it afterwards (teilen 0.1.1
        # lets people leave a thing in the trash only where the store lists their shares there).
        if self._space(thing_id) is None:
            return []
        rows = self.db.execute(
            select(Member).join(Account, Account.id == Member.account_id)
            .where(Member.space_id == str(thing_id), Account.deleted_at.is_(None))
            .order_by(Member.joined_at, Member.account_id)).scalars()
        return [nexteilen.Share(account=row.account_id, level=LEGACY_ROLES.get(row.role, row.role),
                                since=row.joined_at) for row in rows]

    def set_share(self, kind: str, thing_id: Any, account: Any, level: str, change: nexteilen.Change) -> None:
        # Under the write lock up to the commit, as every writer of things (``services/cursor.py``); the mail the
        # module adds afterwards goes with the route's last commit.
        with cursor.WRITE_LOCK:
            space = self._space(thing_id)
            joined = self.db.get(Account, int(account))
            if space is None or joined is None:
                return
            member = self.db.get(Member, (space.id, joined.id))
            if member is None:
                spaces.join(self.db, space, joined.id, level)
                accounts.tell_joined(self.db, space, joined)
                logger.info("Space shared space_id=%s account_id=%s level=%s by=%s", space.id, joined.id, level,
                            change.by)
            elif member.role != level:
                spaces.set_role(self.db, member, level)
                logger.info("Level changed space_id=%s account_id=%s level=%s by=%s", space.id, joined.id, level,
                            change.by)
            self.db.commit()
        cursor.touched_everybody()

    def remove_share(self, kind: str, thing_id: Any, account: Any, change: nexteilen.Change) -> None:
        with cursor.WRITE_LOCK:
            space = self._space(thing_id)
            if space is None:
                return
            spaces.leave(self.db, space, int(account), now_ms=clock.now_ms())
            self.db.commit()
        cursor.touched_everybody()
        logger.info("%s space_id=%s account_id=%s by=%s", "Space left" if change.left else "Share taken back",
                    space.id, account, change.by)

    # --- People -----------------------------------------------------------------------------------------------

    def _person(self, row: Account) -> nexteilen.Person:
        gone = row.deleted_at is not None or row.blocked_at is not None
        picture = ""
        if row.avatar_at is not None and not gone:
            stamp = row.avatar_at.isoformat()
            picture = (f"/api/app/1/people/{row.id}/avatar?v={stamp}" if self.app
                       else f"/api/avatars/{row.id}?v={stamp}")
        return nexteilen.Person(id=row.id, name=row.display_name or row.name, picture=picture, blocked=gone)

    def people(self) -> list[nexteilen.Person]:
        return [self._person(row) for row in self.db.scalars(select(Account).where(Account.deleted_at.is_(None)))]

    def person(self, account: Any) -> nexteilen.Person | None:
        row = self.db.get(Account, int(account)) if str(account).lstrip("-").isdigit() else None
        return self._person(row) if row is not None else None

    def person_by_address(self, address: str) -> nexteilen.Person | None:
        from .konten_store import KontenStore

        living = [self.db.get(Account, int(row.id)) for row in KontenStore(self.db).find_by_email(address)]
        rows = [row for row in living if row is not None and row.deleted_at is None]
        return self._person(rows[0]) if len(rows) == 1 else None

    # --- Guest links (none in nextasks, decision 7) -------------------------------------------------------------

    def guest_link(self, kind: str, thing_id: Any) -> nexteilen.GuestLink | None:
        return None

    def save_guest_link(self, kind: str, thing_id: Any, link: nexteilen.GuestLink) -> None:
        raise RuntimeError("nextasks has no guest links")

    def remove_guest_link(self, kind: str, thing_id: Any) -> None:
        return None

    def guest_link_by_hash(self, token_hash: str) -> tuple[str, Any, nexteilen.GuestLink] | None:
        return None

    def guest_links_allowed(self) -> bool:
        return False

    def seal(self, text: str) -> str:
        raise RuntimeError("nextasks has no guest links")

    def unseal(self, sealed: str) -> str:
        return ""

    def time_zone(self, account: Any) -> tzinfo:
        row = self.db.get(Account, int(account))
        name = (row.timezone if row is not None else "") or clock.zone_name()
        try:
            return ZoneInfo(name)
        except (ZoneInfoNotFoundError, ValueError):
            return ZoneInfo("UTC")

    def base_url(self) -> str:
        return self.base

    # --- Mail ---------------------------------------------------------------------------------------------------

    def _post_store(self) -> Any:
        if self._post is None:
            from .post_store import PostStore

            self._post = PostStore(self.db)
        return self._post

    def share_mail(self, account: Any) -> bool:
        """Whether the account wants the mail "X shared Y with you" (teilen 0.1.3, decision 8): the event ``shared`` by
        mail on My account › Notifications, on from the start (``notifyprefs``)."""
        from . import notifyprefs

        if not str(account).lstrip("-").isdigit():
            return True
        return notifyprefs.is_on(self.db, int(account), "shared", "mail")

    def notify(self, account: Any) -> Any:
        # Where the mail goes (address, language, mail server); whether it goes asks ``share_mail`` before.
        return self._post_store().recipient(account)

    def send(self, letter: Any) -> None:
        nexpost.outbox.queue(self._post_store(), letter)
        self._queued = True

    def commit(self) -> None:
        self.db.commit()
        if self._queued:
            # The mail goes with the route's commit; the outbox looks at once, not at its next round.
            from . import outbox

            self._queued = False
            outbox.wake()


# --- The dependencies of the routes ---------------------------------------------------------------------------------


def _store(request: Request, *, app: bool) -> Iterator[TeilenStore]:
    from ..db import SessionLocal

    with SessionLocal() as db:
        base = settings_service.public_url(db) or str(request.base_url).rstrip("/")
        yield TeilenStore(db, base=base, app=app)


def browser_store(request: Request) -> Iterator[TeilenStore]:
    yield from _store(request, app=False)


def app_store(request: Request) -> Iterator[TeilenStore]:
    yield from _store(request, app=True)


def viewer_of(account: Account) -> nexteilen.Viewer:
    from ..models import OPERATOR

    return nexteilen.Viewer(id=account.id, operator=account.role == OPERATOR,
                            language=account.language or account.browser_language or "")


def browser_viewer(request: Request) -> nexteilen.Viewer:
    from ..deps import require_account

    return viewer_of(require_account(request))


def app_viewer(request: Request) -> nexteilen.Viewer:
    from ..routers.app1 import caller

    return viewer_of(caller(request).account)


def _refusal(code: str, message: str, status: int, field: str = "") -> HTTPException:
    """The module's refusals in nextasks' form (``{"detail": {"code", "message"}}``, ``fields`` as the app has it)."""
    from ..errors import error

    return error(code, message, status, **({"fields": [field]} if field else {}))


def routers() -> list[Any]:
    """The module's routes, for the page (``/api/sharing``, session) and the app (``/api/app/1/sharing``, the device's
    key or the session, as every route there)."""
    from ..vendor.nexteilen import api

    return [
        api.router(viewer=browser_viewer, store=browser_store, prefix="/api/sharing", error=_refusal),
        api.router(viewer=app_viewer, store=app_store, prefix="/api/app/1/sharing", error=_refusal),
    ]
