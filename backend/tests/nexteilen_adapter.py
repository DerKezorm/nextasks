"""nexteilen contract tests: nextasks' adapter (copied once from the module's template, now nextasks' file).

The contract tests in ``backend/tests/nexteilen/`` run the module inside nextasks: its configuration
(``services/teilen_store.py``), its routes under ``/api/sharing`` and ``/api/app/1/sharing``, a space as the thing
(``edit``/``manage``, no guest link), the space "Private" as what cannot be shared, the spaces of ``/api/app/1/changes``
as what a person sees. The database is the one of the test session (``tests/conftest.py`` empties it before every test).

A space has no owner (plan "Teilen – Modul", T3): the account that made it is its first manager. Four contract tests
take the thing for one with an owner (``owner`` in the answer, ``me.level`` ``owner``, ``share_owner``); nextasks marks
them as expected failures in ``tests/conftest.py`` and proves the same for a space in ``tests/test_teilen.py``.
"""

from __future__ import annotations

import itertools
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from urllib.parse import parse_qs, urlsplit

from teilen_contract import StandardAdapter

ROLES = ("owner", "friend", "other")
_names = itertools.count()
WEB = {"X-Nextasks-Client": "tab-teilen00"}


class Adapter(StandardAdapter):
    package = "app.vendor.nexteilen"
    post_package = "app.vendor.nexpost"
    prefix = "/api/sharing"
    app_prefix: str | None = "/api/app/1/sharing"
    hello: str | None = "/api/app/1/hello"

    def start(self) -> None:
        from app.db import SessionLocal
        from app.models import MEMBER, OPERATOR, Account
        from app.security import hash_password
        from app.services import teilen_store

        teilen_store.configure()
        self.ids: dict[str, int] = {}
        self.clients: list[Any] = []
        run = next(_names)
        with SessionLocal() as db:
            for role in ROLES:
                address = f"{role}{run}@example.com"
                row = Account(name=f"teilen{run}-{role}", display_name=f"{role.capitalize()} {run}",
                              email=address, email_counted=address, role=OPERATOR if role == "owner" else MEMBER,
                              password_hash=hash_password("correct horse battery"))
                db.add(row)
                db.commit()
                self.ids[role] = row.id

    def stop(self) -> None:
        for found in self.clients:
            found.close()

    def client(self, role: str) -> Any:
        from fastapi.testclient import TestClient

        from app.db import SessionLocal
        from app.main import app
        from app.models import Account
        from app.security import SESSION_COOKIE, start_session

        made = TestClient(app, base_url="https://tasks.example.com", headers=WEB)
        if role in self.ids:
            with SessionLocal() as db:
                row = db.get(Account, self.ids[role])
                assert row is not None
                made.cookies.set(SESSION_COOKIE, start_session(db, row, "127.0.0.1", "contract"))
        self.clients.append(made)
        return made

    def device(self, role: str) -> Any:
        from fastapi.testclient import TestClient

        from app.main import app

        browser = self.client(role)
        made = browser.post("/api/app-pairing", json={"address": "https://tasks.example.com"})
        assert made.status_code == 201, made.text
        pairing = made.json()
        secret = parse_qs(urlsplit(pairing["link"]).query)["secret"][0]
        picked = TestClient(app, base_url="https://tasks.example.com").post(
            f"/api/app/1/pairing/{pairing['id']}/key", json={"device": "iPhone"}, headers={"X-Pairing-Secret": secret})
        assert picked.status_code == 200, picked.text
        phone = TestClient(app, base_url="https://tasks.example.com",
                           headers={"Authorization": f"Bearer {picked.json()['key']}"})
        self.clients.append(phone)
        return phone

    def account_id(self, role: str) -> Any:
        return self.ids[role]

    def address(self, role: str) -> str:
        from app.db import SessionLocal
        from app.models import Account

        with SessionLocal() as db:
            row = db.get(Account, self.ids[role])
            assert row is not None
            return row.email

    def _space(self, *, private: bool = False) -> tuple[str, Any]:
        from app.db import SessionLocal
        from app.models import Account
        from app.services import spaces

        with SessionLocal() as db:
            owner = db.get(Account, self.ids["owner"])
            assert owner is not None
            if private:
                found = spaces.ensure_private(db, owner)
            else:
                found = spaces.create(db, owner, f"Family {next(_names)} {uuid.uuid4().hex[:4]}")
            db.commit()
            return "space", found.id

    def thing(self) -> tuple[str, Any]:
        return self._space()

    def unshareable(self) -> tuple[str, Any] | None:
        return self._space(private=True)

    def sees(self, role: str, kind: str, thing_id: Any) -> bool:
        seen = set()
        since = 0
        browser = self.client(role)
        while True:
            answer = browser.get("/api/app/1/changes", params={"since": since})
            assert answer.status_code == 200, answer.text
            body = answer.json()
            for item in body["items"]:
                if item["kind"] == "space":
                    if item["deleted"]:
                        seen.discard(item["id"])
                    else:
                        seen.add(item["id"])
            since = body["cursor"]
            if not body["more"]:
                break
        return str(thing_id) in seen

    def guest_opens(self, url: str) -> bool:
        return False

    def allow_guest_links(self, allowed: bool) -> None:
        return None

    def block(self, role: str) -> None:
        from app.db import SessionLocal
        from app.models import Account, utcnow

        with SessionLocal() as db:
            row = db.get(Account, self.ids[role])
            assert row is not None
            row.blocked_at = utcnow()
            db.commit()

    @contextmanager
    def store(self) -> Iterator[Any]:
        from app.db import SessionLocal
        from app.services.teilen_store import TeilenStore

        with SessionLocal() as db:
            yield TeilenStore(db, base="https://tasks.example.com")
