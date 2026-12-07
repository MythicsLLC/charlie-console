/* Sign-in. With SSO configured it is a single button that goes to the IdP;
 * with Clerk it is Clerk's sign-in form; in local development it offers the
 * seeded demo accounts instead. */

import { Button, Loading, Panel } from '@charlie/ui';
import { ClerkFailed, ClerkLoading, SignIn, useAuth } from '@clerk/react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';

import { useAuthConfig, useClerkLogin, useDevLogin, useMe } from '../api/auth';
import { ApiError, withBase } from '../api/client';
import { BrandLogo } from '../app/BrandLogo';
import { CLERK_KEY, useClerkSignOut } from '../app/clerkSession';
import { homeFor, ROLE_NAMES } from '../app/pages';

const ERRORS: Record<string, string> = {
  not_provisioned: 'Your account has not been given access to Mythics. Ask an administrator.',
};

function Brand() {
  return (
    <h1 className="brand">
      {/* Nobody here has a session yet, so home is the front page at `/`;
          signed in, that address means the role's home page anyway. */}
      <Link className="brand-home" to="/" aria-label="charlie, by Mythics">
        <BrandLogo />
      </Link>
    </h1>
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

/* Clerk's form sits inside our panel: take its width, drop its own card chrome.
 * Accounts are provisioned by an administrator, not self-served, so the whole
 * footer action is hidden: the sign-in card's only one is "Don't have an
 * account? Sign up", and Clerk names its element id differently between
 * versions, so hiding the descriptor itself is what actually lands. The
 * stylesheet repeats this for the rendered class names. */
const FIT_PANEL = {
  elements: {
    rootBox: { width: '100%' },
    cardBox: { width: '100%', maxWidth: '100%', boxShadow: 'none', border: 'none' },
    footerAction: { display: 'none' },
    footerActionText: { display: 'none' },
    footerActionLink: { display: 'none' },
  },
};

/* Clerk's own sign-in form; once Clerk says who this is, trade its token for a
 * Charlie session. The API records the person in Neon either way; a new person
 * waits there until an administrator activates them. */
function ClerkSignIn() {
  const { isLoaded, isSignedIn, getToken } = useAuth();
  const login = useClerkLogin();
  const signOut = useClerkSignOut();
  const navigate = useNavigate();
  const tried = useRef(false);

  useEffect(() => {
    if (!isLoaded || !isSignedIn || tried.current) return;
    tried.current = true;
    void getToken().then((token) => {
      if (!token) return;
      login.mutate(token, { onSuccess: (me) => navigate(homeFor(me.role), { replace: true }) });
    });
  }, [isLoaded, isSignedIn, getToken, login, navigate]);

  if (!isLoaded)
    return (
      <ClerkLoading>
        <Loading />
      </ClerkLoading>
    );
  if (!isSignedIn) return <SignIn routing="hash" appearance={FIT_PANEL} />;
  if (login.error) {
    const pending = login.error instanceof ApiError && login.error.status === 403;
    return (
      <>
        <p className="signin-error" role="alert">
          {login.error.message}
        </p>
        {pending && <p className="field-hint">You can close this page; an administrator has your request.</p>}
        <Button block onClick={() => void signOut()}>
          Use a different account
        </Button>
      </>
    );
  }
  return <Loading>Signing in…</Loading>;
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
          {config.isPending && <Loading />}
          {config.error && (
            <p className="signin-error" role="alert">
              Could not reach the API. {config.error.message}
            </p>
          )}
          {config.data?.mode === 'oidc' && (
            <a className="btn btn-primary btn-block" href={withBase('/api/auth/login')}>
              Sign in with SSO
            </a>
          )}
          {config.data?.mode === 'dev' && <DevSignIn users={config.data.devUsers} />}
          {config.data?.mode === 'clerk' &&
            (CLERK_KEY && CLERK_KEY === config.data.clerkPublishableKey ? (
              <>
                <ClerkSignIn />
                <ClerkFailed>
                  <p className="signin-error" role="alert">
                    The sign-in service could not be reached. Try again in a few minutes; if it keeps happening, tell an
                    administrator.
                  </p>
                </ClerkFailed>
              </>
            ) : (
              <p className="signin-error" role="alert">
                This web app and the API are set up for different Clerk instances. Rebuild the web app with the
                API&apos;s CLERK_PUBLISHABLE_KEY.
              </p>
            ))}
        </Panel>
      </div>
    </div>
  );
}
