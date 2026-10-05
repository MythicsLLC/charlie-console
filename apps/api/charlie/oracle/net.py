"""Where Charlie may connect when it carries a customer's password.

A pod URL comes from an administrator and its DNS from anyone, so checking
the name once and connecting later would let a host that resolves publicly
at check time point at the server's own network when the connection is made
(DNS rebinding). The backend here resolves at connect time, refuses the
connection if any address is not public, and connects to an address it
checked. TLS still verifies the certificate against the host name, which the
connection layer takes from the URL, not from the address.
"""

import ipaddress
import socket
from collections.abc import Callable, Iterable
from typing import Any
from urllib.parse import urlparse

import httpcore2
import httpx2 as httpx

Resolve = Callable[..., list[Any]]


class UnsafeTarget(Exception):
    """A URL or address Charlie must not send credentials to."""


NAT64 = ipaddress.ip_network("64:ff9b::/96")


def _is_public(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%", 1)[0])
    if isinstance(ip, ipaddress.IPv6Address) and ip in NAT64:
        # A NAT64 gateway would carry it to the IPv4 address inside.
        ip = ipaddress.IPv4Address(int(ip) & 0xFFFFFFFF)
    return ip.is_global


def check_url(url: str) -> str:
    """The host of an HTTPS URL that names a DNS name or a public address."""
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise UnsafeTarget("The pod URL must start with https://")
    try:
        ipaddress.ip_address(parsed.hostname)
    except ValueError:
        return parsed.hostname
    if not _is_public(parsed.hostname):
        raise UnsafeTarget(f"{parsed.hostname} is not a public address")
    return parsed.hostname


class PublicOnlyBackend(httpcore2.NetworkBackend):
    def __init__(
        self,
        resolve: Resolve = socket.getaddrinfo,
        inner: httpcore2.NetworkBackend | None = None,
    ) -> None:
        self._resolve = resolve
        self._inner = inner or httpcore2.SyncBackend()

    def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: Iterable[Any] | None = None,
    ) -> httpcore2.NetworkStream:
        try:
            infos = self._resolve(host, port, type=socket.SOCK_STREAM)
        except socket.gaierror as err:
            raise UnsafeTarget(f"{host} does not resolve") from err
        addresses = list(dict.fromkeys(str(info[4][0]) for info in infos))
        if not addresses:
            raise UnsafeTarget(f"{host} does not resolve")
        if not all(_is_public(a) for a in addresses):
            raise UnsafeTarget(f"{host} resolves to a non-public address")
        *others, last = addresses
        for address in others:  # try each checked address; the last one's error stands
            try:
                return self._inner.connect_tcp(
                    address, port, timeout, local_address, socket_options
                )
            # A pod address that accepts no connection times out rather than
            # refusing, and ConnectTimeout is a TimeoutException, not a
            # ConnectError: both have to end here, or the first silent address
            # ends the attempt and the pod looks unreachable at random.
            except (httpcore2.ConnectError, httpcore2.ConnectTimeout):
                continue
        return self._inner.connect_tcp(last, port, timeout, local_address, socket_options)

    def connect_unix_socket(self, *args: Any, **kwargs: Any) -> httpcore2.NetworkStream:
        raise UnsafeTarget("Unix sockets are not a pod")

    def sleep(self, seconds: float) -> None:
        self._inner.sleep(seconds)


def pinned_transport(resolve: Resolve = socket.getaddrinfo) -> httpx.HTTPTransport:
    """An httpx transport whose every connection goes through PublicOnlyBackend."""
    transport = httpx.HTTPTransport(trust_env=False, retries=0)
    # httpx builds its pool without a way to pass a network backend; swap in
    # an equivalent pool that has one. test_the_pinned_transport_verifies_
    # certificates fails if a library upgrade changes these internals.
    transport._pool = httpcore2.ConnectionPool(
        ssl_context=transport._pool._ssl_context,
        max_connections=4,
        network_backend=PublicOnlyBackend(resolve),
    )
    return transport
