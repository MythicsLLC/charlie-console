"""Clerk sign-in.

The browser signs in with Clerk and sends its short-lived Clerk session token
to /api/auth/clerk once. Here we verify that token against the Clerk
instance's published keys, then read the person's verified email and name from
Clerk's Backend API (the session token itself carries neither). The caller
turns that into a Charlie session; Clerk is not consulted again until the next
sign-in.
"""

import base64
import json
import logging
import time
from dataclasses import dataclass
from threading import Lock
from typing import Any
from urllib.parse import urlsplit

import httpx2 as httpx
from joserfc import jwt
from joserfc.errors import JoseError
from joserfc.jwk import KeySet
from joserfc.jws import JWSRegistry

from charlie.config import Settings

log = logging.getLogger(__name__)

BACKEND_API = "https://api.clerk.com/v1"
KEYS_TTL_SECONDS = 3600
LEEWAY_SECONDS = 10
# How soon a refused token may send us back to Clerk for its keys.
#
# A token that will not verify might mean Clerk rotated its keys, so `verify`
# refetches and tries once more. Without a floor that is one outbound request
# per refused token: a caller sending junk to /api/auth/clerk makes this
# server call api.clerk.com with its secret key, once per attempt, holding a
# worker thread for up to the ten-second timeout and the key lock with it -
# and Clerk's own rate limit then falls on the real sign-ins. The sign-in
# throttle caps attempts per address, which is not a cap at all across many
# addresses.
#
# A rotation is still noticed within a minute, because a rotation makes every
# token fail and the first one after the minute refetches.
REFRESH_EVERY_SECONDS = 60
# Clerk adds its own header fields (e.g. "cat", "oiat"); joserfc refuses unknown
# ones by default. They are covered by the signature, and the algorithm stays pinned.
JWS = JWSRegistry(algorithms=["RS256"], strict_check_header=False)


class ClerkError(Exception):
    """The token is missing, forged, expired or for another site."""


@dataclass(frozen=True)
class ClerkProfile:
    subject: str  # Clerk's user id (user_...), stable for the person's lifetime
    email: str | None  # the primary address, lower-cased
    email_verified: bool
    display_name: str


def frontend_api_host(publishable_key: str) -> str:
    """pk_test_<base64 of "alive-deer-5552.clerk.accounts.dev$"> -> that host."""
    parts = publishable_key.split("_", 2)
    if len(parts) != 3 or parts[0] != "pk" or parts[1] not in ("test", "live"):
        raise ValueError("CLERK_PUBLISHABLE_KEY is not a Clerk publishable key")
    encoded = parts[2] + "=" * (-len(parts[2]) % 4)
    host = base64.b64decode(encoded).decode().rstrip("$")
    if not host or "/" in host:
        raise ValueError("CLERK_PUBLISHABLE_KEY is not a Clerk publishable key")
    return host


def origin_of(url: str) -> str:
    parts = urlsplit(url)
    return f"{parts.scheme}://{parts.netloc}"


class Clerk:
    def __init__(self, settings: Settings) -> None:
        if not (settings.clerk_publishable_key and settings.clerk_secret_key):
            raise ValueError("AUTH_MODE=clerk needs CLERK_PUBLISHABLE_KEY and CLERK_SECRET_KEY")
        self.issuer = f"https://{frontend_api_host(settings.clerk_publishable_key)}"
        # Behind a Frontend API proxy (CLERK_PROXY_URL) Clerk names the proxy as
        # the token's issuer instead.
        self.issuers = [self.issuer]
        if settings.clerk_proxy_url:
            self.issuers.append(settings.clerk_proxy_url.rstrip("/"))
        self.secret_key = settings.clerk_secret_key
        # Clerk stamps the page's origin into `azp`: only our own site's tokens.
        self.authorized_party = origin_of(settings.web_origin)
        self._keys: KeySet | None = None
        self._keys_at = 0.0
        self._lock = Lock()

    def _key_set(self, refresh: bool = False) -> KeySet:
        """Clerk's signing keys, cached.

        `refresh` asks for them again because a token would not verify. It is
        honoured only if the last fetch was more than REFRESH_EVERY_SECONDS
        ago; otherwise the keys we already hold come back unchanged, and the
        caller can tell by identity that nothing was refetched.
        """
        with self._lock:
            age = time.monotonic() - self._keys_at
            stale = age > KEYS_TTL_SECONDS
            if self._keys is None or stale or (refresh and age > REFRESH_EVERY_SECONDS):
                # From the Backend API, not the Frontend API host: that host may
                # not resolve at all when Clerk is reached through a proxy.
                response = httpx.get(
                    f"{BACKEND_API}/jwks",
                    headers={"Authorization": f"Bearer {self.secret_key}"},
                    timeout=10,
                )
                response.raise_for_status()
                self._keys = KeySet.import_key_set(response.json())
                self._keys_at = time.monotonic()
            return self._keys

    def verify(self, token: str) -> str:
        """The Clerk user id behind a valid session token."""
        try:
            keys = self._key_set()
            try:
                decoded = jwt.decode(token, keys, registry=JWS)
            except JoseError:
                # Clerk may have rotated its keys since we last fetched them.
                # Only worth a second attempt if the refetch actually
                # happened: the same key set cannot give a different answer,
                # and most refused tokens are refused on their own merits.
                fresher = self._key_set(refresh=True)
                if fresher is keys:
                    raise
                decoded = jwt.decode(token, fresher, registry=JWS)
            jwt.JWTClaimsRegistry(
                leeway=LEEWAY_SECONDS,
                iss={"essential": True, "values": self.issuers},
                sub={"essential": True},
                exp={"essential": True},
            ).validate(decoded.claims)
        except (JoseError, ValueError) as err:
            log.warning("Clerk token refused (%r); claims: %s", err, _claims_for_log(token))
            raise ClerkError("Invalid Clerk session token") from err
        azp = decoded.claims.get("azp")
        if azp is not None and azp != self.authorized_party:
            raise ClerkError("Clerk session token was issued to another site")
        subject: str = decoded.claims["sub"]
        return subject

    def profile(self, subject: str) -> ClerkProfile:
        response = httpx.get(
            f"{BACKEND_API}/users/{subject}",
            headers={"Authorization": f"Bearer {self.secret_key}"},
            timeout=10,
        )
        response.raise_for_status()
        return profile_from(response.json())


def _claims_for_log(token: str) -> dict[str, Any]:
    """The unverified claims worth seeing when a token is refused; never the token."""
    try:
        payload = token.split(".")[1]
        claims = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
    except (IndexError, ValueError):
        return {"shape": "not a JWT"}
    keep = ("iss", "azp", "iat", "nbf", "exp", "v")
    return {k: claims[k] for k in keep if k in claims} | {"now": int(time.time())}


def profile_from(user: dict[str, Any]) -> ClerkProfile:
    primary_id = user.get("primary_email_address_id")
    primary = next(
        (e for e in user.get("email_addresses") or [] if e.get("id") == primary_id), None
    )
    email = primary["email_address"].strip().lower() if primary else None
    verified = bool(primary and (primary.get("verification") or {}).get("status") == "verified")
    name = " ".join(p for p in (user.get("first_name"), user.get("last_name")) if p).strip()
    return ClerkProfile(
        subject=user["id"],
        email=email,
        email_verified=verified,
        display_name=name or user.get("username") or (email or "").split("@")[0] or user["id"],
    )


_clerk: Clerk | None = None


def get_clerk(settings: Settings) -> Clerk:
    global _clerk
    if _clerk is None:
        _clerk = Clerk(settings)
    return _clerk
