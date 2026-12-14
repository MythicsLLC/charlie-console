/* Accepting an invitation.
 *
 * An administrator added this person in charlie, and that same act invited
 * their address at Clerk. They arrive here from the mail with a ticket in the
 * URL, and the only thing left for them to decide is a password.
 *
 * This is charlie's own form rather than Clerk's `<SignUp />` on purpose. The
 * prebuilt form asks for whatever the Clerk instance asks of anybody signing
 * up - with organizations turned on, that includes an organization, which
 * charlie has no notion of and cannot fill in. Everything Clerk needs here is
 * already known: the ticket carries the address and vouches for it.
 */

import { Button, Loading, Panel } from '@charlie/ui';
import { useAuth, useSignUp } from '@clerk/react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';

import { useClerkLogin, useMe } from '../api/auth';
import { ApiError } from '../api/client';
import { BrandLogo } from '../app/BrandLogo';
import { CLERK_KEY } from '../app/clerkSession';
import { homeFor } from '../app/pages';

/** Clerk appends this to the invitation's redirect URL. */
const TICKET = '__clerk_ticket';

/* What Clerk may still want, in words that say who can do something about it.
   `password` is the person's to supply; the rest are the instance's own
   sign-up requirements, which no form here can satisfy on their behalf. */
const FIELD_NAMES: Record<string, string> = {
  organization: 'an organization',
  first_name: 'a first name',
  last_name: 'a last name',
  username: 'a username',
  phone_number: 'a phone number',
};

function Brand() {
  return (
    <h1 className="brand">
      <Link className="brand-home" to="/" aria-label="charlie, by Mythics">
        <BrandLogo />
      </Link>
    </h1>
  );
}

function Accept({ ticket }: { ticket: string }) {
  const { signUp } = useSignUp();
  const { getToken } = useAuth();
  const login = useClerkLogin();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(false);
  const opening = useRef(false);

  /* Open the sign-up with the ticket alone. Clerk reads the address out of it
     and counts it verified, so nobody is asked for an address or for a code:
     the invitation has already proved both. What comes back says what else
     this Clerk instance wants, which is what the form below is sized to. */
  useEffect(() => {
    if (!signUp || opening.current) return;
    opening.current = true;
    void signUp.ticket({ ticket }).then(({ error: err }) => {
      if (err) setError(messageOf(err, 'This invitation is no longer valid.'));
      setOpened(true);
    });
  }, [signUp, ticket]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!signUp || busy) return;
    if (password !== again) {
      setError('The two passwords are not the same.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      // The ticket again, with the password this time: it is the ticket that
      // says who this is, so it belongs in the call that finishes the account.
      const { error: refused } = await signUp.create({ strategy: 'ticket', ticket, password });
      if (refused) {
        setError(messageOf(refused, 'That password was refused.'));
        return;
      }
      if (signUp.status !== 'complete') {
        setError(stillWanted(signUp.missingFields));
        return;
      }
      const { error: unfinished } = await signUp.finalize();
      if (unfinished) {
        setError(messageOf(unfinished, 'The account was made but could not be signed in to.'));
        return;
      }
      // Straight into charlie, rather than back to a sign-in form they have
      // just proved they do not need.
      const token = await getToken();
      if (!token) {
        navigate('/login', { replace: true });
        return;
      }
      login.mutate(token, { onSuccess: (me) => navigate(homeFor(me.role), { replace: true }) });
    } catch (err) {
      setError(messageOf(err, 'That password was refused.'));
    } finally {
      setBusy(false);
    }
  }

  if (!signUp || !opened) return <Loading />;

  const email = signUp.emailAddress ?? '';
  const wanted = signUp.missingFields.filter((f) => f !== 'password');
  if (wanted.length > 0)
    return (
      <>
        <p className="signin-error" role="alert">
          {stillWanted(wanted)}
        </p>
        <p className="field-hint">
          An administrator can change that in the Clerk dashboard, under sign-up. Until then this invitation cannot be
          finished here.
        </p>
      </>
    );

  return (
    <form onSubmit={submit}>
      {error && (
        <p className="signin-error" role="alert">
          {error}
        </p>
      )}
      {login.error && (
        <p className="signin-error" role="alert">
          {login.error instanceof ApiError && login.error.status === 403
            ? 'Your account is not active yet. Ask an administrator.'
            : login.error.message}
        </p>
      )}
      <div className="form-field">
        <label htmlFor="ac_email">Email</label>
        {/* Shown, never typed: the invitation is for this address and no
            other, and Clerk will not take a different one. */}
        <output id="ac_email" className="accept-email">
          {email || '\u2014'}
        </output>
      </div>
      <div className="form-field">
        <label htmlFor="ac_pw">Create a password</label>
        <input
          id="ac_pw"
          type="password"
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          required
          autoFocus
        />
      </div>
      <div className="form-field">
        <label htmlFor="ac_pw2">Type it again</label>
        <input
          id="ac_pw2"
          type="password"
          autoComplete="new-password"
          value={again}
          onChange={(e) => setAgain(e.target.value)}
          required
        />
      </div>
      <Button type="submit" variant="primary" block disabled={busy || !password}>
        {busy ? 'Setting it\u2026' : 'Set password and sign in'}
      </Button>
    </form>
  );
}

/* Clerk wants something this page cannot ask for. Name it, and name who can
   do something about it: with organizations turned on, a Clerk instance asks
   everybody signing up for one, and charlie has no notion of a Clerk
   organization to fill in on the person's behalf. */
function stillWanted(fields: readonly string[]): string {
  const named = fields.filter((f) => f !== 'password').map((f) => FIELD_NAMES[f] ?? f);
  if (named.length === 0) return 'Clerk needs more than a password for this account.';
  return `Clerk also wants ${named.join(' and ')} for this account, which charlie cannot supply.`;
}

function messageOf(err: unknown, fallback: string): string {
  const one = err as { longMessage?: string; message?: string; errors?: unknown } | null;
  const many = (one?.errors as Array<{ longMessage?: string; message?: string }> | undefined)?.[0];
  return many?.longMessage || many?.message || one?.longMessage || one?.message || fallback;
}

export default function AcceptPage() {
  const me = useMe();
  const [params] = useSearchParams();
  const ticket = params.get(TICKET);

  if (me.data) return <Navigate to={homeFor(me.data.role)} replace />;

  return (
    <div className="signin">
      <div className="signin-card">
        <Panel pad>
          <Brand />
          <h2 className="accept-title">Set a password</h2>
          <p className="accept-lead">An administrator has added you. This is the last step.</p>
          {!CLERK_KEY || !ticket ? (
            <>
              <p className="signin-error" role="alert">
                {ticket
                  ? 'This console does not sign in through Clerk.'
                  : 'This link is missing its invitation. Open the one in your email.'}
              </p>
              <p className="field-hint">
                <Link to="/login">Go to sign in</Link>
              </p>
            </>
          ) : (
            <Accept ticket={ticket} />
          )}
        </Panel>
      </div>
    </div>
  );
}
