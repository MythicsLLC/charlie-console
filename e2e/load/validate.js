// k6 load test (plan §7): analysts validating at once, and the pages people
// keep open. Never pushes to a pod.
//
//   k6 run -e BASE=https://<host>/charlie -e USERNAME=user e2e/load/validate.js
//
// Needs dev sign-in (a local or staging stack with AUTH_MODE=dev) and
// LOGIN_ATTEMPTS_PER_WINDOW raised for the run. Thresholds are the pass mark.
import http from 'k6/http';
import { check, sleep } from 'k6';

const BASE = __ENV.BASE || 'http://localhost:5173';
const USERNAME = __ENV.USERNAME || 'user';

export const options = {
  scenarios: {
    browsing: { executor: 'constant-vus', vus: 20, duration: '2m', exec: 'browse' },
    validating: { executor: 'constant-vus', vus: 5, duration: '2m', exec: 'validate' },
  },
  thresholds: {
    'http_req_failed{scenario:browsing}': ['rate<0.01'],
    'http_req_duration{scenario:browsing}': ['p(95)<800'],
    'http_req_duration{scenario:validating}': ['p(95)<5000'],
  },
};

function signIn() {
  const res = http.post(`${BASE}/api/auth/dev-login`, JSON.stringify({ username: USERNAME }), {
    headers: { 'Content-Type': 'application/json' },
  });
  check(res, { 'signed in': (r) => r.status === 200 });
  return res.json('csrfToken');
}

export function browse() {
  signIn();
  for (const path of ['/api/me', '/api/workspaces', '/api/pods', '/api/runs', '/api/uploads']) {
    check(http.get(`${BASE}${path}`), { [`${path} 200`]: (r) => r.status === 200 });
  }
  sleep(1);
}

export function validate() {
  const csrf = signIn();
  const workspaces = http.get(`${BASE}/api/workspaces`).json();
  if (!workspaces.length) return;
  const journey = http.get(`${BASE}/api/workspaces/${workspaces[0].id}/journey`).json();
  const ready = (journey.components || []).find((c) => c.transformedAt);
  if (!ready) return;
  const res = http.post(`${BASE}/api/workspaces/${workspaces[0].id}/components/${ready.componentId}/validate`, null, {
    headers: { 'X-CSRF-Token': csrf },
  });
  check(res, { validated: (r) => r.status === 201 });
  sleep(2);
}
