import { FormEvent, useState } from 'react';
import { api, tokenStore } from './api';

export default function Login({ onLogin }: { onLogin: () => void }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('asha@test.com');
  const [password, setPassword] = useState('test1234');
  const [referralCode, setReferralCode] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { token } =
        mode === 'login'
          ? await api.login(email, password)
          : await api.signup(name, email, password, referralCode.trim() || undefined);
      tokenStore.set(token);
      onLogin();
    } catch (err) {
      const code = err instanceof Error ? err.message : '';
      if (code === 'INVALID_REFERRAL_CODE') setError('That referral code is not valid');
      else if (code === 'EMAIL_TAKEN') setError('That email is already registered');
      else if (mode === 'signup') setError('Could not create the account');
      else setError('Email or password is wrong');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="center">
      <form className="card login" onSubmit={submit}>
        <h1>DocPilot</h1>
        <p className="muted">PDF tools for everyone</p>
        {mode === 'signup' && (
          <label>
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} required />
          </label>
        )}
        <label>
          Email
          <input value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {mode === 'signup' && (
          <label>
            Referral code (optional)
            <input value={referralCode} onChange={(e) => setReferralCode(e.target.value)} />
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <button disabled={busy}>
          {busy ? (mode === 'login' ? 'Logging in…' : 'Creating account…') : mode === 'login' ? 'Log in' : 'Sign up'}
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            setMode(mode === 'login' ? 'signup' : 'login');
            setError('');
          }}
        >
          {mode === 'login' ? 'Need an account? Sign up' : 'Already have an account? Log in'}
        </button>
      </form>
    </div>
  );
}
