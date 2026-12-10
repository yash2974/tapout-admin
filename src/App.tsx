import { HashRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './auth';
import { envResult } from './config';
import { EnvBanner } from './components/EnvBanner';
import { LoginPage } from './pages/Login';
import { PacksPage } from './pages/Packs';
import { PackDetailPage } from './pages/PackDetail';
import { UploadPage } from './pages/Upload';
import { DailyPage } from './pages/Daily';
import { AnalyticsPage } from './pages/Analytics';
import { DailyStatsPage } from './pages/DailyStats';
import { SettingsPage } from './pages/Settings';

export function App() {
  if (!envResult.ok) {
    return (
      <div className="page narrow">
        <div className="env-banner env-bad">CONFIGURATION ERROR - nothing will be loaded</div>
        <h1>The dashboard is not configured for mode "{import.meta.env.MODE}"</h1>
        <ul className="issues">
          {envResult.errors.map((e) => (
            <li key={e} className="issue error">
              {e}
            </li>
          ))}
        </ul>
        <p className="muted">
          Fix <code>.env.{import.meta.env.MODE}</code> (copy it from <code>.env.{import.meta.env.MODE}.example</code>) and
          rebuild. Only the anon / publishable key belongs there, never the service-role key.
        </p>
      </div>
    );
  }
  return (
    <AuthProvider env={envResult.config}>
      <HashRouter>
        <Shell />
      </HashRouter>
    </AuthProvider>
  );
}

function Shell() {
  const { env, session, admin, loading, error, signOut } = useAuth();
  let body;
  if (loading) body = <p className="muted page">Loading...</p>;
  else if (!session) body = <LoginPage />;
  else if (admin === null) body = <p className="muted page">Checking admin access...</p>;
  else if (!admin) {
    body = (
      <div className="page narrow">
        <h1>Not an admin</h1>
        <p>
          {session.user.email} is signed in to {env.name.toUpperCase()} but is not in <code>public.admins</code>. Ask the owner to add you
          (README: "Bootstrapping an admin").
        </p>
        {error && <p className="issue error">{error}</p>}
        <button onClick={signOut}>Sign out</button>
      </div>
    );
  } else {
    body = (
      <>
        <nav className="nav">
          <NavLink to="/packs">Packs</NavLink>
          <NavLink to="/upload">Upload pack</NavLink>
          <NavLink to="/daily" end>
            Daily challenge
          </NavLink>
          <NavLink to="/stats">Daily stats</NavLink>
          <NavLink to="/analytics">Analytics</NavLink>
          <NavLink to="/settings">Environment</NavLink>
          <span className="spacer" />
          <span className="muted small">{session.user.email}</span>
          <button className="link" onClick={signOut}>
            Sign out
          </button>
        </nav>
        <main className="page">
          <Routes>
            <Route path="/packs" element={<PacksPage />} />
            <Route path="/packs/:key" element={<PackDetailPage />} />
            <Route path="/upload" element={<UploadPage />} />
            <Route path="/daily" element={<DailyPage />} />
            <Route path="/daily/upload" element={<UploadPage key="daily" daily />} />
            <Route path="/stats" element={<DailyStatsPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/packs" replace />} />
          </Routes>
        </main>
      </>
    );
  }
  return (
    <>
      <EnvBanner env={env} />
      {body}
    </>
  );
}
