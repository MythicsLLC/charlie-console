"""The simulated HDL push: each outcome follows the real call sequence.

Run with:  python -m unittest tests/test_uploads.py
"""
import unittest

from server import uploads

T0 = 1_000_000.0
WS = {"id": 1, "name": "ACME UAT Migration"}
USER = {"username": "admin"}
BODY = {"name": "Worker", "fileName": "Worker.dat", "module": "Core HR", "bo": "Worker",
        "components": ["PersonName", "Work Relationship"]}
POD_OK = {"id": 1, "name": "ACME-UAT", "oracleUser": "SVC", "reachable": True}
POD_DOWN = {"id": 3, "name": "ACME-DEV1", "oracleUser": "SVC", "reachable": False}


def push(pod, validated):
    state = {"uploads": []}
    return uploads.start(state, USER, WS, pod, BODY, set(validated), now=T0)


class UploadTimeline(unittest.TestCase):
    def test_success_runs_every_step_then_polls_to_ora_success(self):
        u = push(POD_OK, BODY["components"])
        running = uploads.snapshot(u, now=T0 + 9)
        self.assertEqual(running["status"], "In progress")
        self.assertEqual(running["phase"], "Import")
        self.assertIsNotNone(running["requestId"])
        done = uploads.snapshot(u, now=T0 + 60)
        self.assertEqual(done["status"], "Succeeded")
        self.assertEqual([s["state"] for s in done["steps"]], ["done"] * 5)
        self.assertEqual(done["counts"]["loaded"], done["counts"]["records"])
        self.assertIn("ORA_SUCCESS", done["calls"][-1]["summary"])
        self.assertEqual(done["calls"][0]["path"].rsplit("/", 1)[-1], "uploadFile")
        self.assertEqual(done["calls"][1]["path"].rsplit("/", 1)[-1], "createFileDataSet")

    def test_unvalidated_components_load_with_errors_within_their_lines(self):
        done = uploads.snapshot(push(POD_OK, ["PersonName"]), now=T0 + 60)
        self.assertEqual(done["status"], "Completed with errors")
        self.assertTrue(0 < done["counts"]["errors"] <= uploads.LINES_PER_COMPONENT)
        self.assertEqual(done["counts"]["loaded"] + done["counts"]["errors"], done["counts"]["records"])
        self.assertIn("ORA_ERROR", done["calls"][-1]["summary"])

    def test_unreachable_pod_fails_at_ucm_and_skips_the_rest(self):
        done = uploads.snapshot(push(POD_DOWN, BODY["components"]), now=T0 + 60)
        self.assertEqual(done["status"], "Failed")
        self.assertEqual([s["state"] for s in done["steps"]], ["done", "failed", "skipped", "skipped", "skipped"])
        self.assertEqual(done["calls"][-1]["status"], 401)
        self.assertIsNone(done["requestId"])

    def test_polls_are_every_two_seconds_and_stop_when_done(self):
        done = uploads.snapshot(push(POD_OK, BODY["components"]), now=T0 + 600)
        polls = [c for c in done["calls"] if c["method"] == "GET"]
        self.assertEqual(len(polls), 8)
        self.assertEqual(uploads.snapshot(push(POD_OK, []), now=T0 + 1)["calls"], [])

    def test_ensure_seeds_history_once(self):
        state = {"workspaces": [{"id": 2, "name": "W", "podId": 1, "structure": {}}], "pods": [POD_OK]}
        self.assertTrue(uploads.ensure(state))
        self.assertTrue(state["uploads"])
        self.assertFalse(uploads.ensure(state))


if __name__ == "__main__":
    unittest.main()
