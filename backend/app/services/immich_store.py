"""The shared module immich (``vendor/neximmich``) over nextasks' own tables and settings: "Aus Immich" beside "Add
file" in a task's details.

- **The operator's settings** are ``immich_allowed`` (off on a new server) and ``immich_address`` in the settings; the
  right per account is ``Account.immich_allowed`` (konten 1.3.0, on until the operator takes it).
- **A person's connection** lies in ``immich_links``, sealed with the server's key in a context of the account (a value
  sealed for one account never opens for another); it goes with its account.
- **What nextasks takes:** photos and videos, as the original (decisions 7 and 8), up to the attachment limit of the
  server (``upload_max_mb``, 50 MB at most). A file taken goes the way of ``POST /api/app/1/files``
  (``routers/app1.py``), which the page and the iPhone app upload through: the same check of the task (one the person
  sees, not in the bin, its space one the person is in), the same limit, the same cleaning of photos
  (``strip_location``: only the orientation and the colour profile stay), the same row of the attachment, the same
  signal to every device (``cursor.touched_everybody``).

``target`` is what the page sends along: ``{"reminder_id": "<uuid>", "id": "<uuid>"}``, the task and the id the new
attachment gets (the page makes it, as for an upload; without one the server makes one). The answer is the one of
``/files``: ``{"op_id": "", "ok": true, "current": <the attachment as a change>}``. A refusal is an error with
nextasks' codes of ``/files`` (``not_found``, ``gone``, ``parent_missing``, ``invalid``, ``too_large``).
"""

from __future__ import annotations

import hashlib
import os
import unicodedata
import uuid
from collections.abc import Iterator
from typing import Any

from fastapi import Request
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..errors import error
from ..models import OPERATOR, Account
from ..models_immich import ImmichLink
from ..security import decrypt_secret, encrypt_secret
from ..vendor import neximmich
from . import clock, files, records, settings_service

#: What nextasks takes from Immich: photos and videos, the original, no people.
CONFIG = neximmich.AppConfig(app_name="nextasks", accepts=("image", "video"), forms=("original",), people=False,
                             logger_name="nextasks.immich")
#: Where the module's viewer dependency leaves the caller (the browser session or the device), for the request's store.
CALLER_STATE = "immich_caller"
#: The refusals of ``/files`` as errors: what an upload answers with ``ok: false`` and its code.
REFUSALS = {
    "not_found": ("Not found.", 404),
    "parent_missing": ("The task is not on the server.", 404),
    "gone": ("The task was deleted.", 410),
    "invalid": ("The file cannot be attached.", 422),
}


def configure() -> None:
    neximmich.configure(CONFIG)


def _context(account: Any) -> str:
    return f"immich|{int(account)}"


def _refused(code: str) -> Exception:
    text, status = REFUSALS.get(code, REFUSALS["invalid"])
    return error(code if code in REFUSALS else "invalid", text, status, **({"fields": ["file"]} if code == "invalid"
                                                                           else {}))


def _name(name: str) -> str:
    """Immich's name as ``/files`` takes a file's (NFC, 1 to 255 characters; a longer one keeps its ending)."""
    name = unicodedata.normalize("NFC", name or "").strip()
    if len(name) <= 255:
        return name
    stem, dot, ending = name.rpartition(".")
    if dot and 0 < len(ending) < 16:
        return f"{stem[:254 - len(ending)]}.{ending}"
    return name[:255]


class ImmichStore:
    """``neximmich.Store`` inside one request (``request`` None for nextasks' own tools and tests)."""

    def __init__(self, db: Session, request: Request | None = None) -> None:
        self.db = db
        self.request = request

    # --- The operator -------------------------------------------------------------------------------------------

    def settings(self) -> neximmich.Settings:
        values = settings_service.get_all(self.db)
        return neximmich.Settings(address=str(values.get("immich_address") or ""),
                                  allowed=bool(values.get("immich_allowed")))

    def save_settings(self, settings: neximmich.Settings) -> None:
        settings_service.save(self.db, {"immich_address": settings.address, "immich_allowed": settings.allowed},
                              commit=False)

    def allowed(self, account: Any) -> bool:
        return bool(self.db.scalar(select(Account.immich_allowed).where(Account.id == account)))

    # --- The person's connection ---------------------------------------------------------------------------------

    def link(self, account: Any) -> str | None:
        return self.db.scalar(select(ImmichLink.sealed).where(ImmichLink.account_id == account))

    def save_link(self, account: Any, sealed: str) -> None:
        row = self.db.get(ImmichLink, account)
        if row is None:
            self.db.add(ImmichLink(account_id=account, sealed=sealed))
        else:
            row.sealed = sealed
        self.db.flush()

    def remove_link(self, account: Any) -> None:
        self.db.execute(delete(ImmichLink).where(ImmichLink.account_id == account))

    def links(self) -> int:
        return int(self.db.scalar(select(func.count()).select_from(ImmichLink)) or 0)

    def seal(self, account: Any, text: str) -> str:
        return encrypt_secret(text, _context(account))

    def unseal(self, account: Any, sealed: str) -> str:
        return decrypt_secret(sealed, _context(account))

    def time_zone(self, account: Any) -> str:
        # The account's own zone (the app reports the device's, the web sets it in the profile), else the server's.
        own = self.db.scalar(select(Account.timezone).where(Account.id == account)) or ""
        return own if own and clock.valid_zone(own) else clock.zone_name()

    # --- Taking a file ------------------------------------------------------------------------------------------------

    def limit(self, viewer: neximmich.Viewer) -> int | None:
        from ..routers.app1 import attachment_bytes

        return attachment_bytes(self.db)

    def _caller(self, viewer: neximmich.Viewer) -> Any:
        """Who takes: the caller the viewer dependency left on the request (a browser session or a device), as
        ``/files`` knows it."""
        found = getattr(getattr(self.request, "state", None), CALLER_STATE, None)
        if found is None or found.id != viewer.id:
            raise error("not_found", "Not found.", 404)
        return found

    def _plan(self, viewer: neximmich.Viewer, target: dict[str, Any]) -> tuple[Any, str, str, str | None]:
        """The checks of ``/files`` before a byte comes, in its order: the ids, then the task (one the person sees,
        not deleted, not in the bin)."""
        from ..routers.app1 import upload_plan

        found = self._caller(viewer)
        reminder_id = str(target.get("reminder_id") or "")
        attachment_id = str(target.get("id") or "") or str(uuid.uuid4())
        if not records.is_uuid(reminder_id) or not records.is_uuid(attachment_id):
            raise error("invalid_input", "Name a task.", 422)
        # A long read of the settings ends here: ``/files`` opens sessions of its own.
        self.db.rollback()
        return found, reminder_id, attachment_id, upload_plan(found, attachment_id, reminder_id)

    def admit(self, viewer: neximmich.Viewer, target: dict[str, Any], name: str, size: int | None) -> None:
        """Before anything is fetched (decision 8, B16): the task, the name and the limit per file, so that nothing is
        loaded from Immich in vain."""
        from ..routers.app1 import upload_rules

        _found, _reminder, _attachment, code = self._plan(viewer, target)
        if code is not None and not code.startswith("same:"):
            raise _refused(code)
        if not _name(name):
            raise _refused("invalid")
        limit, _clean = upload_rules()
        if size and size > limit:
            raise error("too_large", "The file is larger than the server takes.", 413, max_bytes=limit)

    def take(self, viewer: neximmich.Viewer, fetched: neximmich.Fetched, target: dict[str, Any]) -> dict[str, Any]:
        """The way of ``POST /api/app/1/files`` for a file at hand, under Immich's own name (B19)."""
        from ..routers.app1 import answer_upload, settle_upload, upload_rules

        found, reminder_id, attachment_id, code = self._plan(viewer, target)
        name = _name(fetched.name)
        mime = (fetched.mime or "application/octet-stream").strip()[:255] or "application/octet-stream"
        if code is None and not name:
            code = "invalid"
        limit, clean = upload_rules()
        received = files.temporary()
        digest = hashlib.sha256()
        size = 0
        try:
            if code is None or code.startswith("same:"):
                with open(received, "wb") as handle:
                    for chunk in fetched.chunks():
                        size += len(chunk)
                        if size > limit:
                            raise error("too_large", "The file is larger than the server takes.", 413,
                                        max_bytes=limit)
                        digest.update(chunk)
                        handle.write(chunk)
                    handle.flush()
                    os.fsync(handle.fileno())
            result = settle_upload(found, attachment_id, reminder_id, name, mime, code, received,
                                   digest.hexdigest(), size, clean)
        finally:
            received.unlink(missing_ok=True)
        if not result.get("ok"):
            raise _refused(str(result.get("code") or "invalid"))
        return answer_upload(found, result, attachment_id)

    def commit(self) -> None:
        self.db.commit()


def request_store(request: Request) -> Iterator[ImmichStore]:
    """The dependency of the module's routes: a store over a session of its own."""
    from ..db import SessionLocal

    with SessionLocal() as db:
        yield ImmichStore(db, request)


def viewer_of(account: Account) -> neximmich.Viewer:
    return neximmich.Viewer(id=account.id, operator=account.role == OPERATOR,
                            language=account.language or account.browser_language or "")


def keep_caller(request: Request, found: Any) -> None:
    """The viewer dependency leaves who takes on the request (``ImmichStore._caller``)."""
    setattr(request.state, CALLER_STATE, found)
