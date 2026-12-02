"""neximmich contract tests: nextasks' adapter (copied once from the module's template, now nextasks' file).

The contract tests in ``backend/tests/neximmich/`` run the module inside nextasks: its configuration and store
(``services/immich_store.py``), its routes under ``/api/immich`` and ``/api/app/1/immich``, the right "Immich erlaubt"
of konten 1.3.0, the server's limit per attachment (``upload_max_mb``, 50 MB at most), and a task in the person's
space "Private" as the place a file is taken into (the way of ``POST /api/app/1/files``). The database and the media
folder are the ones of the test session (``tests/conftest.py`` empties the database before every test).
"""

from __future__ import annotations

import itertools
import uuid
from typing import Any
from urllib.parse import parse_qs, urlsplit

from immich_contract import StandardAdapter

ROLES = ("operator", "member", "other")
#: Every request of the page names its tab (changes are refused without it).
WEB = {"X-Nextasks-Client": "tab-immich00"}
API = "/api/app/1"
_names = itertools.count()


class Adapter(StandardAdapter):
    package = "app.vendor.neximmich"
    prefix = "/api/immich"
    app_prefix: str | None = "/api/app/1/immich"
    hello: str | None = "/api/app/1/hello"

    def start(self) -> None:
        from app.db import SessionLocal
        from app.models import MEMBER, OPERATOR, Account
        from app.security import hash_password
        from app.services import immich_store

        immich_store.configure()
        self.ids: dict[str, int] = {}
        self.clients: list[Any] = []
        run = next(_names)
        with SessionLocal() as db:
            for role in ROLES:
                address = f"{role}{run}@example.com"
                row = Account(name=f"immich{run}-{role}", display_name=f"{role.capitalize()} {run}",
                              email=address, email_counted=address, role=OPERATOR if role == "operator" else MEMBER,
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
            f"{API}/pairing/{pairing['id']}/key", json={"device": "iPhone"}, headers={"X-Pairing-Secret": secret})
        assert picked.status_code == 200, picked.text
        phone = TestClient(app, base_url="https://tasks.example.com",
                           headers={"Authorization": f"Bearer {picked.json()['key']}"})
        self.clients.append(phone)
        return phone

    def set_right(self, role: str, allowed: bool) -> None:
        from app.db import SessionLocal
        from app.services.konten_store import KontenStore
        from app.vendor import nexkonten

        with SessionLocal() as db:
            nexkonten.manage.set_right(KontenStore(db), self.ids[role], "immich", allowed,
                                       actor_id=self.ids["operator"])
            db.commit()

    def set_limit_mb(self, megabytes: int) -> None:
        from app.db import SessionLocal
        from app.services import settings_service

        with SessionLocal() as db:
            settings_service.save(db, {"upload_max_mb": megabytes})

    def _changes(self, role: str) -> dict[tuple[str, str], dict[str, Any]]:
        browser = self.client(role)
        held: dict[tuple[str, str], dict[str, Any]] = {}
        since = 0
        while True:
            answer = browser.get(f"{API}/changes", params={"since": since})
            assert answer.status_code == 200, answer.text
            body = answer.json()
            for item in body["items"]:
                key = (item["kind"], item["id"])
                if item["deleted"]:
                    held.pop(key, None)
                else:
                    held[key] = item
            since = body["cursor"]
            if not body["more"]:
                return held

    def target(self, role: str) -> dict[str, Any]:
        # A new task in the first list of the person's space "Private", made the way of the page (``/batch``), and
        # the id the attachment gets, as the page makes it for an upload.
        from app.services import clock, records

        held = self._changes(role)
        space = next(item for (kind, _), item in held.items() if kind == "space" and item["data"]["private"])
        first = next(item for (kind, _), item in held.items()
                     if kind == "list" and item["data"]["space_id"] == space["id"])
        reminder_id = str(uuid.uuid4())
        moment = clock.now_ms()
        fields = {"list_id": first["id"], "title": f"Photos {next(_names)}", "position": "a0"}
        op = {"type": "put", "op_id": str(uuid.uuid4()), "kind": "reminder", "id": reminder_id, "fields": fields,
              "clock": {records.key_of("reminder", name): moment for name in fields}}
        answer = self.client(role).post(f"{API}/batch", json={"ops": [op]})
        assert answer.status_code == 200 and answer.json()["results"][0]["ok"], answer.text
        return {"reminder_id": reminder_id, "id": str(uuid.uuid4())}

    def holds(self, role: str, target: dict[str, Any], answer: dict[str, Any]) -> bool:
        # The file as an upload of the person's own: an attachment of the task, read back through ``/files/{id}``.
        current = answer.get("current") or {}
        data = current.get("data") or {}
        found = self.client(role).get(f"{API}/files/{target['id']}")
        return (bool(answer.get("ok")) and current.get("id") == target["id"]
                and data.get("reminder_id") == target["reminder_id"] and found.status_code == 200
                and len(found.content) > 0)

    def kept_name(self, role: str, target: dict[str, Any], answer: dict[str, Any]) -> str | None:
        # The name the task's details show for the attachment, as every device hears it through ``/changes``.
        item = self._changes(role).get(("attachment", target["id"]))
        return str(item["data"]["name"]) if item is not None else None

    def stored_link(self, role: str) -> str:
        from app.db import SessionLocal
        from app.models_immich import ImmichLink

        with SessionLocal() as db:
            row = db.get(ImmichLink, self.ids[role])
            return row.sealed if row is not None else ""
