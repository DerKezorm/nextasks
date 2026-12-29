"""nextasks's own side of sign-in through providers, what the shared contract tests (``tests/nexoidc``) cannot reach:
the password sign-in that only turns off with an active provider and always lets the operator in, the code of
nextasks's own second factor after a provider that is not trusted with it, how an account proves itself before it links
another provider, the way to a fresh sign-in, the address an account takes from its provider, the operator's unlinking with its notice and the marks in the list of accounts, two instances on one host,
through the shared module.

The provider is the fake of the contract tests (``oidc_helpers``).
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from datetime import timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update

from app.config import get_settings
from app.db import SessionLocal
from app.main import app
from app.middleware import ForwardedProtoMiddleware, forwarded_proto
from app.models import Account, AuthSession, OidcLink, OidcProvider, utcnow
from app.routers import oidc
from app.routers.auth import PENDING_COOKIE
from app.security import SESSION_COOKIE, start_session
from app.services import settings_service, totp
from app.vendor import nexoidc

from . import oidc_helpers
from .conftest import PASSWORD, make_account, new_client
from .oidc_helpers import FakeProvider, come_back, error_in, location, sign_in_via_oidc
from .test_notifications import Postbox, mail_server, postbox, text_of  # noqa: F401

# The fixture of the provider, under the name pytest looks for.
provider = oidc_helpers.provider


def _row(name: str) -> Account:
    with SessionLocal() as db:
        row = db.query(Account).filter_by(name=name).one()
        db.expunge(row)
    return row


def _entries(client: TestClient) -> list[dict[str, Any]]:
    answer = client.get("/api/oidc/admin/providers")
    assert answer.status_code == 200, answer.text
    return answer.json()


def _save(client: TestClient, entry: dict[str, Any], **changes: Any) -> dict[str, Any]:
    body = {key: entry[key] for key in ("label", "issuer", "client_id", "scopes", "enabled", "auto_create",
                                        "trusts_second_factor")}
    answer = client.put(f"/api/oidc/admin/providers/{entry['id']}", json={**body, "client_secret": "", **changes})
    assert answer.status_code == 200, answer.text
    return answer.json()


def _link(client: TestClient, name: str, fake_provider: FakeProvider, subject: str, *, slug: str = "sso",
          email: str = "") -> None:
    """``name`` (password ``PASSWORD``) links itself to ``subject`` at the provider."""
    with new_client(_row(name)) as member:
        member.follow_redirects = False
        back = oidc_helpers.link(member, fake_provider, PASSWORD, slug=slug, sub=subject, email=email or None)
        assert error_in(back) is None, location(back)


def _who(browser: TestClient) -> str | None:
    me = browser.get("/api/auth/me")
    return me.json()["name"] if me.status_code == 200 else None


# --- The password sign-in (blueprint 01) -------------------------------------------------------------------------


def test_the_password_sign_in_turns_off_only_with_an_active_provider_and_the_operator_keeps_it(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    make_account("anna")
    refused = client.put("/api/settings", json={"password_login": False})
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "provider_first"
    entry = oidc_helpers.configure(client, provider)
    assert client.put("/api/settings", json={"password_login": False}).status_code == 200
    methods = client.get("/api/auth/methods").json()
    assert methods["password"] is False and methods["providers"] == [{"slug": "sso", "label": "Test SSO"}]
    with new_client() as stranger:
        anna = stranger.post("/api/auth/login", json={"name": "anna", "password": PASSWORD})
        assert anna.status_code == 403 and anna.json()["detail"]["code"] == "password_login_off"
        assert stranger.post("/api/auth/login", json={"name": "tester", "password": PASSWORD}).status_code == 200
    # A provider switched off is no button any more.
    _save(client, entry, enabled=False)
    assert client.get("/api/auth/methods").json()["providers"] == []


# --- The second factor after a provider (blueprint 01) -------------------------------------------------------------


def _with_second_factor(name: str) -> str:
    seed = totp.generate_seed()
    with SessionLocal() as db:
        row = db.query(Account).filter_by(name=name).one()
        row.totp_secret_enc = totp.seal_seed(seed)
        db.commit()
    return seed


def test_a_provider_not_trusted_with_the_second_factor_leaves_the_code_to_nextasks(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    entry = oidc_helpers.configure(client, provider, auto_create=False)
    make_account("anna")
    _link(client, "anna", provider, "anna-sub")
    seed = _with_second_factor("anna")
    # Trusted (from the start): in without a code.
    browser = oidc_helpers.fresh_browser()
    back = sign_in_via_oidc(browser, provider, sub="anna-sub")
    assert location(back) == "/" and _who(browser) == "anna"
    _save(client, entry, trusts_second_factor=False)
    browser = oidc_helpers.fresh_browser()
    back = sign_in_via_oidc(browser, provider, sub="anna-sub")
    assert location(back) == "/login?step=code" and _who(browser) is None
    waiting = browser.cookies.get(PENDING_COOKIE)
    assert waiting is not None and totp.get_pending(waiting) is not None
    assert totp.PENDING_SECONDS == 300 and totp.MAX_ATTEMPTS == 5
    done = browser.post("/api/auth/login/totp", json={"code": totp.code_at(seed, time.time())})
    assert done.status_code == 200, done.text
    assert _who(browser) == "anna"
    # Five wrong codes end the waiting sign-in, as after the password.
    browser = oidc_helpers.fresh_browser()
    sign_in_via_oidc(browser, provider, sub="anna-sub")
    for attempt in range(1, 6):
        wrong = browser.post("/api/auth/login/totp", json={"code": "000000"})
        expected = "second_factor_expired" if attempt == 5 else "totp_code_wrong"
        assert wrong.status_code == 401 and wrong.json()["detail"]["code"] == expected, (attempt, wrong.text)
    assert _who(browser) is None


def test_the_page_a_direct_link_asked_for_survives_the_code_step_after_a_provider(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    entry = oidc_helpers.configure(client, provider, auto_create=False)
    make_account("anna")
    _link(client, "anna", provider, "anna-sub")
    _with_second_factor("anna")
    _save(client, entry, trusts_second_factor=False)
    browser = oidc_helpers.fresh_browser()
    back = sign_in_via_oidc(browser, provider, sub="anna-sub", next_path="/app-connect?code=ab12")
    assert location(back) == "/login?step=code&next=%2Fapp-connect%3Fcode%3Dab12"
    assert browser.cookies.get(oidc.NEXT_COOKIE) is None
    # A page not of nextasks' own does not go along.
    browser = oidc_helpers.fresh_browser()
    back = sign_in_via_oidc(browser, provider, sub="anna-sub", next_path="//evil.example/x")
    assert location(back) == "/login?step=code"


# --- The account a provider vouches for ------------------------------------------------------------------------


def test_a_blocked_account_does_not_get_in_through_the_provider(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    oidc_helpers.configure(client, provider, auto_create=False)
    anna = make_account("anna")
    _link(client, "anna", provider, "anna-sub")
    assert client.post(f"/api/accounts/{anna.id}/block", json={"current_password": PASSWORD}).status_code == 204
    browser = oidc_helpers.fresh_browser()
    back = sign_in_via_oidc(browser, provider, sub="anna-sub")
    assert error_in(back) == "account_blocked" and _who(browser) is None


def test_an_account_through_the_provider_only_follows_its_address_one_with_a_password_keeps_its_own(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    entry = oidc_helpers.configure(client, provider)
    browser = oidc_helpers.fresh_browser()
    sign_in_via_oidc(browser, provider, sub="p-1", preferred_username="mia", email="mia@example.com")
    assert (_row("mia").email, _row("mia").email_source) == ("mia@example.com", "provider")
    sign_in_via_oidc(oidc_helpers.fresh_browser(), provider, sub="p-1", preferred_username="mia",
                     email="mia.new@example.com")
    assert _row("mia").email == "mia.new@example.com", "it follows the provider"
    # An address another account has is never taken.
    make_account("lena")
    with SessionLocal() as db:
        db.query(Account).filter_by(name="lena").one().email = "lena@example.com"
        db.commit()
    sign_in_via_oidc(oidc_helpers.fresh_browser(), provider, sub="p-1", preferred_username="mia",
                     email="LENA@example.com")
    assert _row("mia").email == "mia.new@example.com"
    # An account with a password keeps its own, linked or not.
    make_account("anna")
    _link(client, "anna", provider, "anna-sub", email="anna.sso@example.com")
    assert _row("anna").email == ""
    sign_in_via_oidc(oidc_helpers.fresh_browser(), provider, sub="anna-sub", email="anna.sso@example.com")
    assert _row("anna").email == ""
    # With its last link the address from the provider goes; an own one would stay.
    assert client.delete(f"/api/oidc/admin/providers/{entry['id']}").status_code == 200
    assert (_row("mia").email, _row("mia").email_source) == ("", "")
    assert _row("lena").email == "lena@example.com"


def test_a_sign_in_leaves_no_secret_in_the_log(client: TestClient, operator: Account, provider: FakeProvider,
                                               caplog: pytest.LogCaptureFixture) -> None:
    oidc_helpers.configure(client, provider)
    caplog.set_level(logging.DEBUG)
    browser = oidc_helpers.fresh_browser()
    started = browser.get("/api/oidc/sso/start", follow_redirects=False)
    target = location(started)
    query = oidc_helpers.fakes.query_of(target)
    params = provider.authorize(target)
    back = browser.get(f"{oidc_helpers.fakes.query_of(target)['redirect_uri'].split('testserver')[1]}"
                       f"?code={params['code']}&state={params['state']}")
    assert location(back) == "/" and _who(browser) == "alex"
    text = caplog.text
    for secret in (provider.client_secret, params["code"], params["state"], query["nonce"],
                   started.cookies.get(nexoidc.current().cookie_name) or "attempt-cookie"):
        assert secret not in text
    assert "alex@example.com" not in text


# --- Required second factor and the provider (decided 10.10.2026) ---------------------------------------------------


def _require_second_factor() -> None:
    with SessionLocal() as db:
        settings_service.save(db, {"two_factor_required": True})


def test_a_sign_in_at_a_provider_trusted_with_the_second_factor_forces_no_second_factor_the_password_sign_in_does(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    """The same password account, no second factor of its own, "second factor required" on: the demand holds for its
    sign-in with the password, not for one at a provider that checks the second factor itself."""
    entry = oidc_helpers.configure(client, provider, auto_create=False)
    make_account("anna")
    _link(client, "anna", provider, "anna-sub")
    _require_second_factor()
    by_password = oidc_helpers.fresh_browser()
    assert by_password.post("/api/auth/login", json={"name": "anna", "password": PASSWORD}).status_code == 200
    assert _must_set_up(by_password) is True
    by_provider = oidc_helpers.fresh_browser()
    assert location(sign_in_via_oidc(by_provider, provider, sub="anna-sub")) == "/"
    assert _must_set_up(by_provider) is False
    assert _must_set_up(by_password) is True, "each sign-in on its own, one does not carry the other"
    # A provider that is not trusted with it is no better than the password (the operator is locked out by the demand
    # too, so the switch is turned in the database).
    with SessionLocal() as db:
        db.get(OidcProvider, entry["id"]).trusts_second_factor = False  # type: ignore[union-attr]
        db.commit()
    untrusted = oidc_helpers.fresh_browser()
    assert location(sign_in_via_oidc(untrusted, provider, sub="anna-sub")) == "/"
    assert _must_set_up(untrusted) is True
    # An account that signs in only at the provider owes a passkey like every other (konten 1.4.0, E70), where one can
    # be added here; without a public https address it is spared, so that nobody is shut out without a way in.
    with SessionLocal() as db:
        db.query(Account).filter_by(name="anna").one().sign_in = "oidc"
        db.commit()
    assert _must_set_up(untrusted) is False, "no public https address: no passkey possible here"
    with SessionLocal() as db:
        settings_service.save(db, {"public_url": "https://tasks.example.com"})
    assert _must_set_up(untrusted) is True, "its sign-in at the provider that is not trusted with it"
    assert _must_set_up(by_provider) is False, "the sign-in at the trusted provider stays spared"


# --- Behind a proxy that ends TLS (module 1.0.10, "Hinter einem Proxy") ------------------------------------------------


def _seen_by(peer: str, headers: dict[str, str]) -> str:
    """The address of the request as the authentik card sees it (``seen``), from a sender at ``peer``."""
    sender = TestClient(app, base_url="http://tasks.example.com", client=(peer, 50000))
    sender.cookies.set(SESSION_COOKIE, _operator_cookie())
    answer = sender.get("/api/oidc/authentik/address", headers={"X-Nextasks-Client": "tab-proxy0000", **headers})
    assert answer.status_code == 200, answer.text
    return str(answer.json()["seen"])


def _operator_cookie() -> str:
    with SessionLocal() as db:
        row = db.query(Account).filter_by(name="tester").one()
        return start_session(db, row, "127.0.0.1", "tests")


def test_a_proxy_nextasks_trusts_hands_on_the_scheme_and_nobody_else_does(
        client: TestClient, operator: Account, monkeypatch: pytest.MonkeyPatch) -> None:
    https = {"X-Forwarded-Proto": "https"}
    # Out of the box (no trusted proxy), nothing changes: the header is not believed from anybody.
    assert _seen_by("10.9.0.5", https) == "http://tasks.example.com"
    monkeypatch.setattr(get_settings(), "trusted_proxies", "10.9.0.0/16")
    assert _seen_by("10.9.0.5", https) == "https://tasks.example.com", "the trusted proxy ends TLS"
    assert _seen_by("203.0.113.7", https) == "http://tasks.example.com", "any other sender writes what it likes"
    assert _seen_by("10.9.0.5", {}) == "http://tasks.example.com", "no header, no change"
    assert _seen_by("10.9.0.5", {"X-Forwarded-Proto": "javascript"}) == "http://tasks.example.com"
    # What stands left of the proxy's own value a sender wrote itself.
    assert _seen_by("10.9.0.5", {"X-Forwarded-Proto": "https, http"}) == "http://tasks.example.com"
    assert _seen_by("10.9.0.5", {"X-Forwarded-Proto": "http, https"}) == "https://tasks.example.com"
    # Only the scheme: the host stays the one of the request.
    assert _seen_by("10.9.0.5", {**https, "X-Forwarded-Host": "evil.example.net"}) == "https://tasks.example.com"


def test_the_forwarded_scheme_is_the_rightmost_value_of_the_last_line_and_a_known_one() -> None:
    """One reading for the scheme and the cookie (#job-231): last header line, rightmost value, any case, and only a
    scheme this kind of connection has; anything else is no value at all."""
    def lines(*values: str) -> list[tuple[bytes, bytes]]:
        return [(b"host", b"tasks.example.com"), *((b"x-forwarded-proto", value.encode()) for value in values)]

    assert forwarded_proto(lines(), "http") is None
    assert forwarded_proto(lines("https"), "http") == "https"
    assert forwarded_proto(lines(" HTTPS "), "http") == "https"
    assert forwarded_proto([(b"X-Forwarded-Proto", b"https")], "http") == "https", "the name without regard to case"
    assert forwarded_proto(lines("http, https"), "http") == "https"
    assert forwarded_proto(lines("https, http"), "http") == "http"
    assert forwarded_proto(lines("https", "http"), "http") == "http", "the last line is the proxy's"
    assert forwarded_proto(lines("http", "https"), "http") == "https"
    assert forwarded_proto(lines("javascript"), "http") is None
    assert forwarded_proto(lines("https, "), "http") is None, "an empty last value is no value"
    assert forwarded_proto(lines("wss"), "http") is None
    assert forwarded_proto(lines("wss"), "websocket") == "wss"
    assert forwarded_proto(lines("https"), "websocket") is None
    assert forwarded_proto(lines("https"), "lifespan") is None


def test_a_trusted_proxy_hands_on_the_scheme_of_a_websocket_too(monkeypatch: pytest.MonkeyPatch) -> None:
    seen: list[str] = []

    async def inner(scope: dict, receive: object, send: object) -> None:
        seen.append(scope["scheme"])

    def call(kind: str, peer: str, proto: bytes) -> str:
        scope = {"type": kind, "scheme": "ws" if kind == "websocket" else "http", "client": (peer, 50000),
                 "headers": [(b"x-forwarded-proto", proto)]}
        asyncio.run(ForwardedProtoMiddleware(inner)(scope, None, None))
        return seen.pop()

    assert call("websocket", "10.9.0.5", b"wss") == "ws", "out of the box nobody is believed"
    monkeypatch.setattr(get_settings(), "trusted_proxies", "10.9.0.0/16")
    assert call("websocket", "10.9.0.5", b"wss") == "wss"
    assert call("websocket", "10.9.0.5", b"https") == "ws", "not a scheme of a WebSocket"
    assert call("websocket", "203.0.113.7", b"wss") == "ws"
    assert call("http", "10.9.0.5", b"wss") == "http", "not a scheme of a request"


def _must_set_up(browser: TestClient) -> bool:
    me = browser.get("/api/auth/me")
    assert me.status_code == 200, me.text
    blocked = browser.get("/api/api-tokens")
    required = me.json()["second_factor_setup_required"]
    assert required is (blocked.status_code == 403), (required, blocked.status_code)
    return bool(required)


# --- After the provider, the passkey as after the password (konten 1.4.0) ---------------------------------------------

LOCAL_PAGE = "http://localhost:5510"


def _passkey_of(browser: TestClient, password: str = "") -> Any:
    """Adds a passkey in software to the signed-in account of ``browser``; returns the device that holds it."""
    from .nexkonten.webauthn_device import Device

    here = {"Origin": LOCAL_PAGE}
    begun = browser.post("/api/auth/passkeys/begin", json={"password": password}, headers=here)
    assert begun.status_code == 200, begun.text
    device = Device(LOCAL_PAGE, "localhost")
    done = browser.post("/api/auth/passkeys/finish", headers=here, json={
        "token": begun.json()["token"], "credential": device.create(begun.json()["options"]), "name": "Phone"})
    assert done.status_code == 200, done.text
    return device


def _passkey_sign_in(browser: TestClient, device: Any) -> Any:
    here = {"Origin": LOCAL_PAGE}
    begun = browser.post("/api/auth/passkey/begin", headers=here)
    assert begun.status_code == 200, begun.text
    return browser.post("/api/auth/passkey/finish", headers=here, json={
        "token": begun.json()["token"], "credential": device.get(begun.json()["options"])})


def _https_browser() -> TestClient:
    """A browser without a session at an https address: with a public https address entered the provider's cookies
    are ``Secure`` and come back only there."""
    return TestClient(app, base_url="https://testserver", follow_redirects=False,
                      headers={"X-Nextasks-Client": "tab-https0000"})


def _require_with_passkeys_possible(*, trusted: bool) -> None:
    with SessionLocal() as db:
        settings_service.save(db, {"two_factor_required": True, "public_url": "https://tasks.example.com"})
        for entry in db.query(OidcProvider).all():
            entry.trusts_second_factor = trusted
        db.commit()


def _provider_only_with_passkey(client: TestClient, provider: FakeProvider) -> Any:
    """An account made at the provider (no password) with a passkey added in its first, trusted sign-in."""
    oidc_helpers.configure(client, provider)
    first = oidc_helpers.fresh_browser()
    assert location(sign_in_via_oidc(first, provider, sub="pk-1", preferred_username="paula")) == "/"
    return _passkey_of(first)


def test_after_a_provider_that_is_not_trusted_an_account_without_a_password_waits_for_its_passkey(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    device = _provider_only_with_passkey(client, provider)
    _require_with_passkeys_possible(trusted=False)
    browser = _https_browser()
    assert location(sign_in_via_oidc(browser, provider, sub="pk-1")) == "/login?step=code&passkey=1"
    assert browser.get("/api/auth/me").status_code == 401, "nothing opens before the passkey"
    done = _passkey_sign_in(browser, device)
    assert done.status_code == 200, done.text
    assert _who(browser) == "paula"
    # Without a recovery code left the passkey is the only way on (``code=0``), as after the password.
    with SessionLocal() as db:
        db.query(Account).filter_by(name="paula").one().totp_recovery = ""
        db.commit()
    again = _https_browser()
    assert location(sign_in_via_oidc(again, provider, sub="pk-1")) == "/login?step=code&passkey=1&code=0"


def test_after_a_trusted_provider_the_same_account_gets_in_at_once(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    """Also where the account is linked to a provider that is not trusted as well (so that its devices and keys are not
    spared): the sign-in at the trusted one goes straight on."""
    _provider_only_with_passkey(client, provider)
    other = oidc_helpers.add_provider(client, provider, slug="other", label="Other")
    _require_with_passkeys_possible(trusted=True)
    with SessionLocal() as db:
        db.get(OidcProvider, other["id"]).trusts_second_factor = False
        paula = db.query(Account).filter_by(name="paula").one()
        db.add(OidcLink(provider_id=other["id"], subject="pk-other", account_id=paula.id, issuer="test"))
        db.commit()
    browser = _https_browser()
    assert location(sign_in_via_oidc(browser, provider, sub="pk-1")) == "/"
    assert _who(browser) == "paula"
    assert browser.get("/api/auth/me").json()["second_factor_setup_required"] is False


def test_after_a_provider_that_is_not_trusted_a_password_account_with_only_a_passkey_waits_too(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    oidc_helpers.configure(client, provider, auto_create=False)
    make_account("anna")
    _link(client, "anna", provider, "anna-sub")
    with new_client(_row("anna")) as member:
        device = _passkey_of(member, PASSWORD)
    _require_with_passkeys_possible(trusted=False)
    with SessionLocal() as db:
        # Members sign in at the provider only: the passkey still finishes a sign-in parked after it.
        settings_service.save(db, {"password_login": False})
    browser = _https_browser()
    assert location(sign_in_via_oidc(browser, provider, sub="anna-sub")).startswith("/login?step=code&passkey=1")
    assert browser.get("/api/auth/me").status_code == 401
    done = _passkey_sign_in(browser, device)
    assert done.status_code == 200, done.text
    assert _who(browser) == "anna"


# --- Another provider for the own account (oidc 1.4.0) ----------------------------------------------------------------


def _lea_and_another_provider(client: TestClient, provider: FakeProvider, browser: TestClient) -> FakeProvider:
    """``lea`` came through ``sso`` and has no password; ``new`` is a second active provider."""
    oidc_helpers.configure(client, provider)
    other = provider.network.add(FakeProvider("https://new.example.com"))  # type: ignore[attr-defined]
    other.person = {"sub": "lea-new", "preferred_username": "lea"}
    oidc_helpers.add_provider(client, other, slug="new", label="New")
    assert location(sign_in_via_oidc(browser, provider, sub="lea-old", preferred_username="lea")) == "/"
    assert _who(browser) == "lea"
    return other


def _subjects(name: str) -> set[str]:
    with SessionLocal() as db:
        return set(db.scalars(select(OidcLink.subject).join(Account, Account.id == OidcLink.account_id)
                              .where(Account.name == name)))


def _rows(browser: TestClient) -> list[tuple[str, str, bool]]:
    return [(row["confirm"], row["confirm_label"], row["only"]) for row in browser.get("/api/oidc/me").json()]


def test_the_account_says_how_it_confirms_a_linking_never_the_request(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    lea = oidc_helpers.fresh_browser()
    other = _lea_and_another_provider(client, provider, lea)
    make_account("tom")
    _link(client, "tom", provider, "tom-old")
    with new_client(_row("tom")) as tom:
        assert _rows(tom) == [("password", "", False), ("password", "", False)]
        # tom has a password: none sent is a wrong one, although his provider could confirm him.
        refused = tom.post("/api/oidc/new/link", json={"password": ""})
        assert refused.status_code == 401 and refused.json()["detail"]["code"] == "wrong_password", refused.text
        assert "set-cookie" not in refused.headers
        straight = tom.post("/api/oidc/new/link", json={"password": PASSWORD}).json()["url"]
        assert straight.startswith(f"{other.base}/authorize?")
    assert _rows(lea) == [("provider", "Test SSO", True), ("provider", "Test SSO", False)]
    # lea has none: one sent along changes nothing, her provider confirms her.
    for sent in ("", PASSWORD):
        url = lea.post("/api/oidc/new/link", json={"password": sent}).json()["url"]
        assert url.startswith(f"{provider.base}/authorize?") and "max_age=300" in url


def test_an_account_without_a_password_moves_to_another_provider_and_keeps_its_last_way_in(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    lea = oidc_helpers.fresh_browser()
    other = _lea_and_another_provider(client, provider, lea)
    onward = location(come_back(lea, provider, lea.post("/api/oidc/new/link", json={"password": ""}).json()["url"]))
    assert _subjects("lea") == {"lea-old"}, "confirmed, not linked yet"
    assert location(come_back(lea, other, onward)) == "/account?linked=new"
    assert _subjects("lea") == {"lea-old", "lea-new"}
    assert lea.delete("/api/oidc/sso/link").status_code == 204
    last = lea.delete("/api/oidc/new/link")
    assert last.status_code == 409 and last.json()["detail"]["code"] == "oidc_only_account"
    assert _subjects("lea") == {"lea-new"}
    again = oidc_helpers.fresh_browser()
    assert location(sign_in_via_oidc(again, other, slug="new", sub="lea-new")) == "/" and _who(again) == "lea"


@pytest.mark.parametrize(("step", "owes"), [("confirm", False), ("confirm", True), ("link", False), ("link", True)])
def test_a_session_that_still_owes_its_second_factor_finishes_neither_step_of_a_linking(
        client: TestClient, operator: Account, provider: FakeProvider, step: str, owes: bool) -> None:
    with SessionLocal() as db:
        settings_service.save(db, {"public_url": "https://tasks.example.com"})
    lea = _https_browser()
    other = _lea_and_another_provider(client, provider, lea)
    # The sign-in that counts here is one at a provider nextasks does not trust with the second factor.
    with SessionLocal() as db:
        db.execute(update(OidcProvider).values(trusts_second_factor=False))
        db.commit()
    assert location(sign_in_via_oidc(lea, provider, sub="lea-old", preferred_username="lea")) == "/"
    url, fake = lea.post("/api/oidc/new/link", json={"password": ""}).json()["url"], provider
    if step == "link":
        url, fake = location(come_back(lea, provider, url)), other
        assert url.startswith(f"{other.base}/authorize?")
    # The operator asks a second factor of everybody while the browser is away at the provider.
    with SessionLocal() as db:
        settings_service.save(db, {"two_factor_required": owes})
    assert lea.get("/api/auth/me").json()["second_factor_setup_required"] is owes
    onward = location(come_back(lea, fake, url))
    if owes:
        assert onward == "/account?error=oidc_link_mismatch"
    elif step == "confirm":
        assert onward.startswith(f"{other.base}/authorize?")
    else:
        assert onward == "/account?linked=new"
    assert _subjects("lea") == ({"lea-old", "lea-new"} if step == "link" and not owes else {"lea-old"})


# --- The way to a fresh sign-in ----------------------------------------------------------------------------------------


def test_a_refused_change_without_a_password_names_the_provider_and_a_fresh_sign_in_there_opens_it(
        client: TestClient, operator: Account, provider: FakeProvider) -> None:
    lea = oidc_helpers.fresh_browser()
    _lea_and_another_provider(client, provider, lea)
    with SessionLocal() as db:
        db.execute(update(AuthSession).where(AuthSession.account_id == _row("lea").id)
                   .values(created_at=utcnow() - timedelta(minutes=6)))
        db.commit()
    changes = ({"name": "lea.new"}, {"email": "lea@example.com"})
    for change in changes:
        refused = lea.put("/api/me/profile", json=change)
        assert refused.status_code == 403, refused.text
        detail = refused.json()["detail"]
        assert detail["code"] == "fresh_sign_in_required"
        assert detail["providers"] == [{"slug": "sso", "label": "Test SSO"}]
    plain = location(lea.get("/api/oidc/sso/start"))
    assert "prompt=" not in plain, "an ordinary sign-in lets the provider's session through"
    started = location(lea.get("/api/oidc/sso/start", params={"fresh": "1", "next": "/settings/profile"}))
    assert oidc_helpers.fakes.query_of(started)["prompt"] == "login"
    assert started.startswith(plain.split("?")[0]) and "max_age" not in started
    assert location(come_back(lea, provider, started)) == "/settings/profile"
    for change in changes:
        saved = lea.put("/api/me/profile", json=change)
        assert saved.status_code == 200, saved.text


# --- Taking the address of a provider, up to where it counts -----------------------------------------------------------


@pytest.mark.parametrize("with_mail", [True, False])
def test_the_address_of_a_provider_counts_after_its_link_where_mails_go_out_and_at_once_without(
        client: TestClient, operator: Account, provider: FakeProvider,
        postbox: type[Postbox], with_mail: bool) -> None:  # noqa: F811
    oidc_helpers.configure(client, provider, auto_create=False)
    make_account("anna")
    _link(client, "anna", provider, "anna-sub", email="anna@example.com")
    if with_mail:
        mail_server()
    postbox.sent.clear()
    with new_client(_row("anna")) as anna:
        for wrong in ({}, {"password": "not the password"}):
            refused = anna.post("/api/oidc/me/address", json=wrong)
            assert refused.status_code == 401 and refused.json()["detail"]["code"] == "wrong_password", refused.text
        me = anna.get("/api/auth/me").json()
        assert (me["email"], me["provider_email"], postbox.sent) == ("", "anna@example.com", [])
        taken = anna.post("/api/oidc/me/address", json={"password": PASSWORD})
        assert taken.status_code == 200, taken.text
        me = anna.get("/api/auth/me").json()
        # The offer is gone either way: an address that waits for its link is not offered again.
        assert (me["email"], me["pending_email"] or "", me["provider_email"]) == (
            ("", "anna@example.com", "") if with_mail else ("anna@example.com", "", ""))
        assert [mail["To"] for mail in postbox.sent] == (["anna@example.com"] if with_mail else [])
        if with_mail:
            link = re.search(r"/confirm-email/(\S+)", text_of(postbox.sent[0]))
            assert link is not None
            opened = oidc_helpers.fresh_browser().post("/api/email/confirm", json={"token": link[1]})
            assert opened.status_code == 200, opened.text
            me = anna.get("/api/auth/me").json()
            assert (me["email"], me["pending_email"] or "") == ("anna@example.com", "")
