"""The handshake against a real Oracle HCM pod. Opt-in, never in CI:

    ORACLE_TEST_POD_URL=https://<pod>.fa.<region>.oraclecloud.com \
    ORACLE_TEST_POD_USER=<service account> \
    ORACLE_TEST_POD_PASSWORD=<password> \
    uv run pytest -m live_pod --no-cov

The password is read from the environment only; nothing is recorded.
"""

import os

import pytest

from charlie.models import PodStatus
from charlie.oracle.client import OracleClient, handshake

pytestmark = pytest.mark.live_pod

NAMES = ("ORACLE_TEST_POD_URL", "ORACLE_TEST_POD_USER", "ORACLE_TEST_POD_PASSWORD")


@pytest.fixture
def pod() -> tuple[str, str, str]:
    values = tuple(os.environ.get(name, "") for name in NAMES)
    if not all(values):
        pytest.skip("set " + ", ".join(NAMES) + " to run against a live pod")
    return values  # type: ignore[return-value]


def test_the_live_pod_accepts_the_service_account(pod: tuple[str, str, str]) -> None:
    url, user, password = pod
    with OracleClient(url, user, password) as client:
        result = handshake(client)
    assert result.status is PodStatus.connected, result.detail


def test_the_live_pod_rejects_a_wrong_password(pod: tuple[str, str, str]) -> None:
    url, user, _ = pod
    with OracleClient(url, user, "certainly-not-the-password") as client:
        result = handshake(client)
    assert result.status is PodStatus.rejected, result.detail
