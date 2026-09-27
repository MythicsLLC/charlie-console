"""Customer accounts see their own pods' upload audit and nothing else.

Run with:  python -m unittest tests/test_customer.py
"""
import unittest

from server import api

CUSTOMER = {"username": "acme.customer", "role": "Customer", "allWorkspaces": False,
            "workspaces": [], "loadPods": [], "customerPods": [1, 2]}
ANALYST = {"username": "user", "role": "Analyst", "allWorkspaces": False, "workspaces": [1], "loadPods": []}

STATE = {
    "workspaces": [{"id": 1, "name": "ACME UAT", "podId": 2}, {"id": 2, "name": "Global", "podId": 4}],
    "uploads": [
        {"id": 1, "podId": 1, "workspaceId": 3, "startedAt": 10},
        {"id": 2, "podId": 2, "workspaceId": 1, "startedAt": 30},
        {"id": 3, "podId": 4, "workspaceId": 2, "startedAt": 20},
    ],
}


class CustomerScope(unittest.TestCase):
    def test_sees_only_uploads_for_their_pods_newest_first(self):
        self.assertEqual([u["id"] for u in api._visible_uploads(STATE, CUSTOMER)], [2, 1])

    def test_opens_no_workspaces(self):
        self.assertEqual(api.visible_workspaces(STATE, CUSTOMER), [])

    def test_may_only_read_the_audit(self):
        for fn in (api.get_state, api.list_uploads, api.get_upload):
            api.authorize(CUSTOMER, fn)  # allowed
        for fn in (api.create_upload, api.create_run, api.create_rule, api.load_reference, api.update_user, api.list_logs):
            with self.assertRaises(api.ApiError) as err:
                api.authorize(CUSTOMER, fn)
            self.assertEqual(err.exception.status, 403)

    def test_other_roles_are_not_restricted_by_it(self):
        api.authorize(ANALYST, api.create_upload)
        self.assertEqual([u["id"] for u in api._visible_uploads(STATE, ANALYST)], [2])


if __name__ == "__main__":
    unittest.main()
