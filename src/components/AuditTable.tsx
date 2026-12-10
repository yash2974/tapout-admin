import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { listAudit, type AuditRow } from '../lib/api';
import { downloadCsv, when } from '../format';

const CHANGED_FIELDS = ['enabled', 'title', 'version', 'min_app_version', 'sort', 'level_count', 'sha256'];

function diff(r: AuditRow): string {
  if (r.action.startsWith('level_meta')) {
    const m = (r.after ?? r.before) as { level_id?: number; tier?: number } | null;
    return m ? `level ${m.level_id} tier ${m.tier}` : '';
  }
  if (!r.before) return r.after ? `v${r.after.version} (${r.after.level_count} levels)` : '';
  if (!r.after) return `was v${r.before.version}`;
  return CHANGED_FIELDS.filter((f) => JSON.stringify(r.before?.[f]) !== JSON.stringify(r.after?.[f]))
    .map((f) => `${f}: ${String(r.before?.[f]).slice(0, 12)} -> ${String(r.after?.[f]).slice(0, 12)}`)
    .join(', ');
}

/** Audit history; the source column shows Claude CLI changes distinctly. */
export function AuditTable({ packKey, limit = 100 }: { packKey?: string; limit?: number }) {
  const { client } = useAuth();
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    listAudit(client, { packKey, limit }).then(setRows, (e: Error) => setError(e.message));
  }, [client, packKey, limit]);
  if (error) return <p className="issue error">{error}</p>;
  if (!rows) return <p className="muted">Loading history...</p>;
  return (
    <div className="table-wrap">
      <div className="row end">
        <button
          className="small"
          disabled={!rows.length}
          onClick={() =>
            downloadCsv(
              `audit${packKey ? `-${packKey}` : ''}.csv`,
              rows.map((r) => ({ ...r })),
              ['at', 'source', 'actor_email', 'action', 'pack_key', 'before', 'after', 'details'],
            )
          }
        >
          Export CSV
        </button>
      </div>
      <div className="scroll-x">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th>Source</th>
              <th>Who</th>
              <th>Action</th>
              {!packKey && <th>Pack</th>}
              <th>Change</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="muted">
                  No changes recorded yet.
                </td>
              </tr>
            )}
            {rows.map((r) => (
              <tr key={r.id}>
                <td>{when(r.at)}</td>
                <td>
                  <span className={`badge src-${r.source}`}>{r.source === 'claude-cli' ? 'Claude CLI' : r.source}</span>
                </td>
                <td>{r.actor_email ?? '-'}</td>
                <td>
                  <span className={`badge act-${r.action.split('_')[0]}`}>{r.action}</span>
                </td>
                {!packKey && <td>{r.pack_key ? <Link to={`/packs/${r.pack_key}`}>{r.pack_key}</Link> : '-'}</td>}
                <td className="small">{diff(r)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
