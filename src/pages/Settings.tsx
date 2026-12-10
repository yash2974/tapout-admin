import { useAuth } from '../auth';
import { AuditTable } from '../components/AuditTable';

export function SettingsPage() {
  const { env, session } = useAuth();
  const prod = env.name === 'prod';
  return (
    <>
      <h1>Environment</h1>
      <section className="card">
        <dl className="kv">
          <dt>Mode</dt>
          <dd>
            <strong>{prod ? 'PROD' : 'UAT'}</strong> (built with <code>--mode {import.meta.env.MODE}</code>)
          </dd>
          <dt>Supabase URL</dt>
          <dd>
            <code>{env.supabaseUrl}</code>
          </dd>
          {env.projectRef && (
            <>
              <dt>Project</dt>
              <dd>
                <code>{env.projectRef}</code>
              </dd>
            </>
          )}
          <dt>Key</dt>
          <dd>
            anon / publishable <code>{env.anonKey.slice(0, 12)}...</code> (no service-role key in the browser)
          </dd>
          <dt>Signed in as</dt>
          <dd>{session?.user.email}</dd>
          <dt>Audit source</dt>
          <dd>
            <code>dashboard</code> (the Claude CLI writes <code>claude-cli</code>)
          </dd>
        </dl>
        <p className="muted small">
          {prod
            ? 'PROD only works once the level_packs and admin_dashboard migrations are on the production project (they ship with the merge to main). Every write asks you to type the pack key.'
            : 'UAT talks to the local Supabase stack (supabase start). Switch with npm run dev:prod / build:prod.'}
        </p>
      </section>
      <h2>Recent changes (all packs)</h2>
      <AuditTable limit={200} />
    </>
  );
}
