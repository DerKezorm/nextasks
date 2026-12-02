"""The routes of the shared module immich: "Aus Immich" beside "Add file" in a task's details, the same for the page
and the iPhone app.

- ``/api/immich/…`` with the browser's session (``deps.require_account``), with connecting and the operator's card;
- ``/api/app/1/immich/…`` with the device's key or the session (``app1.caller``, the walls of ``/api/app/1``), named by
  ``hello.features`` ``immich``: reading, the dialog and taking only (decision 9: set up in the browser). They stay
  out of ``PROMISED``, the published app's promise (``test_app1_contract``); the module's contract
  (``tests/neximmich``) keeps them, as for the shared module teilen.

What they do is the module's (``vendor/neximmich/api.py``); the store over nextasks' tables is
``services/immich_store.py``. A refusal has nextasks' form (``{"detail": {"code", "message", …}}``) with the module's
codes.
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select

from ..db import SessionLocal
from ..deps import require_account
from ..errors import error
from ..models import Account, AuthSession
from ..security import SESSION_COOKIE, hash_token
from ..services.immich_store import keep_caller, request_store, viewer_of
from ..vendor.neximmich import api as immich_api
from . import app1

#: The module's bodies under names of their own in the description, beside nextasks' own schemas (E53).
SCHEMA_NAMES = {"KeyIn": "ImmichKeyIn", "SearchIn": "ImmichSearchIn", "TakeIn": "ImmichTakeIn",
                "AdminIn": "ImmichAdminIn"}


def _browser(request: Request, account: Annotated[Account, Depends(require_account)]) -> Any:
    # The session as ``/files`` knows a browser (``s:<session id>``), so that a file taken is the page's own upload.
    with SessionLocal() as db:
        session_id = db.scalar(select(AuthSession.id).where(
            AuthSession.token_hash == hash_token(request.cookies.get(SESSION_COOKIE) or "")))
    keep_caller(request, app1.Caller(account, f"s:{session_id}"))
    return viewer_of(account)


def _device(request: Request, found: app1.Who) -> Any:
    keep_caller(request, found)
    return viewer_of(found.account)


def _refusal(code: str, message: str, status: int, values: dict[str, Any]) -> Exception:
    return error(code, message, status, **values)


def browser_router() -> APIRouter:
    return immich_api.router(viewer=_browser, store=request_store, prefix="/api/immich", setup=True, error=_refusal,
                             tags=["immich"], schema_names=SCHEMA_NAMES)


def app_router() -> APIRouter:
    return immich_api.router(viewer=_device, store=request_store, prefix="/api/app/1/immich", setup=False,
                             error=_refusal, tags=["app"], schema_names=SCHEMA_NAMES)
