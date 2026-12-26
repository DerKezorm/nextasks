"""Entry point: the FastAPI app, routers, background tasks, the built frontend."""

from __future__ import annotations

import asyncio
import json
import logging
import threading
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import UTC, datetime
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.exception_handlers import http_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__, private
from .config import get_settings
from .db import SessionLocal, init_db
from .deps import whats_new_viewer
from .errors import detail
from .middleware import (
    API_PREFIX,
    ApiErrorShape,
    ForwardedProtoMiddleware,
    GuardMiddleware,
    RequestContextMiddleware,
    SymbolNamesMiddleware,
    unhandled_error,
    v1_error,
)
from .routers import (
    about,
    apitokens,
    app1,
    app_pairing,
    auth,
    focus,
    geraete,
    health,
    history,
    invites,
    mcp,
    notifications,
    oidc,
    stats,
    sweep,
    v1,
)
from .routers import accounts as accounts_router
from .routers import avatars as avatars_router
from .routers import backups as backups_router
from .routers import connect as connect_router
from .routers import connections as connections_router
from .routers import immich as immich_router
from .routers import locales as locales_router
from .routers import logs as logs_router
from .routers import passkeys as passkeys_router
from .routers import server_mail as server_mail_router
from .routers import server_signin as server_signin_router
from .routers import settings as settings_router
from .routers import totp as totp_router
from .security import HashingBusy, purge_sessions
from .services import (
    accounts,
    backups,
    devices,
    immich_store,
    locales,
    logs,
    net,
    notify,
    oidc_store,
    outbox,
    post_store,
    settings_service,
    teilen_store,
    totp,
    trash,
    updates,
    verbinden,
    webpush,
    whats_new,
    widget_push,
)
from .services import manifest as manifest_service
from .services.konten_store import KontenStore
from .vendor.nexkonten import factor as konten_factor
from .vendor.nexkonten import manage as konten_manage
from .vendor.nexwasneu import api as whats_new_api

logger = logging.getLogger("nextasks")

ROUTERS = [
    health, about, locales_router, logs_router, auth, totp_router, passkeys_router, oidc, accounts_router, invites,
    settings_router, backups_router, avatars_router, apitokens, v1, app_pairing, app1, geraete, notifications, stats,
    focus, sweep, history, server_signin_router, server_mail_router,
    connections_router, mcp, connect_router,
]


def _read_log_mode() -> tuple[str, datetime | None]:
    with SessionLocal() as db:
        mode = settings_service.get(db, "log_mode")
        raw = settings_service.get(db, "log_mode_until")
    until = datetime.fromisoformat(raw).astimezone(UTC) if raw else None
    return str(mode or logs.DEFAULT_MODE), until


def _write_log_mode(mode: str, until: datetime | None) -> None:
    with SessionLocal() as db:
        settings_service.save(db, {"log_mode": mode, "log_mode_until": until.isoformat() if until else None})


async def _sweep_forever(stop: asyncio.Event) -> None:
    """Sign-ins waiting for their second factor run out; what ran out goes from memory, ended sessions from the
    database once an hour (they stayed until someone showed them again). System mail waiting in the outbox of the
    shared post module goes out (in a thread: SMTP blocks)."""
    rounds = 0
    while not stop.is_set():
        totp.sweep()
        try:
            await asyncio.to_thread(post_store.run_due)
        except Exception:
            logger.exception("Outbox round failed")
        if rounds % 5 == 0:
            # A revocation a nex app out of reach has not heard yet is tried again (verbinden 0.1.1).
            try:
                await asyncio.to_thread(verbinden.retry_waiting)
            except Exception:
                logger.exception("Telling other nex apps of ended connections failed")
        if rounds % 60 == 0:
            with SessionLocal() as db:
                purge_sessions(db)
            # Devices unused for a year are disconnected (the device module, geraete 0.1.0, G27), once a day.
            if rounds % 1440 == 0:
                try:
                    await asyncio.to_thread(devices.sweep)
                except Exception:
                    logger.exception("Disconnecting unused devices failed")
            # Accounts deleted 30 days ago go for good (the shared account module, konten 1.1.0).
            try:
                with SessionLocal() as db:
                    konten_manage.purge_due(KontenStore(db))
            except Exception:
                logger.exception("Removing deleted accounts failed")
        rounds += 1
        try:
            await asyncio.wait_for(stop.wait(), 60)
        except TimeoutError:
            continue


def _share_tls_context() -> None:
    """Reads the one TLS context (``services/net.py``) and gives it to the shared sign-in module too, so that neither
    reads the certificates again (vendor/nexoidc ``AppConfig.ssl_context``)."""
    oidc_store.configure(ssl_context=net.ssl_context())


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    logs.setup()
    # The shared backup module on this data folder (a test may have moved it since the import).
    backups.configure()
    # What a copy or an upload stopped half way left (hidden work files, an empty archive) goes first.
    backups.tidy_at_start()
    # Said at every start while it lasts: a database on a share can lose tasks.
    backups.warn_at_start()
    backups.apply_pending()
    init_db()
    # A restore that failed at this start: the operators hear it once (the log; the page says it too).
    backups.report_failed_restore()
    # Mail of the notifications an older version left waiting goes into the one outbox of the post module.
    with SessionLocal() as db:
        outbox.move_waiting_mail(db)
    private.tighten_all()
    logs.attach_store(_read_log_mode, _write_log_mode)
    logs.apply_stored_mode()
    settings = get_settings()
    for folder in (settings.media_dir, settings.locales_dir):
        if folder is not None:
            folder.mkdir(parents=True, exist_ok=True)
    locales.start()
    # Whether a newer nextasks is out: no bell, so the background looks only while a device of an operator wants to
    # hear it (U24, at most once a day); otherwise asked when an operator opens "About" (U19).
    updates.configure()
    added = locales.available()
    if added:
        logger.info("Languages added by the operator: %s", ", ".join(locale.code for locale in added))
    stop = asyncio.Event()
    tasks: list[asyncio.Task[None]] = []
    settings.resolved_secret_key()
    if not settings.disable_background:
        tasks.append(asyncio.create_task(logs.run_forever(stop)))
        tasks.append(asyncio.create_task(backups.run_forever(stop)))
        tasks.append(asyncio.create_task(trash.run_forever(stop)))
        tasks.append(asyncio.create_task(notify.run_forever(stop)))
        tasks.append(asyncio.create_task(outbox.run_forever(stop)))
        tasks.append(asyncio.create_task(_sweep_forever(stop)))
        tasks.append(asyncio.create_task(updates.run_forever(stop)))
        tasks.append(asyncio.create_task(widget_push.WIDGETS.run_forever(stop)))
    # The TLS context for calls outside (the sign-in providers, the push relay), read once in a thread, never in the
    # event loop: the first sign-in through a provider does not wait for it.
    threading.Thread(target=_share_tls_context, name="tls-context", daemon=True).start()
    logger.info("nextasks %s started", __version__)
    with SessionLocal() as db:
        accounts.announce_setup_code(db)
    # NEXTASKS_SECOND_FACTOR_OFF: a warning in the log while the emergency hammer holds.
    konten_factor.announce_switched_off()
    with SessionLocal() as db:
        # The key pair of web push, made once (``features`` names ``webpush`` from then on).
        webpush.server_key(db)
    try:
        yield
    finally:
        stop.set()
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        net.close()
        logger.info("nextasks stopped")


app = FastAPI(
    title="nextasks",
    version=__version__,
    lifespan=lifespan,
    docs_url="/api/docs" if get_settings().api_docs else None,
    openapi_url="/api/openapi.json" if get_settings().api_docs else None,
    redoc_url=None,
)
# Innermost: the symbols' short names of the iPhone app and the programs of before (0.12.0) are translated next to
# the routes.
app.add_middleware(SymbolNamesMiddleware)
# Added last, runs first: the request id and headers wrap everything, the guard sits inside it.
app.add_middleware(GuardMiddleware)
# Around the guard: its refusals under /api/v1 take the form of the API for programs too.
app.add_middleware(ApiErrorShape)
app.add_middleware(RequestContextMiddleware)
# Outermost: everything below sees the scheme a trusted proxy reported (a proxy ending TLS in front).
app.add_middleware(ForwardedProtoMiddleware)


@app.exception_handler(RequestValidationError)
async def _validation_error(_request: Request, exc: RequestValidationError) -> JSONResponse:
    fields = [".".join(str(part) for part in error.get("loc", ()) if part != "body") for error in exc.errors()]
    return JSONResponse(
        status_code=422, content={"detail": detail("invalid_input", "The input is not valid.", fields=fields)}
    )


@app.exception_handler(OverflowError)
async def _too_large_a_number(_request: Request, _exc: OverflowError) -> JSONResponse:
    # A number past what SQLite holds (an id like 99999999999999999999 in the address): not a fault of the server.
    return JSONResponse(status_code=422, content={"detail": detail("invalid_input", "The input is not valid.")})


@app.exception_handler(HashingBusy)
async def _hashing_busy(_request: Request, _exc: HashingBusy) -> JSONResponse:
    # Every slot for checking a password stayed taken for 15 s: many sign-ins at once, as in a flood of guesses.
    return JSONResponse(status_code=503, headers={"Retry-After": "5"},
                        content={"detail": detail("busy", "The server is busy. Try again in a moment.")})


@app.exception_handler(UnicodeEncodeError)
async def _not_unicode(_request: Request, _exc: UnicodeEncodeError) -> JSONResponse:
    # JSON may carry a lone surrogate ("\ud800"); no file name, path or database text can hold it.
    return JSONResponse(status_code=422, content={"detail": detail("invalid_input", "The input is not valid.")})


@app.exception_handler(StarletteHTTPException)
async def _plain_http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    # FastAPI's own 400 for a body that is not JSON carries only a text; give it a code like every other answer.
    if exc.status_code == 400 and isinstance(exc.detail, str):
        return JSONResponse(status_code=400, content={"detail": detail("invalid_input", "The input is not valid.")})
    # A file under /assets/ that is not there (an old page after an update), or a path no route knows: the same
    # answer as every other "not found", not Starlette's bare text (Prüfgang H18).
    if exc.status_code == 404 and isinstance(exc.detail, str):
        return JSONResponse(status_code=404, content={"detail": detail("not_found", "Not found.")})
    return await http_exception_handler(request, exc)


async def _unhandled(request: Request, exc: Exception) -> JSONResponse:
    # Outside every middleware (Starlette's last resort): the API for programs gets its own form here.
    answer = await unhandled_error(request, exc)
    if request.url.path.startswith(API_PREFIX):
        return JSONResponse(status_code=answer.status_code, headers={
            key: value for key, value in answer.headers.items() if key.lower() in ("retry-after", "x-request-id")},
            content=v1_error(json.loads(answer.body), answer.status_code))
    return answer


app.add_exception_handler(Exception, _unhandled)

for module in ROUTERS:
    app.include_router(module.router)
# "What's new" of the shared module (wasneu 0.1.0): ``/api/whats-new``, its history and "seen".
whats_new.configure()
app.include_router(whats_new_api.router(viewer=whats_new_viewer))

# The shared module teilen: the dialog "Share" of the page (``/api/sharing``) and of the app (``/api/app/1/sharing``).
teilen_store.configure()
for sharing_router in teilen_store.routers():
    app.include_router(sharing_router)
# The shared module immich (0.1.2): "Aus Immich" beside "Add file" in a task's details; its cards under My account ›
# Connections and Server › Connections. Connecting only in the browser; the iPhone app reads and takes under
# ``/api/app/1/immich`` (out of ``PROMISED`` like the routes of teilen, ``hello.features`` ``immich``).
immich_store.configure()
app.include_router(immich_router.browser_router())
app.include_router(immich_router.app_router())

# The shared sign-in module learns who it runs in before the first request (vendor/nexoidc).
oidc_store.configure()
# The shared update check too (vendor/nexupdates): its routes answer from the first request on.
updates.configure()


#: Comes in the language of the browser (``_manifest`` below), not as the file it is.
MANIFEST = "manifest.webmanifest"


def _mount_frontend(target: FastAPI, dist: Path) -> None:
    index = dist / "index.html"
    if not index.exists():
        return
    if (dist / "assets").is_dir():
        target.mount("/assets", StaticFiles(directory=dist / "assets"), name="assets")
    root = dist.resolve()
    start_page = index.resolve()

    @target.get(f"/{MANIFEST}", include_in_schema=False, response_model=None)
    def _manifest(request: Request) -> Response:
        # The names of the shortcuts in the browser's language (services/manifest.py). The answer depends on
        # Accept-Language: a cache in between keeps one per language, the browser asks again each time.
        try:
            base = json.loads((dist / MANIFEST).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return FileResponse(index, headers={"Cache-Control": "no-cache"})
        if not isinstance(base, dict):
            base = {}
        language = manifest_service.choose(request.headers.get("accept-language", ""))
        body = json.dumps(manifest_service.localized(base, language), ensure_ascii=False, indent=2)
        return Response(body, media_type="application/manifest+json",
                        headers={"Cache-Control": "no-cache", "Vary": "Accept-Language", "Content-Language": language})

    @target.get("/{path:path}", include_in_schema=False, response_model=None)
    def spa(path: str) -> FileResponse | JSONResponse:
        if path == "api" or path.startswith("api/"):
            return JSONResponse(status_code=404, content={"detail": detail("not_found", "Not found.")})
        candidate = (dist / path).resolve()
        if path and candidate.is_file() and root in candidate.parents and candidate != start_page:
            if path == "sw.js":
                # The service worker: always the newest, and allowed to act for the whole app.
                return FileResponse(candidate, media_type="text/javascript", headers={"Cache-Control": "no-cache"})
            # Everything else outside assets/ (mark, symbols, theme.js) has no hash in its name: the browser asks
            # again before it uses it, so a new mark reaches an installed app too.
            return FileResponse(candidate, headers={"Cache-Control": "no-cache"})
        return FileResponse(index, headers={"Cache-Control": "no-cache"})


_mount_frontend(app, get_settings().frontend_dist)
