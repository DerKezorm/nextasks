"""nexkonten contract tests: nextasks' adapter (copied once from the module's template, now nextasks' file).

The contract tests in ``backend/tests/nexkonten/`` run the module's flows against nextasks' real ``Store``
(``app.services.konten_store``) over nextasks' real tables, and sign in through nextasks' own route
``POST /api/auth/login`` with its field names (``name``, ``password``).

The database is the one of the test session (``tests/conftest.py`` empties it before every test and runs ``init_db``).
``legacy()`` loads the database that 0.8.0 itself built (``tests/bestand``).

⚠️ **What nextasks does not have is said, not faked:** nextasks' invitations are used by one person each
(``reusable_invites``), and a second factor is required only by the operator's switch for everybody
(``two_factor_required``, the contract's ``switch``), never of one account alone (``required_second_factor``): the
contract passes over those parts. An invitation that fixes a username is skipped with its reason (0.8.0 never made
one).
"""

from __future__ import annotations

import gzip
import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from konten_contract import Legacy, StandardAdapter, png


def _email_columns(email: str, confirmed: bool, proven: bool) -> dict[str, str]:
    """The two answers about an address as nextasks keeps them: ``email_counted`` counts without a link,
    ``email_confirmed`` is the address proven by one."""
    return {
        "email_counted": email if email and confirmed else "",
        "email_confirmed": email if email and proven else "",
    }


class Adapter(StandardAdapter):
    package = "app.vendor.nexkonten"
    #: 10 wrong passwords, then 15 minutes (``security.MAX_FAILURES``, ``LOCK_MINUTES``).
    lock_after: int | None = 10
    #: What nextasks has (the contract passes over the rest instead of skipping it).
    blocking: bool = True
    required_second_factor: bool = False
    reusable_invites: bool = False

    def start(self) -> None:
        from app.security import brake
        from app.services import konten_store, totp

        konten_store.configure()
        konten_store.PICTURE_IN_THREAD = False
        brake.forget()
        totp.forget()

    def stop(self) -> None:
        from app.db import engine
        from app.services import konten_store

        konten_store.PICTURE_IN_THREAD = True
        engine.dispose()

    @contextmanager
    def store(self) -> Iterator[Any]:
        from app.db import SessionLocal
        from app.services.konten_store import KontenStore

        with SessionLocal() as db:
            yield KontenStore(db)

    def seed(
        self,
        username: str,
        *,
        display_name: str = "",
        email: str = "",
        email_confirmed: bool = True,
        email_proven: bool = False,
        email_source: str = "",
        password: str | None = None,
        operator: bool = False,
        blocked: bool = False,
        picture: bool = False,
        second_factor: str = "none",
    ) -> Any:
        import hashlib

        from app.db import SessionLocal
        from app.models import MEMBER, OPERATOR, SIGN_IN_OIDC, SIGN_IN_PASSWORD, Account, utcnow
        from app.security import hash_password
        from app.services import totp

        avatar = png() if picture else None
        with SessionLocal() as db:
            row = Account(
                name=username,
                display_name=display_name,
                email=email,
                **_email_columns(email, email_confirmed, email_proven),
                email_source=email_source if email else "",
                role=OPERATOR if operator else MEMBER,
                sign_in=SIGN_IN_PASSWORD if password else SIGN_IN_OIDC,
                password_hash=hash_password(password) if password else "",
                blocked_at=utcnow() if blocked else None,
                avatar=avatar,
                avatar_at=utcnow() if picture else None,
                avatar_hash=hashlib.sha256(avatar).hexdigest() if avatar else "",
                totp_secret_enc=totp.seal_seed(totp.generate_seed()) if second_factor == "active" else "",
            )
            db.add(row)
            db.commit()
            return row.id

    def _operator_id(self) -> int:
        from sqlalchemy import select

        from app.db import SessionLocal
        from app.models import OPERATOR, Account

        with SessionLocal() as db:
            found = db.scalar(select(Account.id).where(Account.role == OPERATOR).order_by(Account.id).limit(1))
        return found if found is not None else self.seed("first-operator", operator=True, password="x" * 16)

    def make_invite(
        self,
        *,
        email: str = "",
        display_name: str = "",
        username: str = "",
        expired: bool = False,
        reusable: bool = False,
    ) -> str:
        """As ``POST /api/invites`` makes it (``accounts.create_invite``, into nextasks without a space)."""
        if username:
            pytest.skip("nextasks' invitations never fixed a username")
        from app.db import SessionLocal
        from app.models import Account, utcnow
        from app.services import accounts

        with SessionLocal() as db:
            by = db.get(Account, self._operator_id())
            assert by is not None
            invite, token = accounts.create_invite(db, by, space_id=None, days=7, email=email,
                                                   display_name=display_name)
            if expired:
                invite.expires_at = utcnow() - timedelta(minutes=5)
            db.commit()
        return token

    def open_session(self, account_id: Any, kind: str = "browser") -> Any:
        """``browser`` a browser session, ``waiting`` a sign-in waiting for its code (``totp.start_pending``),
        ``device`` a paired iPhone (``app_devices``), ``program`` an API token, ``known_browser`` the mark in the
        device cookie."""
        from app.db import SessionLocal
        from app.models import Account
        from app.security import server_key, start_session
        from app.services import apitokens, devices, totp
        from app.services.konten_store import KontenStore
        from app.vendor.nexkonten import sessions

        with SessionLocal() as db:
            row = db.get(Account, account_id)
            assert row is not None
            if kind == "browser":
                return ("browser", start_session(db, row, "127.0.0.1", "contract"))
            if kind == "waiting":
                return ("waiting", totp.start_pending(row.id))
            if kind == "device":
                _key, device = devices.make_device(db, row, "Probe")
                return ("device", device.id)
            if kind == "program":
                token_row, _token = apitokens.make(db, row, "Probe", "read")
                return ("token", token_row.id)
            if kind == "known_browser":
                store = KontenStore(db)
                mark = sessions.mark(server_key(), store.device_key(row.id))
                db.commit()
                return ("known", row.id, sessions.add_mark("", mark))
        raise ValueError(kind)

    def sign_in_from(self, typed: str, password: str, sender: str) -> tuple[int, Any]:
        """Through nextasks' own route ``POST /api/auth/login``, the sender as the connection's address."""
        from fastapi.testclient import TestClient

        from app.main import app
        from app.vendor.nexkonten import login

        with TestClient(app, client=(sender, 50000)) as client:
            answer = client.post("/api/auth/login", json={"name": typed, "password": password},
                                 headers={"X-Nextasks-Client": "tab-contract0"})
        if answer.status_code != 200:
            return answer.status_code, None
        body = answer.json()
        if "id" in body:
            return 200, body["id"]
        with self.store() as store:
            meant = login.resolve_login(store, typed)
        return 200, meant.id if meant is not None else None

    def listed_invites(self) -> list[dict[str, Any]]:
        """Through nextasks' own route ``GET /api/invites`` as the first operator."""
        from fastapi.testclient import TestClient

        from app.db import SessionLocal
        from app.main import app
        from app.models import Account
        from app.security import SESSION_COOKIE, start_session

        with SessionLocal() as db:
            operator = db.get(Account, self._operator_id())
            assert operator is not None
            token = start_session(db, operator, "127.0.0.1", "contract")
        with TestClient(app) as client:
            client.cookies.set(SESSION_COOKIE, token)
            answer = client.get("/api/invites")
        assert answer.status_code == 200, answer.text
        return list(answer.json())

    def forgot_through_route(self, typed: str, *, mail_fails: bool) -> tuple[list[str], int]:
        """Through nextasks' own route ``POST /api/auth/forgot`` with a mail server and the public address; nextasks
        sends through ``nexpost.send.deliver`` (``mailer._deliver``), which ``catch_mail`` catches."""
        from fastapi.testclient import TestClient
        from sqlalchemy import func, select

        from app.db import SessionLocal
        from app.main import app
        from app.models_accounts import MailOutbox
        from app.services import settings_service
        from app.vendor.nexpost import testing

        with SessionLocal() as db:
            settings_service.save(db, {"smtp_host": "mail.example.com", "smtp_from": "tasks@example.com",
                                       "public_url": "https://tasks.example.com"})
            before = int(db.scalar(select(func.count()).select_from(MailOutbox)) or 0)
        with testing.catch_mail(fail=mail_fails) as caught, TestClient(app) as client:
            answer = client.post("/api/auth/forgot", json={"name": typed},
                                 headers={"X-Nextasks-Client": "tab-contract0"})
            assert answer.status_code == 202, answer.text
        with SessionLocal() as db:
            after = int(db.scalar(select(func.count()).select_from(MailOutbox)) or 0)
        return [letter.to for letter in caught.sent], after - before

    def picture_status(self, owner: Any, viewer: Any | None) -> int:
        """Through nextasks' own route ``GET /api/avatars/{id}``, signed in as ``viewer`` or as nobody."""
        from fastapi.testclient import TestClient

        from app.db import SessionLocal
        from app.main import app
        from app.models import Account
        from app.security import SESSION_COOKIE, start_session

        with TestClient(app) as client:
            if viewer is not None:
                with SessionLocal() as db:
                    row = db.get(Account, int(viewer))
                    assert row is not None
                    client.cookies.set(SESSION_COOKIE, start_session(db, row, "127.0.0.1", "contract"))
            return client.get(f"/api/avatars/{int(owner)}").status_code

    def session_alive(self, handle: Any) -> bool:
        if handle is None:
            return False
        from app.db import SessionLocal
        from app.models import Account, ApiToken, AppDevice
        from app.security import server_key, session_account
        from app.services import totp
        from app.vendor.nexkonten import sessions

        with SessionLocal() as db:
            if handle[0] == "browser":
                return session_account(db, handle[1]) is not None
            if handle[0] == "waiting":
                return totp.get_pending(handle[1]) is not None
            if handle[0] == "device":
                return db.get(AppDevice, handle[1]) is not None
            if handle[0] == "token":
                return db.get(ApiToken, handle[1]) is not None
            if handle[0] == "known":
                row = db.get(Account, handle[1])
                return bool(row and row.device_key) and sessions.is_known(handle[2], server_key(), row.device_key)
        raise ValueError(handle)

    def switch(self, name: str, on: bool) -> None:
        from app.db import SessionLocal
        from app.services import konten_store, settings_service

        key = {"factor_required": konten_store.SWITCH_FACTOR_REQUIRED, "passkeys_allowed": konten_store.SWITCH_PASSKEYS}
        with SessionLocal() as db:
            settings_service.save(db, {key[name]: on})

    def delete_account(self, account_id: Any) -> None:
        """nextasks deletes for good, as the operator's list does (``accounts.delete_account``)."""
        from app.db import SessionLocal
        from app.models import Account
        from app.services import accounts

        with SessionLocal() as db:
            row = db.get(Account, account_id)
            assert row is not None
            accounts.delete_account(db, row)

    def raw_text(self) -> str:
        from sqlalchemy import text

        from app.db import engine

        parts: list[str] = []
        with engine.connect() as connection:
            for table in ("accounts", "invites", "password_resets", "former_names", "auth_sessions"):
                parts += [repr(tuple(row)) for row in connection.execute(text(f"SELECT * FROM {table}"))]  # noqa: S608
        return "\n".join(parts)

    def legacy(self) -> Legacy:
        """The database 0.8.0 built (``tests/bestand``), then nextasks' start (``init_db``)."""
        from app.config import get_settings
        from app.db import engine, init_db
        from tests.bestand.build import dump_file, manifest_file, totp_seed

        engine.dispose()
        target = get_settings().database_path
        for rest in ("", "-wal", "-shm"):
            Path(str(target) + rest).unlink(missing_ok=True)
        connection = sqlite3.connect(str(target))
        try:
            connection.executescript(gzip.decompress(dump_file().read_bytes()).decode("utf-8"))
            connection.execute("UPDATE auth_sessions SET expires_at = datetime('now', '+30 days')")
            connection.execute("UPDATE invites SET expires_at = datetime('now', '+30 days')")
            connection.commit()
        finally:
            connection.close()
        init_db()

        manifest = json.loads(manifest_file().read_text(encoding="utf-8"))
        self.manifest = manifest
        count: dict[str, int] = {}
        for entry in manifest["accounts"]:
            if entry["email"]:
                count[entry["email"].lower()] = count.get(entry["email"].lower(), 0) + 1
        logins: list[tuple[str, str, bool]] = []
        for entry in manifest["accounts"]:
            name, secret, address = entry["name"], entry.get("password") or "", entry["email"]
            if not secret:
                logins.append((name, "", False))
                continue
            open_ = not entry.get("blocked")
            logins += [(name, secret, open_), (name.upper(), secret, open_)]
            if address:
                counts = open_ and entry["email_confirmed"] and count[address.lower()] == 1
                logins.append((address.upper(), secret, counts))
        deleted = manifest["deleted"]
        logins.append((deleted["name"], deleted["password"], False))
        subjects = [entry["provider"]["sub"] for entry in manifest["accounts"] if entry.get("provider")]
        return Legacy(
            logins=logins,
            invites=[entry["token"] for entry in manifest["open_invites"]],
            fixed_names={},
            provider_logins=[(sub, True) for sub in subjects],
            factors=[
                (entry["name"], totp_seed(entry["second_factor"]), list(entry["recovery_codes"]))
                for entry in manifest["accounts"]
                if entry.get("second_factor")
            ],
        )

    @contextmanager
    def oidc_store(self) -> Iterator[Any]:
        from app.db import SessionLocal
        from app.services.oidc_store import SqlStore

        with SessionLocal() as db:
            yield SqlStore(db)

    def provider_sign_in(self, subject: str) -> Any:
        """Through nextasks' OIDC routes and the fake provider of ``tests/oidc_helpers``, with the provider the
        database of 0.8.0 holds (``tests/bestand``)."""
        from urllib.parse import urlencode, urlsplit

        from fastapi.testclient import TestClient

        from app.main import app
        from app.security import brake
        from app.vendor import nexoidc
        from app.vendor.nexoidc import attempt, protocol
        from tests.bestand.build import PUBLIC, TAB, manifest_file
        from tests.oidc_helpers import fakes

        manifest = getattr(self, "manifest", None) or json.loads(manifest_file().read_text(encoding="utf-8"))
        data = manifest["provider"]
        person = next(
            (entry["provider"] for entry in manifest["accounts"] if entry.get("provider", {}).get("sub") == subject),
            {"sub": subject, "preferred_username": "nobody", "name": "", "email": ""},
        )
        network = fakes.Network()
        nexoidc.use_transport(network.transport())
        protocol.clear_caches()
        attempt.forget_used_states()
        brake.forget()
        try:
            fake = network.add(fakes.FakeProvider(data["issuer"], client_id=data["client_id"],
                                                  client_secret=data["client_pass"]))
            fake.person = dict(person)
            browser = TestClient(app, base_url=PUBLIC, follow_redirects=False, headers=TAB)
            start = browser.get(f"/api/oidc/{data['slug']}/start")
            target = start.headers.get("location", "")
            path = urlsplit(fakes.query_of(target)["redirect_uri"]).path
            back = browser.get(f"{path}?{urlencode(fake.authorize(target))}")
            if "error=" in back.headers.get("location", ""):
                return None
            me = browser.get("/api/auth/me")
            return me.json()["id"] if me.status_code == 200 else None
        finally:
            nexoidc.use_transport(None)
            protocol.clear_caches()
            attempt.forget_used_states()

    def age_deletion(self, account_id: Any, days: int) -> None:
        from app.db import SessionLocal
        from app.models import Account

        with SessionLocal() as db:
            row = db.get(Account, int(account_id))
            assert row is not None and row.deleted_at is not None
            row.deleted_at = row.deleted_at - timedelta(days=days)
            db.commit()

    def provider_active(self, on: bool) -> None:
        """One enabled provider in nextasks' table of the module oidc, or none."""
        from sqlalchemy import delete

        from app.db import SessionLocal
        from app.models import OidcProvider

        with SessionLocal() as db:
            db.execute(delete(OidcProvider).where(OidcProvider.slug == "contract"))
            if on:
                db.add(OidcProvider(slug="contract", label="Contract", issuer="https://auth.example.com/",
                                    client_id="nextasks", client_secret_enc="", enabled=True))
            db.commit()

    def readiness(self, operator: Any) -> dict[str, Any]:
        """nextasks' route ``/api/server/sign-in/readiness``, over https, signed in as ``operator``."""
        from fastapi.testclient import TestClient

        from app.db import SessionLocal
        from app.main import app
        from app.models import Account
        from app.security import SESSION_COOKIE, start_session
        from tests.conftest import TAB

        with SessionLocal() as db:
            row = db.get(Account, int(operator))
            assert row is not None
            token = start_session(db, row, "127.0.0.1", "tests")
        with TestClient(app, base_url="https://testserver", headers=TAB) as client:
            client.cookies.set(SESSION_COOKIE, token)
            answer = client.get("/api/server/sign-in/readiness")
        assert answer.status_code == 200, answer.text
        return answer.json()

    def push_ready(self, account_id: Any) -> bool | None:
        """Whether a push to the account would go out now: one browser subscription of it (made here once), and the
        channel's own answer (``channels.ready``), which says none for a blocked or deleted account."""
        from sqlalchemy import select

        from app.db import SessionLocal
        from app.models import Account, WebPushSubscription
        from app.services import channels

        with SessionLocal() as db:
            if db.scalar(select(WebPushSubscription).where(WebPushSubscription.account_id == int(account_id))) is None:
                db.add(WebPushSubscription(account_id=int(account_id), endpoint=f"https://push.example.com/{account_id}",
                                           p256dh="key", auth="auth"))
                db.commit()
            row = db.get(Account, int(account_id))
            assert row is not None
            return channels.ready(db, row, "webpush") is not None

    def sign_in(self, typed: str, password: str) -> Any:
        """Through ``POST /api/auth/login`` (field ``name``) up to the session or the code of the second factor. The
        brake is emptied first: it counts in memory and would answer in a test that tries many."""
        from fastapi.testclient import TestClient

        from app.main import app
        from app.security import brake

        brake.forget()
        browser = TestClient(app, base_url="https://tasks.example.com", headers={"X-Nextasks-Client": "tab-contract"})
        answer = browser.post("/api/auth/login", json={"name": typed, "password": password})
        if answer.status_code != 200:
            return None
        package = __import__(self.package, fromlist=["login"])
        with self.store() as store:
            account = package.login.resolve_login(store, typed)
        return account.id if account is not None else None


    # --- The language of the account's mails (konten 1.2.0) ----------------------------------------------------------

    def sign_in_speaking(self, typed: str, password: str, accept_language: str) -> Any:
        """Through ``POST /api/auth/login`` with the browser's ``Accept-Language``: the route's ``sign_in`` hands it to
        ``profiles.note_browser_language``."""
        from fastapi.testclient import TestClient

        from app.main import app
        from app.security import brake

        brake.forget()
        browser = TestClient(app, base_url="https://tasks.example.com",
                             headers={"X-Nextasks-Client": "tab-contract", "Accept-Language": accept_language})
        answer = browser.post("/api/auth/login", json={"name": typed, "password": password})
        if answer.status_code != 200:
            return None
        return answer.json()["id"]

    def accept_invite_speaking(self, token: str, username: str, password: str, accept_language: str) -> Any:
        """Through ``POST /api/invite/{token}`` (display name and username ``username``, no address) with the
        browser's ``Accept-Language``."""
        from fastapi.testclient import TestClient

        from app.main import app
        from app.security import brake

        brake.forget()
        browser = TestClient(app, base_url="https://tasks.example.com",
                             headers={"X-Nextasks-Client": "tab-contract", "Accept-Language": accept_language})
        answer = browser.post(f"/api/invite/{token}", json={"name": username, "display_name": username,
                                                             "email": "", "password": password})
        assert answer.status_code == 200, answer.text
        return answer.json()["id"]

    def mail_language(self, account_id: Any) -> str:
        """What ``kontenpost.letter_of`` takes for ``from_account_mail`` (``kontenpost.language_for``)."""
        from app.db import SessionLocal
        from app.models import Account
        from app.services import kontenpost

        with SessionLocal() as db:
            return kontenpost.language_for(db, db.get(Account, int(account_id)))

    # --- Paired devices rest while the account is out (konten 1.1.5, G26) ------------------------------------------

    def pair_device(self, account_id: Any) -> Any:
        """Through the device module, as a pairing makes one (``nexgeraete.devices.add``): its key."""
        from app.db import SessionLocal
        from app.services import devices
        from app.vendor import nexgeraete

        with SessionLocal() as db:
            store = devices.GeraeteStore(db)
            holder = store.holder(account_id)
            assert holder is not None
            _device, key = nexgeraete.devices.add(store, devices.CONFIG, holder, name="Contract iPhone", kind="ios",
                                                  via=nexgeraete.VIA_QR, now=devices.now())
            store.commit()
        return key

    def device_works(self, handle: Any) -> bool:
        """``GET /api/app/1/me`` with the device's key, in the published app's form (no ``X-Nex-App``)."""
        from fastapi.testclient import TestClient

        from app.main import app

        with TestClient(app) as client:
            answer = client.get("/api/app/1/me", headers={"Authorization": f"Bearer {handle}"})
        return answer.status_code == 200

    def device_kept(self, handle: Any) -> bool:
        from app.db import SessionLocal
        from app.services import devices

        with SessionLocal() as db:
            return devices.GeraeteStore(db).device_by_hash(devices.digest(str(handle))) is not None
