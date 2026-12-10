import { useState, type ReactNode } from 'react';
import { downloadCsv, fmt } from '../format';

export interface Column<T> {
  key: keyof T & string;
  label: string;
  render?: (row: T) => ReactNode;
  numeric?: boolean;
}

/** Sortable table with CSV export of the full (unsliced) rows. */
export function DataTable<T extends object>({
  rows,
  columns,
  csvName,
  limit,
  empty = 'No data',
}: {
  rows: T[];
  columns: Column<T>[];
  csvName?: string;
  limit?: number;
  empty?: string;
}) {
  const [sort, setSort] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  const sorted = sort
    ? [...rows].sort((a, b) => {
        const av = (a as Record<string, unknown>)[sort.key];
        const bv = (b as Record<string, unknown>)[sort.key];
        if (av === bv) return 0;
        if (av === null || av === undefined) return 1;
        if (bv === null || bv === undefined) return -1;
        return (av < bv ? -1 : 1) * sort.dir;
      })
    : rows;
  const shown = limit ? sorted.slice(0, limit) : sorted;
  return (
    <div className="table-wrap">
      {csvName && (
        <div className="row end">
          <button
            className="small"
            disabled={!rows.length}
            onClick={() => downloadCsv(csvName, rows as Record<string, unknown>[], columns.map((c) => c.key))}
          >
            Export CSV
          </button>
        </div>
      )}
      <div className="scroll-x">
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c.key}
                  className={c.numeric ? 'num' : undefined}
                  onClick={() => setSort((s) => ({ key: c.key, dir: s?.key === c.key && s.dir === 1 ? -1 : 1 }))}
                >
                  {c.label}
                  {sort?.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="muted">
                  {empty}
                </td>
              </tr>
            )}
            {shown.map((r, i) => (
              <tr key={i}>
                {columns.map((c) => (
                  <td key={c.key} className={c.numeric ? 'num' : undefined}>
                    {c.render ? c.render(r) : fmt((r as Record<string, unknown>)[c.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {limit && rows.length > limit && <p className="muted small">Showing {limit} of {rows.length}; CSV has all rows.</p>}
    </div>
  );
}
