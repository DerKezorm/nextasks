"""Sharing a space through the shared module teilen (0.10.0; plan "Teilen – Modul", nexlore): what goes beyond the
module's contract (``tests/nexteilen``, which since teilen 0.1.1 proves the form of a thing without an owner, T3) for a
space of nextasks: the exact dialog, the members and roles behind a share, "Private", leaving alone into the 30 days,
and what nextasks keeps around it: the levels of before become the module's without a loss, the app interface keeps
its words for the iPhone app of before, the page mails no invitation into a space any more."""

from __future__ import annotations

from typing import Any

from fastapi.testclient import TestClient
from sqlalchemy import select, text, update

from app.db import SessionLocal, engine, init_db
from app.models import Account, Member, Space, utcnow
from app.services import backups, teilen_store
from app.vendor.nexpost import testing

from .sync_helpers import API, changes, new_id, person, private_space, put, shared_space, state

SHARE = "/api/sharing"


def _addressed(account: Account, address: str) -> None:
    with SessionLocal() as db:
        db.execute(update(Account).where(Account.id == account.id).values(email=address, email_counted=address))
        db.commit()


def _space(client: TestClient, name: str = "Family") -> str:
    space = new_id()
    assert put(client, "space", space, {"name": name})["ok"]
    return space


def _share(client: TestClient, space: str, account: Account, level: str) -> Any:
    return client.put(f"{SHARE}/space/{space}/people/{account.id}", json={"level": level})


def _code(answer: Any) -> str:
    return answer.json()["detail"]["code"]


def _seen(client: TestClient) -> set[str]:
    return {key[1] for key, item in state(client).items() if key[0] == "space"}


# --- A space has no owner: who manages it shares it, the last of them stays -----------------------------------------


def test_the_manager_sees_the_dialog_of_a_space_without_an_owner_and_itself_among_the_people() -> None:
    anna_account, anna = person("anna")
    space = _space(anna)
    answer = anna.get(f"{SHARE}/space/{space}")
    assert answer.status_code == 200, answer.text
    body = answer.json()
    assert body["thing"] == {"kind": "space", "id": space, "name": "Family"}
    assert body["levels"] == ["edit", "manage"] and body["default_level"] == "edit"
    assert body["owner"] is None and body["me"]["level"] == "manage"
    assert [(row["person"]["id"], row["level"]) for row in body["people"]] == [(anna_account.id, "manage")]
    assert body["guest"]["offered"] is False
    # Alone in it she may leave (the space then waits 30 days for nobody, teilen 0.1.1 ``alone_may_leave``).
    assert body["me"]["may_leave"] is True and body["me"]["leave_refused"] is None


def test_sharing_a_space_makes_a_member_at_once_and_mails_once() -> None:
    _anna_account, anna = person("anna")
    ben_account, ben = person("ben")
    _addressed(ben_account, "ben@example.com")
    space = _space(anna)
    assert space not in _seen(ben)
    with testing.catch_mail() as caught:
        first = _share(anna, space, ben_account, "edit")
        again = _share(anna, space, ben_account, "edit")
        raised = _share(anna, space, ben_account, "manage")
    assert first.status_code == again.status_code == raised.status_code == 200, first.text
    letters = [letter for letter in caught.letters if letter.kind == "share"]
    assert [letter.to for letter in letters] == ["ben@example.com"], "a new share mails, a changed level does not"
    assert "Family" in letters[0].subject and "anna" in letters[0].subject
    assert space in _seen(ben)
    # The app interface keeps its words for the iPhone app of before.
    assert state(ben)[("space", space)]["data"]["role"] == "manager"
    with SessionLocal() as db:
        assert db.get(Member, (space, ben_account.id)).role == "manage"


def test_the_last_manager_stays_and_cannot_change_itself() -> None:
    anna_account, anna = person("anna")
    ben_account, ben = person("ben")
    space = _space(anna)
    _share(anna, space, ben_account, "edit")
    mine = _share(anna, space, anna_account, "edit")
    assert mine.status_code == 422 and _code(mine) == "share_self"
    gone = anna.delete(f"{SHARE}/space/{space}/people/{anna_account.id}")
    assert gone.status_code == 409 and _code(gone) == "share_last_manager"
    # Ben with "edit" neither sees the dialog nor takes anybody out; he may leave.
    assert ben.get(f"{SHARE}/space/{space}").status_code == 403
    assert ben.delete(f"{SHARE}/space/{space}/people/{anna_account.id}").status_code == 403
    _share(anna, space, ben_account, "manage")
    lowered = ben.put(f"{SHARE}/space/{space}/people/{anna_account.id}", json={"level": "edit"})
    assert lowered.status_code == 200 and lowered.json()["me"]["level"] == "manage"
    assert anna.get(f"{SHARE}/space/{space}").status_code == 403
    assert anna.delete(f"{SHARE}/space/{space}/people/{anna_account.id}").status_code == 204
    assert space not in _seen(anna)
    with SessionLocal() as db:
        assert db.get(Member, (space, anna_account.id)) is None


def test_private_is_never_shared_and_a_space_of_others_says_nothing() -> None:
    anna_account, anna = person("anna")
    ben_account, ben = person("ben")
    private, _first = private_space(anna)
    refused = _share(anna, private, ben_account, "edit")
    assert refused.status_code == 409 and _code(refused) == "share_not_shareable"
    # Nobody leaves "Private", although alone in a space one may leave it.
    kept = anna.delete(f"{SHARE}/space/{private}/people/{anna_account.id}")
    assert kept.status_code == 409 and _code(kept) == "share_alone"
    assert private in _seen(anna)
    hers = _space(anna)
    assert ben.get(f"{SHARE}/space/{hers}").status_code == 404
    assert ben.get(f"{SHARE}/space/not-a-space").status_code == 404


def test_a_deleted_space_is_left_by_nobody_and_says_nothing() -> None:
    """teilen 0.1.1 lets people leave a thing in the trash where the store lists their shares; a deleted space lists
    none, so leaving it answers as for any space one does not see."""
    _anna_account, anna = person("anna")
    ben_account, ben = person("ben")
    space = _space(anna)
    _share(anna, space, ben_account, "edit")
    with SessionLocal() as db:
        db.execute(update(Space).where(Space.id == space).values(deleted_at=utcnow()))
        db.commit()
    left = ben.delete(f"{SHARE}/space/{space}/people/{ben_account.id}")
    assert left.status_code == 404 and _code(left) == "share_not_found"
    with SessionLocal() as db:
        assert db.get(Member, (space, ben_account.id)) is not None


def test_every_account_is_offered_with_its_name_even_without_a_space_in_common() -> None:
    """Decision 2 of the plan: the row of every account of the server; addresses never."""
    anna_account, anna = person("anna")
    cleo_account, _cleo = person("cleo")
    _addressed(cleo_account, "cleo@example.com")
    people = anna.get(f"{SHARE}/people").json()["people"]
    assert [(row["id"], row["name"]) for row in people] == [(cleo_account.id, "cleo")]
    assert "cleo@example.com" not in anna.get(f"{SHARE}/people").text
    found = anna.get(f"{SHARE}/people", params={"address": "Cleo@Example.com"}).json()["people"]
    assert [row["id"] for row in found] == [cleo_account.id] and anna_account.id != cleo_account.id


# --- The app interface of before stays -----------------------------------------------------------------------------


def test_the_app_names_shares_and_keeps_invites_and_the_words_of_its_roles() -> None:
    _anna_account, anna = person("anna")
    ben_account, ben = person("ben")
    features = anna.get(f"{API}/me").json()["features"]
    assert "shares" in features and "invites" in features
    space = shared_space(anna, ben)
    assert state(ben)[("space", space)]["data"]["role"] == "member"
    member = state(anna)[("member", f"{space}:{ben_account.id}")]["data"]
    assert member["role"] == "member"
    # The words of before and the module's are both taken; the answer speaks the contract's.
    for word, stored, said in (("manager", "manage", "manager"), ("edit", "edit", "member"),
                               ("manage", "manage", "manager"), ("member", "edit", "member")):
        answer = anna.put(f"{API}/spaces/{space}/members/{ben_account.id}", json={"role": word})
        assert answer.status_code == 200 and answer.json()["role"] == said, (word, answer.text)
        with SessionLocal() as db:
            assert db.get(Member, (space, ben_account.id)).role == stored
    wrong = anna.put(f"{API}/spaces/{space}/members/{ben_account.id}", json={"role": "owner"})
    assert wrong.status_code == 422


def test_the_page_mails_no_invitation_and_the_app_link_still_works() -> None:
    _anna_account, anna = person("anna")
    _ben_account, ben = person("ben")
    space = _space(anna)
    assert anna.post(f"/api/spaces/{space}/invites", json={"email": "x@example.com"}).status_code in (404, 405)
    made = anna.post(f"{API}/spaces/{space}/invites")
    assert made.status_code == 201
    secret = made.json()["link"].rsplit("/", 1)[-1]
    assert ben.post(f"/api/invites/{secret}/accept").status_code == 200
    assert state(ben)[("space", space)]["data"]["role"] == "member"


def test_leaving_alone_leaves_the_space_to_its_30_days_on_both_ways() -> None:
    """"Leave the space": alone in a space, its last manager may go, and the space waits 30 days for nobody; on the
    module's way (the page, since teilen 0.1.1 ``alone_may_leave``) as on the way of the iPhone app of before."""
    anna_account, anna = person("anna")
    space = _space(anna)
    assert anna.delete(f"{SHARE}/space/{space}/people/{anna_account.id}").status_code == 204
    assert space not in _seen(anna)
    before = _space(anna, "Before")
    assert anna.delete(f"{API}/spaces/{before}/members/{anna_account.id}").status_code == 204
    with SessionLocal() as db:
        assert db.get(Space, space).orphaned_at is not None
        assert db.get(Space, before).orphaned_at is not None
        assert db.scalars(select(Member).where(Member.space_id == space)).all() == []


def test_leaving_on_the_app_interface_follows_the_module_too() -> None:
    """The page's "Leave space …" goes the module's way under ``/api/app/1/sharing`` (the session counts there as
    everywhere under ``/api/app/1``): a member leaves, the last manager stays while others are in it."""
    anna_account, anna = person("anna")
    ben_account, ben = person("ben")
    space = _space(anna)
    _share(anna, space, ben_account, "edit")
    stays = anna.delete(f"{API}/sharing/space/{space}/people/{anna_account.id}")
    assert stays.status_code == 409 and _code(stays) == "share_last_manager"
    assert ben.delete(f"{API}/sharing/space/{space}/people/{ben_account.id}").status_code == 204
    assert space not in _seen(ben) and space in _seen(anna)


# --- The levels of before ------------------------------------------------------------------------------------------


def _as_before() -> dict[tuple[str, int], str]:
    """Every row back to the roles 0.9.2 stored (``manager``, ``member``); the levels they stood for."""
    with SessionLocal() as db:
        levels = {(row.space_id, row.account_id): row.role for row in db.scalars(select(Member))}
    with engine.begin() as connection:
        connection.execute(text("UPDATE members SET role = CASE role WHEN 'manage' THEN 'manager' ELSE 'member' END"))
    return levels


def test_the_levels_of_before_become_the_modules_once_and_nothing_is_lost(monkeypatch: Any) -> None:
    anna_account, anna = person("anna")
    ben_account, ben = person("ben")
    cleo_account, cleo = person("cleo")
    space = shared_space(anna, ben, cleo)
    private, _first = private_space(anna)
    meant = _as_before()
    with SessionLocal() as db:
        assert {row.role for row in db.scalars(select(Member))} == {"manager", "member"}
        before = sorted((row.space_id, row.account_id, row.granted_cursor, row.joined_at)
                        for row in db.scalars(select(Member)))
    made: list[str] = []
    monkeypatch.setattr(backups, "create", lambda **values: made.append(values.get("note", "")))
    init_db()
    assert made == ["before the levels of sharing"], "a backup comes first"
    with SessionLocal() as db:
        after = sorted((row.space_id, row.account_id, row.granted_cursor, row.joined_at)
                       for row in db.scalars(select(Member)))
        roles = {(row.space_id, row.account_id): row.role for row in db.scalars(select(Member))}
    assert after == before, "nobody joined or left, nothing changed but the names"
    assert roles == meant
    assert {key: roles[key] for key in ((space, anna_account.id), (space, ben_account.id), (space, cleo_account.id),
                                        (private, anna_account.id))} == {
        (space, anna_account.id): "manage", (space, ben_account.id): "edit", (space, cleo_account.id): "edit",
        (private, anna_account.id): "manage"}
    assert teilen_store.migrate_levels(engine) == 0 and made == ["before the levels of sharing"], "once"
    # The app of before reads what it read; the page's dialog the module's levels; Anna still manages.
    assert state(ben)[("space", space)]["data"]["role"] == "member"
    assert state(anna)[("space", space)]["data"]["role"] == "manager"
    levels = {row["person"]["id"]: row["level"] for row in anna.get(f"{SHARE}/space/{space}").json()["people"]}
    assert levels == {anna_account.id: "manage", ben_account.id: "edit", cleo_account.id: "edit"}
    assert ben.get(f"{SHARE}/space/{space}").status_code == 403
    assert changes(cleo)["cursor"] > 0


def test_a_database_without_levels_of_before_makes_no_backup(monkeypatch: Any) -> None:
    _anna_account, anna = person("anna")
    shared_space(anna)
    made: list[str] = []
    monkeypatch.setattr(backups, "create", lambda **values: made.append(values.get("note", "")))
    assert teilen_store.migrate_levels(engine) == 0
    assert made == []
