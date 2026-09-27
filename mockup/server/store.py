"""Persistence for the console.

The whole console is one JSON document on disk. `seed.json` is the pristine
starting point and is never written to; `state.json` is the live copy and is
safe to delete at any time (it gets rebuilt from the seed on the next request).
"""
from __future__ import annotations

import json
import os
import threading
from datetime import datetime, timedelta, timezone

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
SEED_PATH = os.path.join(DATA_DIR, "seed.json")
STATE_PATH = os.path.join(DATA_DIR, "state.json")

# Every read-modify-write goes through this, so two browser tabs can't
# interleave and lose an edit.
_lock = threading.RLock()


def now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def _ago(minutes):
    stamp = datetime.now(timezone.utc) - timedelta(minutes=minutes)
    return stamp.replace(microsecond=0).isoformat()


def _materialize(state):
    """Seeded rows carry `*minutes_ago` offsets so demo data is never stale."""
    for run in state.get("runs", []):
        if "minutes_ago" in run:
            run["at"] = _ago(run.pop("minutes_ago"))
    for pod in state.get("pods", []):
        if "checked_minutes_ago" in pod:
            pod["checked_at"] = _ago(pod.pop("checked_minutes_ago"))
    return state


def _write(state):
    tmp = STATE_PATH + ".tmp"
    with open(tmp, "w") as handle:
        json.dump(state, handle, indent=2)
    os.replace(tmp, STATE_PATH)


def reset():
    """Throw away local edits and rebuild state.json from the seed."""
    with _lock:
        with open(SEED_PATH) as handle:
            state = _materialize(json.load(handle))
        _write(state)
        return state


def load():
    with _lock:
        if not os.path.exists(STATE_PATH):
            return reset()
        try:
            with open(STATE_PATH) as handle:
                return json.load(handle)
        except (ValueError, OSError):
            # A truncated or hand-edited state file shouldn't brick the app.
            return reset()


def mutate(fn):
    """Run fn(state) under the lock and persist whatever it leaves behind."""
    with _lock:
        state = load()
        result = fn(state)
        _write(state)
        return result


def next_id(rows):
    return max([row["id"] for row in rows], default=0) + 1
