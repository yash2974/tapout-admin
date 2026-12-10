import { useState, type DragEvent } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { ConfirmDialog, type PendingAction } from '../components/ConfirmDialog';
import { getDailyPack, getPack, planDailyPublish, publishDailyPack, publishPack, type DailyPackRow, type PackRow } from '../lib/api';
import { DAILY_KEY_PREFIX } from '../lib/daily';
import { formatBytes } from '../lib/bytes';
import { LevelTypeBadge } from '../components/LevelTypeBadge';
import { CLASSIC, LEVEL_TYPES, levelTypeInfo, levelTypeLabel } from '../lib/levelTypes';
import {
  TA_FIELDS,
  TIER_NAMES,
  buildAndValidatePack,
  detectLevelType,
  msRange,
  planPublish,
  readPackJsonFromTar,
  type LevelTypeSource,
  type PackInput,
  type PackReport,
  type PublishPlan,
} from '../lib/pack';
import type { TarFile } from '../lib/tar';

const TA_LABELS: Record<(typeof TA_FIELDS)[number], string> = {
  start_ms: 'Start bank',
  gain_ms: 'Correct move +',
  penalty_ms: 'Wrong move -',
  cap_ms: 'Cap',
};

async function fileToTarFile(file: File, name: string): Promise<TarFile> {
  return { name, data: new Uint8Array(await file.arrayBuffer()) };
}

/** Walks a dropped directory (readEntries returns batches until empty). */
async function readDirectory(entry: FileSystemDirectoryEntry, prefix: string, out: TarFile[]): Promise<void> {
  const reader = entry.createReader();
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    for (const e of batch) {
      const path = `${prefix}${e.name}`;
      if (e.isFile) {
        const file = await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej));
        out.push(await fileToTarFile(file, path));
      } else if (e.isDirectory) {
        await readDirectory(e as FileSystemDirectoryEntry, `${path}/`, out);
      }
    }
  }
}

interface Loaded {
  label: string;
  input: PackInput;
  suggestedKey: string;
  fromPackJson: ReturnType<typeof readPackJsonFromTar>;
}

/** A pack already on the server: a level pack, or a daily pack (no enabled / sort). */
type ExistingRow = (PackRow & { daily?: false }) | (DailyPackRow & { daily: true; enabled?: undefined; sort?: undefined });

/**
 * Upload a downloadable level pack, or (daily) a Daily Challenge pack: key
 * starting with daily_, stored under level-packs/daily/, levels in the weekly
 * tier order, scheduled on the Daily page (DAILY_CHALLENGE.md).
 */
export function UploadPage({ daily = false }: { daily?: boolean } = {}) {
  const { client, env } = useAuth();
  const fetchExisting = async (key: string): Promise<ExistingRow | null> => {
    if (!daily) {
      const row = await getPack(client, key);
      return row ? { ...row, daily: false } : null;
    }
    const row = await getDailyPack(client, key);
    return row ? { ...row, daily: true } : null;
  };
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [form, setForm] = useState({ key: '', title: '', version: '1', minApp: '1', sort: '', type: CLASSIC });
  const [detected, setDetected] = useState<{ levelType: string; source: LevelTypeSource } | null>(null);
  const [existing, setExisting] = useState<ExistingRow | null>(null);
  const [report, setReport] = useState<PackReport | null>(null);
  const [plan, setPlan] = useState<PublishPlan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ key: string; version: number; enabled?: boolean } | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [dragging, setDragging] = useState(false);

  const reset = () => {
    setReport(null);
    setPlan(null);
    setError(null);
    setDone(null);
  };

  const prefill = async (l: Loaded) => {
    reset();
    setLoaded(l);
    let key = (l.fromPackJson?.key ?? l.suggestedKey).toLowerCase().replace(/[^a-z0-9_]/g, '_');
    if (daily && key && !key.startsWith(DAILY_KEY_PREFIX)) key = DAILY_KEY_PREFIX + key;
    key = key.slice(0, 40);
    let row: ExistingRow | null = null;
    try {
      row = key ? await fetchExisting(key) : null;
    } catch (e) {
      setError((e as Error).message);
    }
    setExisting(row);
    const det = detectLevelType(l.input);
    // The server's type wins for an existing key with no type info in the input.
    const type = det.source === 'default' && row?.level_type ? row.level_type : det.levelType;
    setDetected(det);
    const typeMin = levelTypeInfo(type)?.minAppVersion ?? 1;
    setForm({
      key,
      title: l.fromPackJson?.title ?? row?.title ?? '',
      version: String(l.fromPackJson?.version ?? (row ? row.version + 1 : 1)),
      minApp: String(l.fromPackJson?.minAppVersion ?? Math.max(row?.min_app_version ?? 1, typeMin)),
      sort: row ? String(row.sort) : '',
      type,
    });
  };

  const onFolderFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = await Promise.all([...files].map((f) => fileToTarFile(f, f.webkitRelativePath || f.name)));
    const top = (files[0].webkitRelativePath || '').split('/')[0] || 'pack';
    await prefill({ label: `folder ${top} (${files.length} files)`, input: { kind: 'folder', files: list }, suggestedKey: top, fromPackJson: null });
  };

  const onTarFile = async (file: File | undefined) => {
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    await prefill({
      label: `archive ${file.name} (${formatBytes(bytes.length)})`,
      input: { kind: 'tar', bytes },
      suggestedKey: file.name.replace(/(-v\d+)?\.tar$/, ''),
      fromPackJson: readPackJsonFromTar(bytes),
    });
  };

  const onDrop = async (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const item = e.dataTransfer.items?.[0];
    const entry = item?.webkitGetAsEntry?.();
    try {
      if (entry?.isDirectory) {
        const files: TarFile[] = [];
        await readDirectory(entry as FileSystemDirectoryEntry, `${entry.name}/`, files);
        await prefill({ label: `folder ${entry.name} (${files.length} files)`, input: { kind: 'folder', files }, suggestedKey: entry.name, fromPackJson: null });
      } else {
        await onTarFile(e.dataTransfer.files[0]);
      }
    } catch (ex) {
      setError((ex as Error).message);
    }
  };

  const validate = async () => {
    if (!loaded) return;
    reset();
    setBusy('Validating...');
    try {
      const r = await buildAndValidatePack(
        loaded.input,
        {
          key: form.key.trim(),
          title: form.title.trim(),
          version: Number(form.version),
          minAppVersion: Number(form.minApp),
          levelType: form.type,
        },
        { daily },
      );
      setReport(r);
      const row = r.meta.key ? await fetchExisting(r.meta.key) : null;
      setExisting(row);
      if (row?.daily) setPlan(planDailyPublish(row, r));
      else setPlan(planPublish(row ?? null, r));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const publish = () => {
    if (!report || !plan) return;
    setPending({
      action: 'upload',
      packKey: report.meta.key,
      title: `Publish ${report.meta.key} v${report.meta.version} to ${env.name.toUpperCase()}?`,
      body: (
        <ul>
          <li>
            Level type <LevelTypeBadge type={report.levelType} /> (bundle format {levelTypeInfo(report.levelType)?.bundleFormat}, min app build{' '}
            {report.meta.minAppVersion})
          </li>
          <li>Upload {formatBytes(report.sizeBytes)} to <code>level-packs/{report.objectPath}</code></li>
          <li>
            {daily
              ? plan.kind === 'create'
                ? 'New daily pack: nothing plays it until you start a run on the Daily page.'
                : plan.kind === 'update'
                  ? `Update v${plan.fromVersion} -> v${report.meta.version} (levels only appended). A run using it picks up the new levels at the players' next sync.`
                  : ''
              : plan.kind === 'create'
                ? 'New pack: starts DISABLED (enable it on the Packs page after checking it).'
                : plan.kind === 'update'
                  ? `Update v${plan.fromVersion} -> v${report.meta.version}; it stays ${plan.enabled ? 'ENABLED (players get it at their next sync)' : 'disabled'}.`
                  : ''}
          </li>
          {!daily && <li>Nightmare levels added to level_meta: {report.nightmareIds.join(', ') || 'none'}</li>}
        </ul>
      ),
      run: async () => {
        setBusy('Publishing...');
        try {
          if (daily) {
            const res = await publishDailyPack(client, report, { onStep: (m) => setBusy(m) });
            setDone(res.row);
          } else {
            const sort = form.sort.trim() === '' ? null : Number(form.sort);
            const res = await publishPack(client, report, { sort, onStep: (m) => setBusy(m) });
            setDone(res.row);
          }
        } finally {
          setBusy(null);
        }
      },
    });
  };

  const errors = report?.issues.filter((i) => i.level === 'error') ?? [];
  const warnings = report?.issues.filter((i) => i.level === 'warning') ?? [];

  return (
    <>
      <h1>{daily ? 'Upload daily pack' : 'Upload pack'}</h1>
      {daily && (
        <p className="muted">
          Daily Challenge packs are kept apart from the level packs and never show in the game&apos;s pack list. The key must start with{' '}
          <code>{DAILY_KEY_PREFIX}</code>, and levels must follow the weekly order: id 1 Monday Easy, 2-4 Medium, 5-6 Hard, 7 Sunday Nightmare,
          then again from 8 (the level generator&apos;s <code>recipes/daily_500.py</code> writes it). A new version may only add levels.
        </p>
      )}
      <p className="muted">
        Drop a level_generator export folder (<code>index.json</code> + <code>&lt;id&gt;.json.gz</code>) or a ready <code>.tar</code> bundle. The
        browser builds the bundle, checks every level and computes the SHA-256 before anything is uploaded.
      </p>

      <div
        className={`dropzone ${dragging ? 'over' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <p>{loaded ? <strong>{loaded.label}</strong> : 'Drag a pack folder or .tar here'}</p>
        <div className="row center">
          <label className="button">
            Choose folder
            <input type="file" hidden multiple {...{ webkitdirectory: '' }} onChange={(e) => onFolderFiles(e.target.files)} />
          </label>
          <label className="button">
            Choose .tar
            <input type="file" hidden accept=".tar,application/x-tar" onChange={(e) => onTarFile(e.target.files?.[0])} />
          </label>
        </div>
      </div>

      {loaded && (
        <section className="card stack">
          <h2>Publish parameters</h2>
          <div className="grid3">
            <label className="field">
              Key
              <input value={form.key} onChange={(e) => (setForm({ ...form, key: e.target.value }), reset())} />
            </label>
            <label className="field">
              Title
              <input value={form.title} onChange={(e) => (setForm({ ...form, title: e.target.value }), reset())} />
            </label>
            <label className="field">
              Version
              <input inputMode="numeric" value={form.version} onChange={(e) => (setForm({ ...form, version: e.target.value }), reset())} />
            </label>
            <label className="field">
              Min app build
              <input inputMode="numeric" value={form.minApp} onChange={(e) => (setForm({ ...form, minApp: e.target.value }), reset())} />
            </label>
            <label className="field">
              Level type
              <select
                value={form.type}
                onChange={(e) => {
                  const type = e.target.value;
                  const typeMin = levelTypeInfo(type)?.minAppVersion ?? 1;
                  setForm({ ...form, type, minApp: Number(form.minApp) < typeMin ? String(typeMin) : form.minApp });
                  reset();
                }}
              >
                {Object.values(LEVEL_TYPES).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.id} {t.name}
                  </option>
                ))}
                {!levelTypeInfo(form.type) && <option value={form.type}>{form.type} (unknown)</option>}
              </select>
            </label>
            {!daily && (
              <label className="field">
                Sort (blank = keep / 100)
                <input inputMode="numeric" value={form.sort} onChange={(e) => setForm({ ...form, sort: e.target.value })} />
              </label>
            )}
          </div>
          {detected && (
            <p className="muted small hint">
              {detected.source === 'default'
                ? 'No level type in the input: Classic unless you pick another type.'
                : `Detected ${levelTypeLabel(detected.levelType)} from ${detected.source}.`}{' '}
              {levelTypeInfo(form.type)?.needsTimings &&
                `${levelTypeInfo(form.type)?.name} needs "ta" timings on every index.json entry and min app build >= ${levelTypeInfo(form.type)?.minAppVersion}; the bundle is written as format ${levelTypeInfo(form.type)?.bundleFormat}.`}
            </p>
          )}
          {existing && (
            <p className="muted small">
              On the server:{' '}
              {existing.daily ? (
                <>
                  <Link to="/daily">{existing.key}</Link> v{existing.version}, {existing.level_count} levels.
                </>
              ) : (
                <>
                  <Link to={`/packs/${existing.key}`}>{existing.key}</Link> v{existing.version}, {existing.enabled ? 'enabled' : 'disabled'}.
                </>
              )}
            </p>
          )}
          <div className="row">
            <button className="primary" onClick={validate} disabled={!!busy}>
              Validate
            </button>
            {busy && <span className="muted">{busy}</span>}
          </div>
        </section>
      )}

      {error && <p className="issue error">{error}</p>}

      {report && (
        <section className="card stack">
          <h2>Validation report {report.ok ? <span className="badge ok">OK</span> : <span className="badge bad">{errors.length} errors</span>}</h2>
          <dl className="kv">
            <dt>Level type</dt>
            <dd>
              <LevelTypeBadge type={report.levelType} /> <span className="muted small">bundle format {levelTypeInfo(report.levelType)?.bundleFormat ?? '?'}</span>
            </dd>
            <dt>Levels</dt>
            <dd>
              {report.levelCount} ({Object.entries(report.tierCounts).map(([t, n]) => `${TIER_NAMES[t]} ${n}`).join(', ')})
            </dd>
            <dt>Nightmare ids</dt>
            <dd>{report.nightmareIds.join(', ') || '-'}</dd>
            <dt>Bundle</dt>
            <dd>
              {formatBytes(report.sizeBytes)} &rarr; <code>level-packs/{report.objectPath}</code>
            </dd>
            <dt>SHA-256</dt>
            <dd>
              <code className="small wrap">{report.sha256 || '-'}</code>
            </dd>
            <dt>Plan</dt>
            <dd>
              {plan?.kind === 'create' && (daily ? 'new daily pack (schedule it on the Daily page)' : 'new pack (starts disabled)')}
              {plan?.kind === 'update' &&
                (daily
                  ? `new version of a daily pack (v${plan.fromVersion} -> v${report.meta.version})`
                  : `new version of an ${plan.enabled ? 'ENABLED' : 'disabled'} pack (v${plan.fromVersion} -> v${report.meta.version})`)}
              {(plan?.kind === 'noop' || plan?.kind === 'reject') && <span className={plan.kind === 'reject' ? 'error-text' : ''}>{plan.reason}</span>}
            </dd>
          </dl>
          {report.timings && Object.keys(report.timings).length > 0 && (
            <div className="scroll-x">
              <h3>Time Attack timings (per tier, min-max)</h3>
              <table>
                <thead>
                  <tr>
                    <th>Tier</th>
                    <th className="num">Levels</th>
                    {TA_FIELDS.map((f) => (
                      <th key={f} className="num">
                        {TA_LABELS[f]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {Object.keys(report.timings)
                    .sort()
                    .map((tier) => {
                      const row = report.timings![tier];
                      return (
                        <tr key={tier}>
                          <td>{TIER_NAMES[tier] ?? tier}</td>
                          <td className="num">{row.levels}</td>
                          {TA_FIELDS.map((f) => (
                            <td key={f} className="num">
                              {msRange(row[f])}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          )}
          {errors.length > 0 && (
            <ul className="issues">
              {errors.slice(0, 100).map((i, n) => (
                <li key={n} className="issue error">
                  {i.message}
                </li>
              ))}
              {errors.length > 100 && <li className="muted">...and {errors.length - 100} more</li>}
            </ul>
          )}
          {warnings.length > 0 && (
            <ul className="issues">
              {warnings.map((i, n) => (
                <li key={n} className="issue warning">
                  {i.message}
                </li>
              ))}
            </ul>
          )}
          {report.levels.length > 0 && (
            <details>
              <summary>Levels ({report.levels.length})</summary>
              <div className="scroll-x">
                <table>
                  <thead>
                    <tr>
                      <th className="num">Id</th>
                      <th>Name</th>
                      <th>Tier</th>
                      <th className="num">Grid</th>
                      <th className="num">Arrows</th>
                      {report.timings && TA_FIELDS.map((f) => <th key={f} className="num">{TA_LABELS[f]}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {report.levels.map((l) => (
                      <tr key={l.id}>
                        <td className="num">{l.id}</td>
                        <td>{l.name}</td>
                        <td>{TIER_NAMES[String(l.tier)]}</td>
                        <td className="num">
                          {l.width}x{l.height}
                        </td>
                        <td className="num">{l.arrows}</td>
                        {report.timings &&
                          TA_FIELDS.map((f) => (
                            <td key={f} className="num">
                              {l.ta ? msRange([l.ta[f], l.ta[f]]) : '-'}
                            </td>
                          ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
          <div className="row">
            <button
              className={env.name === 'prod' ? 'danger' : 'primary'}
              disabled={!report.ok || !plan || plan.kind === 'reject' || plan.kind === 'noop' || !!busy}
              onClick={publish}
            >
              Publish to {env.name.toUpperCase()}
            </button>
          </div>
        </section>
      )}

      {done && (
        <p className="issue ok">
          Published <Link to={daily ? '/daily' : `/packs/${done.key}`}>{done.key}</Link> v{done.version}
          {daily ? '. Start a run for it on the Daily page.' : ` (${done.enabled ? 'enabled' : 'disabled'}).`}
        </p>
      )}
      <ConfirmDialog pending={pending} onClose={() => setPending(null)} />
    </>
  );
}
