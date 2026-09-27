/* Sign-in. With SSO configured it is a single button that goes to the IdP;
 * in local development it offers the seeded demo accounts instead. */

import { Button, Panel } from '@charlie/ui';
import { useState, type FormEvent } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';

import { useAuthConfig, useDevLogin, useMe } from '../api/auth';
import { homeFor, ROLE_NAMES } from '../app/pages';

const ERRORS: Record<string, string> = {
  not_provisioned: 'Your account has not been given access to Charlie. Ask an administrator.',
};

function Brand() {
  return (
    <div className="brand">
      <div className="brandmark" aria-hidden="true">
        C
      </div>
      <div>
        <h1 className="brand-word">Charlie</h1>
        <small className="brand-sub">HDL Validation Console</small>
      </div>
    </div>
  );
}

function DevSignIn({
  users,
}: {
  users: Array<{ username: string; displayName: string; role: keyof typeof ROLE_NAMES }>;
}) {
  const [username, setUsername] = useState(users[0]?.username ?? '');
  const login = useDevLogin();
  const navigate = useNavigate();

  function submit(event: FormEvent) {
    event.preventDefault();
    login.mutate(username, { onSuccess: (me) => navigate(homeFor(me.role), { replace: true }) });
  }

  return (
    <form onSubmit={submit}>
      {login.error && (
        <p className="signin-error" role="alert">
          {login.error.message}
        </p>
      )}
      <div className="form-field">
        <label htmlFor="account">Account</label>
        <select id="account" value={username} onChange={(e) => setUsername(e.target.value)}>
          {users.map((user) => (
            <option key={user.username} value={user.username}>
              {user.username} — {ROLE_NAMES[user.role]}
            </option>
          ))}
        </select>
        <span className="field-hint">Local development only. Production signs in with SSO.</span>
      </div>
      <Button type="submit" variant="primary" block disabled={!username || login.isPending}>
        {login.isPending ? 'Signing in…' : 'Sign in'}
      </Button>
    </form>
  );
}

export function LoginPage() {
  const me = useMe();
  const config = useAuthConfig();
  const [params] = useSearchParams();
  const error = ERRORS[params.get('error') ?? ''];

  if (me.data) return <Navigate to={homeFor(me.data.role)} replace />;

  return (
    <div className="signin">
      <div className="signin-card">
        <Panel pad>
          <Brand />
          {error && (
            <p className="signin-error" role="alert">
              {error}
            </p>
          )}
          {config.isPending && <div className="loading">Loading…</div>}
          {config.error && (
            <p className="signin-error" role="alert">
              Could not reach the API. {config.error.message}
            </p>
          )}
          {config.data?.mode === 'oidc' && (
            <a className="btn btn-primary btn-block" href="/api/auth/login">
              Sign in with SSO
            </a>
          )}
          {config.data?.mode === 'dev' && <DevSignIn users={config.data.devUsers} />}
        </Panel>
      </div>
    </div>
  );
}
