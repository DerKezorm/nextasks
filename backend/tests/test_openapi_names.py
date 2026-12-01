"""The names of nextasks 0.8.0 in the API's description stay (E53): every way of before keeps its operationId, its
summary and the schema of its body and answer, and every schema of before is still there, so that a generated client
or a snapshot notices nothing. New ways and new schemas may come. ``fixtures/openapi-names-0.8.0.json`` holds the
names of the branch konten."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from app.main import app

BEFORE = json.loads((Path(__file__).parent / "fixtures" / "openapi-names-0.8.0.json").read_text(encoding="utf-8"))

#: Summaries that changed because what the way does changed (E53: so they stay, named to the orchestrator).
CHANGED_WITH_THE_BEHAVIOUR = {
    "DELETE /api/accounts/{account_id}": "Delete an account; for 30 days it can be brought back",
    "PUT /api/accounts/{account_id}/role": "Make an account operator or member (several operators are allowed)",
}

#: Ways taken away on purpose, with what took them: since 0.10.0 the page shares a space with the accounts of the
#: server (the module teilen) and mails no invitations into a space (plan "Teilen – Modul", decision 6). Only the page
#: used this way; the app's invitations (``/api/app/1/spaces/{id}/invites``) stay for the iPhone app of before.
TAKEN_AWAY = {"POST /api/spaces/{space_id}/invites"}
SCHEMAS_TAKEN_AWAY = {"SpaceInviteIn"}


def _ref(schema: dict[str, Any] | None) -> str | None:
    if not schema:
        return None
    found = schema.get("$ref") or next((item["$ref"] for item in schema.get("anyOf", []) if "$ref" in item), None)
    if found:
        return str(found).rsplit("/", 1)[-1]
    items = schema.get("items")
    if schema.get("type") == "array" and isinstance(items, dict) and items.get("$ref"):
        return "array of " + str(items["$ref"]).rsplit("/", 1)[-1]
    return None


def _names() -> dict[str, dict[str, Any]]:
    described = app.openapi()
    names = {}
    for path, methods in described["paths"].items():
        for method, operation in methods.items():
            body = operation.get("requestBody", {}).get("content", {})
            answer = operation.get("responses", {}).get("200", {}).get("content", {}).get("application/json", {})
            names[f"{method.upper()} {path}"] = {
                "operationId": operation.get("operationId"),
                "summary": operation.get("summary"),
                "body": _ref(next(iter(body.values()), {}).get("schema")) if body else None,
                "answer": _ref(answer.get("schema")),
            }
    return names


def test_every_way_of_before_keeps_its_names() -> None:
    now = _names()
    wrong = []
    for way, before in BEFORE["operations"].items():
        found = now.get(way)
        if found is None and way in TAKEN_AWAY:
            continue
        if found is None:
            wrong.append(f"{way}: gone")
            continue
        expected = {**before, "summary": CHANGED_WITH_THE_BEHAVIOUR.get(way, before["summary"])}
        wrong += [f"{way}: {key} {expected[key]!r} -> {found[key]!r}" for key in expected if found[key] != expected[key]]
    assert wrong == []


def test_every_schema_of_before_is_still_there() -> None:
    schemas = set(app.openapi()["components"]["schemas"])
    assert [name for name in BEFORE["schemas"] if name not in schemas and name not in SCHEMAS_TAKEN_AWAY] == []


def test_what_was_taken_away_is_really_gone() -> None:
    """The list above never hides a way that is still there."""
    now = _names()
    assert [way for way in TAKEN_AWAY if way in now] == []
    assert [name for name in SCHEMAS_TAKEN_AWAY if name in app.openapi()["components"]["schemas"]] == []
