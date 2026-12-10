import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { ConfirmDialog, type PendingAction } from '../components/ConfirmDialog';
import { listPacks, setPackEnabled, type PackRow } from '../lib/api';
import { LevelTypeBadge } from '../components/LevelTypeBadge';
import { formatBytes } from '../lib/bytes';
import { when } from '../format';

export function PacksPage() {
  const { client } = useAuth();
  const [packs, setPacks] = useState<PackRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);

  const load = useCallback(() => {
    listPacks(client).then(setPacks, (e: Error) => setError(e.message));
  }, [client]);
  useEffect(load, [load]);

  const toggle = (p: PackRow) =>
    setPending({
      action: p.enabled ? 'disable' : 'enable',
      packKey: p.key,
      title: `${p.enabled ? 'Disable' : 'Enable'} ${p.key}?`,
      body: p.enabled ? (
        <p>Players stop seeing this pack at their next sync (downloaded copies are hidden too). Progress and rewards are kept.</p>
      ) : (
        <p>
          Players on app build {p.min_app_version}+ will see "{p.title}" v{p.version} ({p.level_count} levels) and can download it.
        </p>
      ),
      run: async () => {
        await setPackEnabled(client, p.key, !p.enabled);
        load();
      },
    });

  return (
    <>
      <div className="row between">
        <h1>Level packs</h1>
        <Link to="/upload" className="button primary">
          Upload pack
        </Link>
      </div>
      <p className="muted">
        Downloadable packs (<code>public.level_packs</code>). New packs start disabled; the switch is the kill switch. Bundled packs (Rectangles)
        are not listed here.
      </p>
      {error && <p className="issue error">{error}</p>}
      {packs === null && !error && <p className="muted">Loading...</p>}
      {packs && (
        <div className="scroll-x">
          <table>
            <thead>
              <tr>
                <th>Enabled</th>
                <th>Key</th>
                <th>Title</th>
                <th>Type</th>
                <th className="num">Version</th>
                <th className="num">Min app build</th>
                <th className="num">Levels</th>
                <th className="num">Size</th>
                <th className="num">Sort</th>
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {packs.length === 0 && (
                <tr>
                  <td colSpan={10} className="muted">
                    No packs yet. <Link to="/upload">Upload one</Link>.
                  </td>
                </tr>
              )}
              {packs.map((p) => (
                <tr key={p.key}>
                  <td>
                    <button className={`switch ${p.enabled ? 'on' : 'off'}`} onClick={() => toggle(p)} aria-pressed={p.enabled}>
                      {p.enabled ? 'ON' : 'OFF'}
                    </button>
                  </td>
                  <td>
                    <Link to={`/packs/${p.key}`}>
                      <code>{p.key}</code>
                    </Link>
                  </td>
                  <td>{p.title}</td>
                  <td>
                    <LevelTypeBadge type={p.level_type} />
                  </td>
                  <td className="num">{p.version}</td>
                  <td className="num">{p.min_app_version}</td>
                  <td className="num">{p.level_count}</td>
                  <td className="num">{formatBytes(p.size_bytes)}</td>
                  <td className="num">{p.sort}</td>
                  <td>{when(p.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog pending={pending} onClose={() => setPending(null)} />
    </>
  );
}
