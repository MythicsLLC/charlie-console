"""The HTTP client for a pod's Oracle HCM REST API, and the handshake.

Basic authentication with the pod's service account, over connections
pinned to public addresses (charlie.oracle.net). Redirects are never
followed, so the Authorization header cannot be carried to another host;
proxies from the environment are ignored; answers are capped in size.
The password lives only inside the httpx auth object and is never logged.
"""

import json
import time
from dataclasses import dataclass
from types import TracebackType
from typing import Any
from urllib.parse import urlparse

import httpx2 as httpx

from charlie.models import PodStatus
from charlie.oracle.net import UnsafeTarget, check_url, pinned_transport

HDL_DATASETS = "/hcmRestApi/resources/11.13.18.05/dataLoadDataSets"
CONNECT_SECONDS = 5
# What an interactive call waits: testing a pod, browsing the catalog, the
# steps of a push. A mistyped endpoint fails while the person is still
# looking at it. Running a BI Publisher report takes far longer and passes
# its own `read_seconds` (Settings.report_timeout_seconds); nothing else does.
READ_SECONDS = 30
MAX_BYTES = 5 * 1024 * 1024
USER_AGENT = "Mythics-HDL-Console"


class OracleError(Exception):
    """An answer Charlie will not accept (too large)."""


@dataclass(frozen=True)
class Reply:
    status: int
    headers: httpx.Headers
    body: bytes
    elapsed_ms: int

    def json(self) -> Any:
        """The body as JSON, or None when it is not JSON."""
        try:
            return json.loads(self.body)
        except ValueError:
            return None


class OracleClient:
    def __init__(
        self,
        base_url: str,
        username: str,
        password: str,
        *,
        transport: httpx.BaseTransport | None = None,
        read_seconds: float = READ_SECONDS,
    ) -> None:
        self.host = check_url(base_url)
        self.username = username
        self.read_seconds = read_seconds
        self._http = httpx.Client(
            base_url=base_url.rstrip("/"),
            auth=httpx.BasicAuth(username, password),
            transport=transport or pinned_transport(),
            follow_redirects=False,
            trust_env=False,
            timeout=httpx.Timeout(read_seconds, connect=CONNECT_SECONDS),
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        )

    def __repr__(self) -> str:
        return f"OracleClient({self.host!r}, {self.username!r})"

    def get(self, path: str, params: dict[str, str] | None = None) -> Reply:
        return self._send("GET", path, params=params)

    def post_action(self, path: str, body: dict[str, Any], content_type: str) -> Reply:
        """An Oracle REST custom action: a JSON body with its own media type."""
        return self.post(path, json.dumps(body).encode(), content_type)

    def post(
        self,
        path: str,
        content: bytes,
        content_type: str,
        *,
        headers: dict[str, str] | None = None,
    ) -> Reply:
        request_headers = {"Content-Type": content_type, **(headers or {})}
        return self._send("POST", path, content=content, headers=request_headers)

    def _send(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, str] | None = None,
        content: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> Reply:
        started = time.monotonic()
        with self._http.stream(
            method, path, params=params, content=content, headers=headers
        ) as response:
            body = bytearray()
            for chunk in response.iter_bytes():
                body += chunk
                if len(body) > MAX_BYTES:
                    raise OracleError(f"The pod's answer was larger than {MAX_BYTES // 2**20} MB")
            elapsed = int((time.monotonic() - started) * 1000)
            return Reply(response.status_code, response.headers, bytes(body), elapsed)

    def close(self) -> None:
        self._http.close()

    def __enter__(self) -> "OracleClient":
        return self

    def __exit__(
        self,
        kind: type[BaseException] | None,
        error: BaseException | None,
        trace: TracebackType | None,
    ) -> None:
        self.close()

    def __getstate__(self) -> dict[str, Any]:
        raise TypeError("OracleClient carries a password and is not serialisable")


@dataclass(frozen=True)
class Handshake:
    status: PodStatus
    detail: str


def handshake(client: OracleClient) -> Handshake:
    """One authenticated call that needs the HCM Data Loader role: it proves the
    host answers, the password is accepted and the account may load data."""
    unreachable = PodStatus.unreachable
    try:
        reply = client.get(HDL_DATASETS, {"limit": "1", "onlyData": "true"})
    except UnsafeTarget as err:
        return Handshake(unreachable, str(err))
    except OracleError as err:
        return Handshake(unreachable, str(err))
    except httpx.ConnectTimeout:
        return Handshake(unreachable, f"Timed out connecting after {CONNECT_SECONDS} s")
    except httpx.TimeoutException:
        return Handshake(unreachable, f"The pod did not answer within {client.read_seconds:g} s")
    except httpx.TransportError:
        return Handshake(unreachable, f"Could not connect to {client.host}")
    if reply.status == 200:
        return Handshake(PodStatus.connected, f"HDL REST answered in {reply.elapsed_ms} ms")
    if reply.status == 401:
        return Handshake(PodStatus.rejected, "The pod rejected the service account's password")
    if reply.status == 403:
        return Handshake(
            PodStatus.rejected,
            f"Signed in, but {client.username} lacks the HCM Data Loader role",
        )
    if 300 <= reply.status < 400:
        target = urlparse(reply.headers.get("location", "")).hostname or "another address"
        return Handshake(unreachable, f"The pod redirected to {target}; check the URL")
    return Handshake(unreachable, f"The pod answered {reply.status}")
