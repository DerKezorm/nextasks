""""Aus Immich" in nextasks beyond the module's contract (``tests/neximmich``): a file from Immich goes exactly the way
of ``POST /api/app/1/files``, the way of an upload from the page and the iPhone app.

- It becomes an attachment of the task under Immich's own name, and every device hears of it through ``/changes``.
- A photo loses its place, its device and its times as on upload (``strip_location``); switched off it stays as it came.
- The limit is the server's limit per attachment (``upload_max_mb``, never above 50 MB); a task the person does not see,
  one the server never had and one deleted refuse before anything is loaded from Immich.
- The same attachment sent again (a retry of the page) is the same attachment, not a second one.
"""

from __future__ import annotations

import hashlib
import sys
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.db import SessionLocal
from app.models import Reminder
from app.services import files, settings_service, trash
from app.vendor.neximmich import client as immich_client

from .sync_helpers import API, make_reminder, new_id, person, private_space, state
from .test_app_devices import _device
from .test_photo_privacy import assert_clean, photo, told

sys.path.insert(0, str(Path(__file__).resolve().parent / "neximmich"))
from fake_immich import Asset, FakeImmich, made_key

BASE = "/api/immich"
MB = 1024 * 1024


@pytest.fixture
def immich() -> Iterator[FakeImmich]:
    fake = FakeImmich()
    try:
        yield fake
    finally:
        fake.close()
        immich_client.forget()


def _open(immich: FakeImmich) -> None:
    with SessionLocal() as db:
        settings_service.save(db, {"immich_allowed": True, "immich_address": immich.address})


def _connect(who: TestClient, immich: FakeImmich, *assets: Asset) -> None:
    key = made_key()
    immich.library(key, *assets)
    answer = who.put(BASE, json={"key": key})
    assert answer.status_code == 200 and answer.json()["state"] == "connected", answer.text


def _take(who: TestClient, asset: Asset, reminder: str, attachment: str | None = None, base: str = BASE) -> Any:
    target = {"reminder_id": reminder, "id": attachment or new_id()}
    return who.post(f"{base}/assets/{asset.id}/take", json={"form": "original", "target": target})


def _jpeg(name: str = "IMG_1234.JPG") -> Asset:
    return Asset(taken="2026-11-20T10:00:00+00:00", original=photo(), name=name, mime="image/jpeg")


def test_a_photo_from_immich_is_an_attachment_of_the_task_without_place_and_device(immich: FakeImmich) -> None:
    _open(immich)
    _anna, anna = person("anna")
    _space, list_id = private_space(anna)
    reminder = make_reminder(anna, list_id, "Garden")
    asset = _jpeg()
    _connect(anna, immich, asset)
    attachment = new_id()
    taken = _take(anna, asset, reminder, attachment)
    assert taken.status_code == 201, taken.text
    body = taken.json()
    assert body["ok"] is True and body["current"]["id"] == attachment
    data = body["current"]["data"]
    assert data["reminder_id"] == reminder and data["name"] == "IMG_1234.JPG" and data["mime"] == "image/jpeg"
    kept = files.path_of(data["hash"]).read_bytes()
    # As an upload: the row, the file under its hash and the download agree, and it is not the photo as it came.
    assert data["hash"] == hashlib.sha256(kept).hexdigest() != hashlib.sha256(asset.original).hexdigest()
    assert data["size"] == len(kept)
    assert_clean(kept)
    down = anna.get(f"{API}/files/{attachment}")
    assert down.status_code == 200 and down.content == kept
    assert state(anna)[("attachment", attachment)]["data"]["name"] == "IMG_1234.JPG"


def test_the_iphone_app_takes_the_same_way(immich: FakeImmich) -> None:
    _open(immich)
    _anna, anna = person("anna")
    _space, list_id = private_space(anna)
    reminder = make_reminder(anna, list_id, "Garden")
    asset = _jpeg()
    _connect(anna, immich, asset)
    _key, phone = _device(anna)
    attachment = new_id()
    taken = _take(phone, asset, reminder, attachment, base=f"{API}/immich")
    assert taken.status_code == 201, taken.text
    assert_clean(files.path_of(taken.json()["current"]["data"]["hash"]).read_bytes())
    assert ("attachment", attachment) in state(anna)


def test_switched_off_a_photo_from_immich_stays_as_it_came(immich: FakeImmich) -> None:
    _open(immich)
    with SessionLocal() as db:
        settings_service.save(db, {"strip_location": False})
    _anna, anna = person("anna")
    _space, list_id = private_space(anna)
    asset = _jpeg()
    _connect(anna, immich, asset)
    taken = _take(anna, asset, make_reminder(anna, list_id, "Garden"))
    assert taken.status_code == 201, taken.text
    kept = files.path_of(taken.json()["current"]["data"]["hash"]).read_bytes()
    assert kept == asset.original and told(kept)["gps"]


def test_where_a_file_from_immich_cannot_go_nothing_is_loaded(immich: FakeImmich) -> None:
    _open(immich)
    _anna, anna = person("anna")
    _ben, ben = person("ben")
    _space, list_id = private_space(anna)
    reminder = make_reminder(anna, list_id, "Garden")
    gone = make_reminder(anna, list_id, "Old")
    with SessionLocal() as db:
        # Out of the bin for good: the task is a tombstone (``gone``), as after 30 days.
        row = db.get(Reminder, gone)
        assert row is not None
        trash.purge_reminder(db, row)
        db.commit()
    asset = _jpeg()
    _connect(ben, immich, asset)
    _connect(anna, immich, asset)
    refused = _take(ben, asset, reminder)
    assert refused.status_code == 404 and refused.json()["detail"]["code"] == "not_found", refused.text
    missing = _take(anna, asset, new_id())
    assert missing.status_code == 404 and missing.json()["detail"]["code"] == "parent_missing", missing.text
    deleted_answer = _take(anna, asset, gone)
    assert deleted_answer.status_code == 410 and deleted_answer.json()["detail"]["code"] == "gone", deleted_answer.text
    no_task = anna.post(f"{BASE}/assets/{asset.id}/take", json={"form": "original", "target": {}})
    assert no_task.status_code == 422, no_task.text
    assert immich.calls("/original") == 0
    assert ("attachment",) not in {key[:1] for key in state(anna)}


def test_the_limit_is_the_servers_per_attachment_and_never_above_50_mb(immich: FakeImmich) -> None:
    _open(immich)
    _anna, anna = person("anna")
    _space, list_id = private_space(anna)
    reminder = make_reminder(anna, list_id, "Garden")
    big = Asset(taken="2026-11-20T10:00:00+00:00", original=photo(), size=2 * MB, name="IMG_2.JPG", mime="image/jpeg")
    _connect(anna, immich, big)
    assert anna.get(BASE).json()["picker"]["limit"] == 50 * MB
    with SessionLocal() as db:
        settings_service.save(db, {"upload_max_mb": 500})
    # The environment allows at most 50 MB per attachment, whatever the setting says (``ATTACHMENT_CEILING``).
    assert anna.get(BASE).json()["picker"]["limit"] == 50 * MB
    with SessionLocal() as db:
        settings_service.save(db, {"upload_max_mb": 1})
    assert anna.get(BASE).json()["picker"]["limit"] == MB
    over = _take(anna, big, reminder)
    assert over.status_code == 413 and over.json()["detail"]["code"] == "immich_over_limit", over.text
    assert immich.calls("/original") == 0


def test_the_same_attachment_taken_again_is_the_same_attachment(immich: FakeImmich) -> None:
    _open(immich)
    _anna, anna = person("anna")
    _space, list_id = private_space(anna)
    reminder = make_reminder(anna, list_id, "Garden")
    asset = _jpeg()
    other = _jpeg("IMG_5678.JPG")
    other.original = photo("PNG")
    other.mime = "image/png"
    _connect(anna, immich, asset, other)
    attachment = new_id()
    first = _take(anna, asset, reminder, attachment)
    again = _take(anna, asset, reminder, attachment)
    assert first.status_code == again.status_code == 201, again.text
    assert again.json()["current"]["data"]["hash"] == first.json()["current"]["data"]["hash"]
    clash = _take(anna, other, reminder, attachment)
    assert clash.status_code == 422 and clash.json()["detail"]["code"] == "invalid", clash.text
    assert sum(1 for kind, _id in state(anna) if kind == "attachment") == 1


def test_the_iphone_apps_hear_of_immich_in_hello_and_me() -> None:
    _anna, anna = person("anna")
    assert "immich" in anna.get(f"{API}/hello").json()["features"]
    assert "immich" in anna.get(f"{API}/me").json()["features"]
