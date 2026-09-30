"""The Oracle client: pinned public connections, no redirects, the HDL handshake.

Responses are recorded shapes served through httpx2.MockTransport; the
pinning backend is exercised with a stand-in resolver and connector, and once
through the real httpx stack.
"""

import base64
import socket
from typing import Any

import httpcore2 as httpcore
import httpx2 as httpx
import pytest

from charlie.models import PodStatus
from charlie.oracle.client import HDL_DATASETS, MAX_BYTES, OracleClient, handshake
from charlie.oracle.net import PublicOnlyBackend, UnsafeTarget, check_url, pinned_transport

BASE = "https://acme-uat.fa.oraclecloud.com"


def client_for(
    handler: Any,
    base: str = BASE,
    password: str = "s3cret",  # noqa: S107
) -> tuple[OracleClient, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def record(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        result: httpx.Response = handler(request)
        return result

    oracle = OracleClient(base, "SVC_HDL", password, transport=httpx.MockTransport(record))
    return oracle, seen


def answer(status: int, **kwargs: Any) -> Any:
    return lambda request: httpx.Response(status, **kwargs)


# ------------------------------------------------------------ the handshake
def test_200_is_connected() -> None:
    oracle, seen = client_for(answer(200, json={"items": [], "count": 0}))
    result = handshake(oracle)
    assert result.status is PodStatus.connected
    assert result.detail.startswith("HDL REST answered in ") and result.detail.endswith(" ms")
    assert seen[0].url.path == HDL_DATASETS
    assert dict(seen[0].url.params) == {"limit": "1", "onlyData": "true"}


def test_401_is_a_rejected_password() -> None:
    result = handshake(client_for(answer(401))[0])
    assert result.status is PodStatus.rejected
    assert result.detail == "The pod rejected the service account's password"


def test_403_is_a_missing_role_naming_the_account() -> None:
    result = handshake(client_for(answer(403))[0])
    assert result.status is PodStatus.rejected
    assert result.detail == "Signed in, but SVC_HDL lacks the HCM Data Loader role"


def test_a_redirect_is_reported_and_not_followed() -> None:
    oracle, seen = client_for(answer(302, headers={"Location": "https://login.evil.example/sso"}))
    result = handshake(oracle)
    assert result.status is PodStatus.unreachable
    assert result.detail == "The pod redirected to login.evil.example; check the URL"
    assert len(seen) == 1  # the password never went to the other host


def test_a_server_error_is_unreachable() -> None:
    result = handshake(client_for(answer(503))[0])
    assert (result.status, result.detail) == (PodStatus.unreachable, "The pod answered 503")


@pytest.mark.parametrize(
    ("error", "detail"),
    [
        (httpx.ConnectTimeout, "Timed out connecting after 5 s"),
        (httpx.ReadTimeout, "The pod did not answer within 30 s"),
        (httpx.ConnectError, "Could not connect to acme-uat.fa.oraclecloud.com"),
    ],
)
def test_network_failures_are_unreachable(error: type[Exception], detail: str) -> None:
    def fail(request: httpx.Request) -> httpx.Response:
        raise error("boom")  # type: ignore[call-arg]

    result = handshake(client_for(fail)[0])
    assert (result.status, result.detail) == (PodStatus.unreachable, detail)


def test_an_oversized_answer_is_refused() -> None:
    result = handshake(client_for(answer(200, content=b"x" * (MAX_BYTES + 1)))[0])
    assert result.status is PodStatus.unreachable
    assert result.detail == "The pod's answer was larger than 5 MB"


# --------------------------------------------------------------- requests
def test_basic_auth_carries_any_password_as_utf8() -> None:
    oracle, seen = client_for(answer(200, json={}), password="pässwörd€")
    handshake(oracle)
    scheme, _, token = seen[0].headers["authorization"].partition(" ")
    assert scheme == "Basic"
    assert base64.b64decode(token).decode("utf-8") == "SVC_HDL:pässwörd€"
    assert seen[0].headers["user-agent"] == "Mythics-HDL-Console"


@pytest.mark.parametrize("base", [BASE + "/", BASE + "//", BASE + "/hcm/"])
def test_base_url_is_normalised(base: str) -> None:
    oracle, seen = client_for(answer(200, json={}), base=base)
    handshake(oracle)
    assert "//hcmRestApi" not in str(seen[0].url)
    assert str(seen[0].url).startswith(base.rstrip("/") + "/hcmRestApi/")


def test_the_password_is_not_in_the_client_repr() -> None:
    oracle, _ = client_for(answer(200), password="topsecret")
    assert "topsecret" not in repr(oracle) and "topsecret" not in str(vars(oracle))


# ------------------------------------------------------------ target checks
@pytest.mark.parametrize(
    "url",
    [
        "http://acme.example",
        "ftp://acme.example",
        "https://",
        "https://127.0.0.1",
        "https://10.1.2.3",
        "https://[::1]",
        "https://169.254.169.254",
        "https://[64:ff9b::a00:1]",
    ],
)
def test_unsafe_urls_are_refused(url: str) -> None:
    with pytest.raises(UnsafeTarget):
        check_url(url)


def test_a_public_https_url_is_accepted() -> None:
    assert check_url(BASE) == "acme-uat.fa.oraclecloud.com"
    assert check_url("https://8.8.8.8/x") == "8.8.8.8"


class Connector:
    """Stands in for the socket backend, recording where it was asked to connect.
    `fail` gives an address the error connecting to it raises."""

    def __init__(self, fail: dict[str, Exception] | None = None) -> None:
        self.calls: list[str] = []
        self.fail = fail or {}

    def connect_tcp(self, host: str, port: int, *args: Any, **kwargs: Any) -> str:
        self.calls.append(host)
        problem = self.fail.get(host)
        if problem is not None:
            raise problem
        return f"stream:{host}"

    def sleep(self, seconds: float) -> None:
        pass


def resolver(*addresses: str) -> Any:
    def resolve(host: str, port: int, *args: Any, **kwargs: Any) -> list[Any]:
        family = lambda a: socket.AF_INET6 if ":" in a else socket.AF_INET  # noqa: E731
        return [(family(a), socket.SOCK_STREAM, 6, "", (a, port)) for a in addresses]

    return resolve


@pytest.mark.parametrize(
    "addresses",
    [
        ("10.0.0.5",),
        ("127.0.0.1",),
        ("::1",),
        ("169.254.169.254",),
        ("192.168.1.1",),
        ("::ffff:10.0.0.5",),  # IPv4-mapped
        ("64:ff9b::a00:5",),  # NAT64 around 10.0.0.5
        ("8.8.8.8", "10.0.0.5"),  # one private answer is enough to refuse
    ],
)
def test_non_public_resolutions_are_refused_before_connecting(addresses: tuple[str, ...]) -> None:
    connector = Connector()
    backend = PublicOnlyBackend(resolve=resolver(*addresses), inner=connector)  # type: ignore[arg-type]
    with pytest.raises(UnsafeTarget, match="non-public"):
        backend.connect_tcp("acme.example", 443)
    assert connector.calls == []


def test_nat64_around_a_public_address_is_allowed() -> None:
    connector = Connector()
    backend = PublicOnlyBackend(resolve=resolver("64:ff9b::808:808"), inner=connector)  # type: ignore[arg-type]
    backend.connect_tcp("acme.example", 443)
    assert connector.calls == ["64:ff9b::808:808"]


def test_a_public_host_is_reached_at_the_address_that_was_checked() -> None:
    connector = Connector()
    backend = PublicOnlyBackend(resolve=resolver("8.8.8.8"), inner=connector)  # type: ignore[arg-type]
    assert backend.connect_tcp("acme.example", 443) == "stream:8.8.8.8"  # type: ignore[comparison-overlap]
    assert connector.calls == ["8.8.8.8"]


@pytest.mark.parametrize(
    "problem",
    [
        httpcore.ConnectError("refused"),
        # A pod that accepts no connection on one of its addresses times out
        # rather than refusing. httpcore's ConnectTimeout is a TimeoutException,
        # not a ConnectError, so catching only ConnectError ended the attempt
        # there: the pod looked unreachable whenever DNS put that address first.
        httpcore.ConnectTimeout("no answer"),
    ],
)
def test_the_other_addresses_are_tried_when_one_does_not_answer(problem: Exception) -> None:
    connector = Connector(fail={"23.11.215.105": problem})
    backend = PublicOnlyBackend(
        resolve=resolver("23.11.215.105", "23.11.215.65"),  # type: ignore[arg-type]
        inner=connector,  # type: ignore[arg-type]
    )
    stream = backend.connect_tcp("ejir-test.example", 443)
    assert stream == "stream:23.11.215.65"  # type: ignore[comparison-overlap]
    assert connector.calls == ["23.11.215.105", "23.11.215.65"]


def test_when_no_address_answers_the_last_error_stands() -> None:
    connector = Connector(
        fail={
            "23.11.215.105": httpcore.ConnectTimeout("no answer"),
            "23.11.215.65": httpcore.ConnectError("refused"),
        }
    )
    backend = PublicOnlyBackend(
        resolve=resolver("23.11.215.105", "23.11.215.65"),  # type: ignore[arg-type]
        inner=connector,  # type: ignore[arg-type]
    )
    with pytest.raises(httpcore.ConnectError, match="refused"):
        backend.connect_tcp("ejir-test.example", 443)
    assert connector.calls == ["23.11.215.105", "23.11.215.65"]


def test_a_host_that_does_not_resolve_is_refused() -> None:
    backend = PublicOnlyBackend(resolve=resolver(), inner=Connector())  # type: ignore[arg-type]
    with pytest.raises(UnsafeTarget, match="does not resolve"):
        backend.connect_tcp("nowhere.example", 443)


def test_rebinding_is_caught_through_the_real_http_stack() -> None:
    """The name passes as a DNS name; at connect time it resolves privately."""
    oracle = OracleClient(
        BASE, "SVC_HDL", "s3cret", transport=pinned_transport(resolve=resolver("10.0.0.5"))
    )
    result = handshake(oracle)
    assert result.status is PodStatus.unreachable
    assert "non-public" in result.detail


def test_the_pinned_transport_verifies_certificates() -> None:
    transport = pinned_transport()
    pool = transport._pool
    assert isinstance(pool._network_backend, PublicOnlyBackend)
    assert pool._ssl_context.check_hostname is True


def test_a_refused_address_falls_through_to_the_next_checked_one() -> None:
    import httpcore2

    class Flaky(Connector):
        def connect_tcp(self, host: str, port: int, *args: Any, **kwargs: Any) -> str:
            self.calls.append(host)
            if host == "8.8.8.8":
                raise httpcore2.ConnectError("refused")
            return f"stream:{host}"

    connector = Flaky()
    backend = PublicOnlyBackend(resolve=resolver("8.8.8.8", "1.1.1.1"), inner=connector)  # type: ignore[arg-type]
    assert backend.connect_tcp("acme.example", 443) == "stream:1.1.1.1"  # type: ignore[comparison-overlap]
    assert connector.calls == ["8.8.8.8", "1.1.1.1"]
