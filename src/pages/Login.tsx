import { useState, type FormEvent } from 'react';
import { useAuth } from '../auth';

export function LoginPage() {
  const { client, env } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ error: boolean; text: string } | null>(null);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const { error } = await client.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) setMsg({ error: true, text: error.message });
  };

  const magicLink = async () => {
    if (!email) return setMsg({ error: true, text: 'Enter your email first' });
    setBusy(true);
    const { error } = await client.auth.signInWithOtp({
      email,
      options: { shouldCreateUser: false, emailRedirectTo: window.location.href.split('#')[0] },
    });
    setBusy(false);
    setMsg(error ? { error: true, text: error.message } : { error: false, text: 'Check your inbox for the sign-in link.' });
  };

  return (
    <div className="page narrow">
      <h1>TapOut Packs Admin</h1>
      <p className="muted">
        Sign in with your {env.name.toUpperCase()} admin account. Accounts are Supabase Auth users listed in <code>public.admins</code>.
      </p>
      <form onSubmit={submit} className="card stack">
        <label className="field">
          Email
          <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </label>
        <label className="field">
          Password
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {msg && <p className={`issue ${msg.error ? 'error' : 'ok'}`}>{msg.text}</p>}
        <div className="row">
          <button className="primary" type="submit" disabled={busy || !password}>
            Sign in
          </button>
          <button type="button" onClick={magicLink} disabled={busy}>
            Email me a magic link
          </button>
        </div>
      </form>
    </div>
  );
}
