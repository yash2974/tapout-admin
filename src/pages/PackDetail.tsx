import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../auth';
import { AuditTable } from '../components/AuditTable';
import { ConfirmDialog, type PendingAction } from '../components/ConfirmDialog';
import { deletePack, getPack, publicBundleUrl, setPackEnabled, updatePack, type PackRow } from '../lib/api';
import { LevelTypeBadge } from '../components/LevelTypeBadge';
import { formatBytes } from '../lib/bytes';
import { CLASSIC, levelTypeInfo } from '../lib/levelTypes';
import { when } from '../format';

export function PackDetailPage() {
  const { key = '' } = useParams();
  const { client, env } = useAuth();
  const navigate = useNavigate();
  const [pack, setPack] = useState<PackRow | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [form, setForm] = useState({ title: '', sort: '', min_app_version: '' });
  const [auditKey, setAuditKey] = useState(0);

  const load = useCallback(() => {
    getPack(client, key).then(
      (p) => {
        setPack(p);
        if (p) setForm({ title: p.title, sort: String(p.sort), min_app_version: String(p.min_app_version) });
        setAuditKey((k) => k + 1);
      },
      (e: Error) => setError(e.message),
    );
  }, [client, key]);
  useEffect(load, [load]);

  if (error) return <p className="issue error">{error}</p>;
  if (pack === undefined) return <p className="muted">Loading...</p>;
  if (pack === null) return <p>No pack "{key}". <Link to="/packs">Back to packs</Link></p>;

  const sort = parseInt(form.sort, 10);
  const minApp = parseInt(form.min_app_version, 10);
  const type = levelTypeInfo(pack.level_type ?? CLASSIC);
  const formErrors = [
    !form.title.trim() && 'Title is required',
    (!Number.isInteger(sort) || String(sort) !== form.sort.trim()) && 'Sort must be a whole number',
    (!Number.isInteger(minApp) || minApp < 1 || String(minApp) !== form.min_app_version.trim()) && 'Min app build must be a whole number >= 1',
    type && Number.isInteger(minApp) && minApp < type.minAppVersion &&
      `${type.name} packs need min app build >= ${type.minAppVersion} (older apps cannot play them)`,
  ].filter(Boolean) as string[];
  const dirty = form.title !== pack.title || form.sort !== String(pack.sort) || form.min_app_version !== String(pack.min_app_version);

  const save = () =>
    setPending({
      action: 'edit',
      packKey: pack.key,
      title: `Save changes to ${pack.key}?`,
      body: (
        <ul>
          {form.title !== pack.title && <li>Title: {pack.title} &rarr; {form.title}</li>}
          {form.sort !== String(pack.sort) && <li>Sort: {pack.sort} &rarr; {sort}</li>}
          {form.min_app_version !== String(pack.min_app_version) && (
            <li>Min app build: {pack.min_app_version} &rarr; {minApp}</li>
          )}
        </ul>
      ),
      run: async () => {
        await updatePack(client, pack.key, { title: form.title.trim(), sort, min_app_version: minApp });
        load();
      },
    });

  const toggle = () =>
    setPending({
      action: pack.enabled ? 'disable' : 'enable',
      packKey: pack.key,
      title: `${pack.enabled ? 'Disable' : 'Enable'} ${pack.key}?`,
      run: async () => {
        await setPackEnabled(client, pack.key, !pack.enabled);
        load();
      },
    });

  const remove = () =>
    setPending({
      action: 'delete',
      packKey: pack.key,
      title: `Delete ${pack.key}?`,
      body: (
        <p>
          Deletes the pack row and its bundle files in <code>level-packs/{pack.key}/</code>. Players' progress and Nightmare rewards on this pack are
          kept (its <code>level_meta</code> rows stay). Prefer disabling: it is reversible.
        </p>
      ),
      run: async () => {
        await deletePack(client, pack.key);
        navigate('/packs');
      },
    });

  return (
    <>
      <p>
        <Link to="/packs">&larr; Packs</Link>
      </p>
      <div className="row between">
        <h1>
          {pack.title} <code className="muted">{pack.key}</code>
        </h1>
        <button className={`switch big ${pack.enabled ? 'on' : 'off'}`} onClick={toggle} aria-pressed={pack.enabled}>
          {pack.enabled ? 'ENABLED' : 'DISABLED'}
        </button>
      </div>

      <div className="grid2">
        <section className="card">
          <h2>Published bundle</h2>
          <dl className="kv">
            <dt>Level type</dt>
            <dd>
              <LevelTypeBadge type={pack.level_type} />
            </dd>
            <dt>Version</dt>
            <dd>{pack.version}</dd>
            <dt>Levels</dt>
            <dd>{pack.level_count}</dd>
            <dt>Size</dt>
            <dd>{formatBytes(pack.size_bytes)}</dd>
            <dt>SHA-256</dt>
            <dd>
              <code className="small wrap">{pack.sha256}</code>
            </dd>
            <dt>File</dt>
            <dd>
              <a href={publicBundleUrl(env.supabaseUrl, pack.file_path)}>
                <code className="small wrap">{pack.file_path}</code>
              </a>
            </dd>
            <dt>Created</dt>
            <dd>{when(pack.created_at)}</dd>
            <dt>Updated</dt>
            <dd>{when(pack.updated_at)}</dd>
          </dl>
          <p className="muted small">
            To ship new content, <Link to="/upload">upload</Link> the same key with a higher version.
          </p>
        </section>

        <section className="card stack">
          <h2>Settings</h2>
          <label className="field">
            Title
            <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </label>
          <label className="field">
            Sort (low first)
            <input inputMode="numeric" value={form.sort} onChange={(e) => setForm({ ...form, sort: e.target.value })} />
          </label>
          <label className="field">
            Min app build (Android versionCode)
            <input inputMode="numeric" value={form.min_app_version} onChange={(e) => setForm({ ...form, min_app_version: e.target.value })} />
          </label>
          {dirty && formErrors.map((e) => <p key={e} className="issue error">{e}</p>)}
          <div className="row between">
            <button className="primary" disabled={!dirty || formErrors.length > 0} onClick={save}>
              Save
            </button>
            <button className="danger" disabled={pack.enabled} title={pack.enabled ? 'Disable the pack first' : undefined} onClick={remove}>
              Delete pack
            </button>
          </div>
        </section>
      </div>

      <h2>History</h2>
      <AuditTable key={auditKey} packKey={pack.key} />
      <ConfirmDialog pending={pending} onClose={() => setPending(null)} />
    </>
  );
}
