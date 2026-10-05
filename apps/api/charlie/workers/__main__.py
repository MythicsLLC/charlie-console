"""`python -m charlie.workers`: the worker loop. Stops cleanly on SIGTERM
(docker compose stop) after the step in hand."""

import logging
import signal
import time
from types import FrameType

from charlie.config import get_settings
from charlie.db import get_sessionmaker
from charlie.workers import run_once

IDLE_SECONDS = 2.0

stopping = False


def _stop(signum: int, frame: FrameType | None) -> None:
    global stopping
    stopping = True


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    settings, maker = get_settings(), get_sessionmaker()
    logging.getLogger("charlie.workers").info(
        "worker started; pushing to pods is %s", "on" if settings.hdl_push_enabled else "off"
    )
    while not stopping:
        if not run_once(maker, settings):
            time.sleep(IDLE_SECONDS)


if __name__ == "__main__":
    main()
