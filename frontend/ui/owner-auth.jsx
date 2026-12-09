import { useEffect, useState } from 'react';
import { ThemeToggle } from './theme.jsx';
import { api } from './client.js';
import { Brand, Button, ConsoleIcon, Feedback, TextField } from './host-shared.jsx';

export const ownerStorageKey = 'pulse.reader.auth';
const users = '/api/collections/users';

export function ownerSession(raw) {
  try {
    const session = JSON.parse(raw);
    return session?.record?.collectionName === 'users' && typeof session.token === 'string' ? session : null;
  } catch {
    return null;
  }
}

export function readOwnerSession() {
  try {
    return ownerSession(localStorage.getItem(ownerStorageKey));
  } catch {
    return null;
  }
}

export function saveOwnerSession(session) {
  try {
    if (session) localStorage.setItem(ownerStorageKey, JSON.stringify(session));
    else localStorage.removeItem(ownerStorageKey);
  } catch {
    // The current tab can still use the session when browser storage is blocked.
  }
}

export function refreshOwner(token, signal) {
  return api(`${users}/auth-refresh`, { method: 'POST', role: 'host', token, signal });
}

function readReturn() {
  const url = new URL(location.href);
  const fragment = new URLSearchParams(url.hash.slice(1));
  const code = fragment.get('code');
  const state = fragment.get('state');
  const otpId = url.searchParams.get('otpId');
  const otp = url.searchParams.get('otp');
  if (code && state) url.hash = '';
  if (otpId && otp) {
    url.searchParams.delete('otpId');
    url.searchParams.delete('otp');
  }
  if (url.href !== location.href) history.replaceState(null, '', url);
  return { code, state, otpId, otp };
}

export function OwnerSignIn({ loading, onSignedIn }) {
  const [mode, setMode] = useState(null);
  const [callback] = useState(readReturn);
  const [otpId, setOtpId] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api('/api/bundle/auth-mode', { signal: controller.signal }).then(setMode).catch(problem => {
      if (!controller.signal.aborted) setError(problem.message);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!mode?.identitySignIn || !callback.code || !callback.state) return;
    const controller = new AbortController();
    setBusy(true);
    api('/api/drop/sign-in', {
      method: 'POST', body: { code: callback.code, state: callback.state }, signal: controller.signal,
    }).then(onSignedIn).catch(problem => {
      if (!controller.signal.aborted) setError(problem.message);
    }).finally(() => {
      if (!controller.signal.aborted) setBusy(false);
    });
    return () => controller.abort();
  }, [mode, callback, onSignedIn]);

  async function submit(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setError('');
    setBusy(true);
    try {
      if (mode.mode === 'password') {
        onSignedIn(await api(`${users}/auth-with-password`, {
          method: 'POST', body: { identity: 'me@pulse.localhost', password: fields.get('password') },
        }));
      } else if (callback.otpId && callback.otp) {
        onSignedIn(await api(`${users}/auth-with-otp`, {
          method: 'POST', body: { otpId: callback.otpId, password: callback.otp },
        }));
      } else if (otpId) {
        onSignedIn(await api(`${users}/auth-with-otp-code`, {
          method: 'POST', body: { otpId, code: fields.get('code').trim() },
        }));
      } else {
        const response = await api(`${users}/request-otp`, { method: 'POST', body: { email: fields.get('email').trim() } });
        setOtpId(response.otpId);
      }
    } catch (problem) {
      setError(problem.message);
    } finally {
      setBusy(false);
    }
  }

  const confirming = mode?.mode === 'email' && callback.otpId && callback.otp;
  let label = 'Sign in';
  if (mode?.mode === 'email' && !confirming && !otpId) label = mode.codeOnly ? 'Send sign-in code' : 'Send sign-in link';
  return <main className="pulse-console console-auth"><div className="console-auth-shell">
    <div className="console-auth-header"><Brand /><ThemeToggle /></div>
    <section className="console-card" aria-labelledby="sign-in-title">
      <h1 className="console-heading" id="sign-in-title">Host sign in</h1>
      <Feedback error={error} />
      {loading || (!mode && !error) ? <p className="console-description" role="status">Checking your sign-in options…</p> : mode && <>
        <form className="console-form" onSubmit={submit}>
          {mode.mode === 'password' && <TextField label="Host password" name="password" type="password" autoComplete="current-password" required />}
          {mode.mode === 'email' && !confirming && !otpId && <TextField label="Host email" name="email" type="email" autoComplete="email" required />}
          {mode.codeOnly && otpId && !confirming && <TextField label="Sign-in code" name="code" autoComplete="one-time-code" required />}
          {otpId && !mode.codeOnly && !confirming
            ? <p className="console-description" role="status">Check your inbox for the sign-in link.</p>
            : <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Please wait…' : label}</Button>}
          {otpId && <Button onClick={() => setOtpId('')}>Use a different email</Button>}
        </form>
        {mode.identitySignIn && <a className="console-event-link" href="/api/drop/sign-in">Sign in with Drop</a>}
        <a className="console-event-link" href="/join">Join an event <ConsoleIcon name="arrow" size={14} /></a>
      </>}
    </section>
  </div></main>;
}
