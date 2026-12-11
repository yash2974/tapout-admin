import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

// Categorical slots 1-3 of the validated reference palette (blue, orange,
// aqua), light/dark steps in styles.css. At most three series per chart.
const SERIES = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)'];

export interface Series {
  key: string;
  label: string;
}

const axis = { stroke: 'var(--border)', tick: { fill: 'var(--text-secondary)', fontSize: 12 } };
const tooltip = {
  contentStyle: { background: 'var(--surface-2)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text-primary)' },
  labelStyle: { color: 'var(--text-primary)' },
};

export function LineSeriesChart<T extends object>({
  data,
  x,
  series,
  height = 260,
  percent,
}: {
  data: T[];
  x: string;
  series: Series[];
  height?: number;
  percent?: boolean;
}) {
  if (series.length > 3) throw new Error('at most 3 series per chart');
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
        <CartesianGrid stroke="var(--grid)" vertical={false} />
        <XAxis dataKey={x} {...axis} minTickGap={24} />
        <YAxis {...axis} width={48} allowDecimals={!!percent} tickFormatter={percent ? (v: number) => `${Math.round(v * 100)}%` : undefined} />
        <Tooltip {...tooltip} formatter={percent ? (v) => `${(Number(v) * 100).toFixed(1)}%` : undefined} />
        {series.length > 1 && <Legend wrapperStyle={{ color: 'var(--text-secondary)', fontSize: 12 }} />}
        {series.map((s, i) => (
          <Line
            key={s.key}
            type="monotone"
            dataKey={s.key}
            name={s.label}
            stroke={SERIES[i]}
            strokeWidth={2}
            dot={data.length <= 31 ? { r: 3, strokeWidth: 0, fill: SERIES[i] } : false}
            activeDot={{ r: 5, stroke: 'var(--surface-1)', strokeWidth: 2 }}
            isAnimationActive={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
  );
}

export function BarSeriesChart<T extends object>({
  data,
  x,
  series,
  height = 240,
  percent,
}: {
  data: T[];
  x: string;
  series: Series[];
  height?: number;
  percent?: boolean;
}) {
  if (series.length > 3) throw new Error('at most 3 series per chart');
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }} barGap={2} barCategoryGap="20%">
        <CartesianGrid stroke="var(--grid)" vertical={false} />
        <XAxis dataKey={x} {...axis} minTickGap={8} />
        <YAxis {...axis} width={48} tickFormatter={percent ? (v: number) => `${Math.round(v * 100)}%` : undefined} />
        <Tooltip {...tooltip} cursor={{ fill: 'var(--hover)' }} formatter={percent ? (v) => `${(Number(v) * 100).toFixed(1)}%` : undefined} />
        {series.length > 1 && <Legend wrapperStyle={{ color: 'var(--text-secondary)', fontSize: 12 }} />}
        {series.map((s, i) => (
          <Bar key={s.key} dataKey={s.key} name={s.label} fill={SERIES[i]} radius={[4, 4, 0, 0]} maxBarSize={28} isAnimationActive={false} />
        ))}
      </BarChart>
    </ResponsiveContainer>
  );
}

export function StatTile({ label, value, hint, onClick }: { label: string; value: string; hint?: string; onClick?: () => void }) {
  const body = (
    <>
      <div className="tile-value">{value}</div>
      <div className="tile-label">{label}</div>
    </>
  );
  return onClick ? (
    <button type="button" className="tile tile-button" title={hint} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className="tile" title={hint}>
      {body}
    </div>
  );
}
