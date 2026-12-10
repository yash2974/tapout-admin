import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../auth';
import { BarSeriesChart, LineSeriesChart, StatTile } from '../components/Charts';
import { LevelTypeBadge } from '../components/LevelTypeBadge';
import { DataTable, type Column } from '../components/DataTable';
import { fmt, pct, when } from '../format';
import {
  lastNDays,
  stats,
  type AdoptionRow,
  type DailyRow,
  type DateRange,
  type EconomyRow,
  type FunnelRow,
  type LevelStat,
  type PackStat,
  type ReasonRow,
  type Summary,
} from '../lib/api';

interface Data {
  summary: Summary;
  daily: DailyRow[];
  packs: PackStat[];
  levels: LevelStat[];
  economy: EconomyRow[];
  reasons: ReasonRow[];
  adoption: AdoptionRow[];
  funnel: FunnelRow[];
}

const levelColumns: Column<LevelStat>[] = [
  { key: 'pack', label: 'Pack' },
  { key: 'level_id', label: 'Level', numeric: true },
  { key: 'is_nightmare', label: 'Nightmare' },
  { key: 'plays', label: 'Plays', numeric: true },
  { key: 'players', label: 'Players', numeric: true },
  { key: 'wins', label: 'Wins', numeric: true },
  { key: 'losses', label: 'Losses', numeric: true },
  { key: 'win_rate', label: 'Win rate', numeric: true, render: (r) => pct(r.win_rate) },
  { key: 'avg_moves_won', label: 'Avg moves (won)', numeric: true },
  { key: 'avg_moves_share', label: 'Moves used (won)', numeric: true, render: (r) => pct(r.avg_moves_share) },
  { key: 'avg_seconds', label: 'Avg seconds', numeric: true },
  { key: 'avg_stars', label: 'Avg stars', numeric: true },
  { key: 'three_stars', label: '3-star players', numeric: true },
  { key: 'first_clears', label: 'First clears (range)', numeric: true },
  { key: 'cleared_total', label: 'Cleared (all time)', numeric: true },
  { key: 'hints_used', label: 'Hints', numeric: true },
  { key: 'moves_bought', label: 'Moves bought', numeric: true },
];

const packColumns: Column<PackStat>[] = [
  { key: 'pack', label: 'Pack' },
  { key: 'plays', label: 'Plays', numeric: true },
  { key: 'players', label: 'Players', numeric: true },
  { key: 'wins', label: 'Wins', numeric: true },
  { key: 'losses', label: 'Losses', numeric: true },
  { key: 'win_rate', label: 'Win rate', numeric: true, render: (r) => pct(r.win_rate) },
  { key: 'levels_played', label: 'Levels played', numeric: true },
  { key: 'first_clears', label: 'First clears', numeric: true },
  { key: 'nightmare_clears', label: 'Nightmare clears', numeric: true },
  { key: 'avg_stars', label: 'Avg stars', numeric: true },
];

const economyColumns: Column<EconomyRow>[] = [
  { key: 'day', label: 'Day' },
  { key: 'coins_granted', label: 'Coins granted', numeric: true },
  { key: 'coins_spent', label: 'Coins spent', numeric: true },
  { key: 'coins_purchased', label: 'Coins bought', numeric: true },
  { key: 'coins_refunded', label: 'Refunded', numeric: true },
  { key: 'bombs_granted', label: 'Bombs granted', numeric: true },
  { key: 'bombs_used', label: 'Bombs used', numeric: true },
  { key: 'hints_granted', label: 'Hints granted', numeric: true },
  { key: 'hints_used', label: 'Hints used', numeric: true },
  { key: 'hearts_bought', label: 'Hearts bought', numeric: true },
  { key: 'refills_bought', label: 'Refills', numeric: true },
  { key: 'ad_hearts', label: 'Ad hearts', numeric: true },
];

const reasonColumns: Column<ReasonRow>[] = [
  { key: 'kind', label: 'Kind' },
  { key: 'reason', label: 'Reason' },
  { key: 'tx', label: 'Rows', numeric: true },
  { key: 'coins', label: 'Coins', numeric: true },
  { key: 'items', label: 'Items', numeric: true },
];

const adoptionColumns: Column<AdoptionRow>[] = [
  { key: 'key', label: 'Pack' },
  { key: 'title', label: 'Title' },
  { key: 'level_type', label: 'Type', render: (r) => <LevelTypeBadge type={r.level_type} /> },
  { key: 'enabled', label: 'Enabled' },
  { key: 'version', label: 'Version', numeric: true },
  { key: 'published_at', label: 'Published', render: (r) => when(r.published_at) },
  { key: 'players', label: 'Players', numeric: true },
  { key: 'players_cleared', label: 'Players with a clear', numeric: true },
  { key: 'plays', label: 'Plays', numeric: true },
  { key: 'last_play', label: 'Last play', render: (r) => when(r.last_play) },
];

const PRESETS = [7, 30, 90, 365];

export function AnalyticsPage() {
  const { client } = useAuth();
  const [range, setRange] = useState<DateRange>(() => lastNDays(30));
  const [pack, setPack] = useState<string>('');
  const [minPlays, setMinPlays] = useState(10);
  // Results are tagged with the filters they were loaded for; loading is derived.
  const queryKey = `${range.from}|${range.to}|${pack}`;
  const [result, setResult] = useState<{ key: string; data?: Data; error?: string } | null>(null);
  const data = result?.data ?? null;
  const error = result?.key === queryKey ? (result.error ?? null) : null;
  const loading = result?.key !== queryKey;

  useEffect(() => {
    let cancelled = false;
    const p = pack || null;
    const key = `${range.from}|${range.to}|${pack}`;
    Promise.all([
      stats.summary(client, range, p),
      stats.daily(client, range),
      stats.packs(client, range),
      stats.levels(client, range, p),
      stats.economy(client, range),
      stats.reasons(client, range),
      stats.adoption(client),
      p ? stats.funnel(client, p) : Promise.resolve([] as FunnelRow[]),
    ]).then(
      ([summary, daily, packs, levels, economy, reasons, adoption, funnel]) => {
        if (!cancelled) setResult({ key, data: { summary, daily, packs, levels, economy, reasons, adoption, funnel } });
      },
      (e: Error) => {
        if (!cancelled) setResult((prev) => ({ key, data: prev?.data, error: e.message }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, range, pack]);

  const packOptions = useMemo(() => {
    const keys = new Set<string>(['rect']);
    data?.packs.forEach((p) => keys.add(p.pack));
    data?.adoption.forEach((a) => keys.add(a.key));
    return [...keys].sort();
  }, [data]);

  const hardest = useMemo(
    () =>
      (data?.levels ?? [])
        .filter((l) => l.plays >= minPlays && l.win_rate !== null)
        .sort((a, b) => (a.win_rate ?? 0) - (b.win_rate ?? 0))
        .slice(0, 25),
    [data, minPlays],
  );
  const nightmares = useMemo(() => (data?.levels ?? []).filter((l) => l.is_nightmare), [data]);
  const s = data?.summary;
  const winRate = s && s.plays ? s.wins / s.plays : null;

  return (
    <>
      <h1>Analytics</h1>
      <div className="filters row wrap">
        <span className="muted small">Range (UTC)</span>
        {PRESETS.map((n) => (
          <button key={n} className={`small ${JSON.stringify(range) === JSON.stringify(lastNDays(n)) ? 'selected' : ''}`} onClick={() => setRange(lastNDays(n))}>
            {n}d
          </button>
        ))}
        <input type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && setRange({ ...range, from: e.target.value })} />
        <span className="muted">to</span>
        <input type="date" value={range.to} min={range.from} onChange={(e) => e.target.value && setRange({ ...range, to: e.target.value })} />
        <span className="muted small">Pack</span>
        <select value={pack} onChange={(e) => setPack(e.target.value)}>
          <option value="">All packs</option>
          {packOptions.map((k) => (
            <option key={k} value={k}>
              {k}
            </option>
          ))}
        </select>
        {loading && <span className="muted small">Loading...</span>}
      </div>
      <p className="muted small">
        Only signed-in players sync, so guests are not counted. "Active" = finished at least one attempt. Abandoned attempts never leave the device,
        so there is no abandon rate on the server (losses are attempts that ran out of moves or time). No account ids or emails are shown.
      </p>
      {error && <p className="issue error">{error}</p>}

      {s && (
        <div className="tiles">
          <StatTile label="Active players" value={fmt(s.active_players)} />
          <StatTile label="New players" value={fmt(s.new_players)} />
          <StatTile label="Players (all time)" value={fmt(s.players_total)} />
          <StatTile label="Plays" value={fmt(s.plays)} />
          <StatTile label="Win rate" value={pct(winRate)} />
          <StatTile label="First clears" value={fmt(s.first_clears)} />
          <StatTile label="Nightmare clears" value={fmt(s.nightmare_clears)} />
          <StatTile label="Coins granted" value={fmt(s.coins_granted)} />
          <StatTile label="Coins spent" value={fmt(s.coins_spent)} />
          <StatTile label="Coins bought" value={fmt(s.coins_purchased)} />
          <StatTile label="Bombs used" value={fmt(s.bombs_used)} />
          <StatTile label="Hints used" value={fmt(s.hints_used)} hint={`Hints counted in play events: ${s.hints_in_play}`} />
          <StatTile label="Ad hearts" value={fmt(s.ad_hearts)} />
          <StatTile label="Ad moves bought" value={fmt(s.moves_bought)} />
        </div>
      )}

      {data && (
        <>
          <section className="card">
            <h2>Active players</h2>
            <LineSeriesChart
              data={data.daily}
              x="day"
              series={[
                { key: 'dau', label: 'Daily' },
                { key: 'wau', label: 'Weekly (7 days)' },
                { key: 'mau', label: 'Monthly (30 days)' },
              ]}
            />
          </section>
          <div className="grid2">
            <section className="card">
              <h2>New players per day</h2>
              <BarSeriesChart data={data.daily} x="day" series={[{ key: 'new_players', label: 'New players' }]} />
            </section>
            <section className="card">
              <h2>Plays per day</h2>
              <BarSeriesChart data={data.daily} x="day" series={[{ key: 'plays', label: 'Plays' }]} />
            </section>
          </div>
          <details className="card">
            <summary>Daily table</summary>
            <DataTable rows={data.daily} columns={['day', 'dau', 'wau', 'mau', 'new_players', 'plays'].map((k) => ({ key: k as keyof DailyRow, label: k, numeric: k !== 'day' }))} csvName={`daily_${range.from}_${range.to}.csv`} />
          </details>

          <section className="card">
            <h2>Per pack</h2>
            <DataTable rows={data.packs} columns={packColumns} csvName={`packs_${range.from}_${range.to}.csv`} />
          </section>

          <section className="card">
            <h2>Per level {pack ? `(${pack})` : '(all packs)'}</h2>
            {pack && data.levels.length > 0 && (
              <>
                <h3>Win rate by level</h3>
                <BarSeriesChart data={data.levels} x="level_id" series={[{ key: 'win_rate', label: 'Win rate' }]} percent />
              </>
            )}
            {!pack && <p className="muted small">Pick a pack to see the per-level chart and the progression funnel.</p>}
            <DataTable rows={data.levels} columns={levelColumns} csvName={`levels_${pack || 'all'}_${range.from}_${range.to}.csv`} limit={50} />
          </section>

          <div className="grid2">
            <section className="card">
              <div className="row between">
                <h2>Hardest levels</h2>
                <label className="small muted">
                  min plays <input className="tiny" type="number" min={1} value={minPlays} onChange={(e) => setMinPlays(Math.max(1, Number(e.target.value)))} />
                </label>
              </div>
              <DataTable
                rows={hardest}
                columns={[
                  { key: 'pack', label: 'Pack' },
                  { key: 'level_id', label: 'Level', numeric: true },
                  { key: 'is_nightmare', label: 'Nightmare' },
                  { key: 'plays', label: 'Plays', numeric: true },
                  { key: 'win_rate', label: 'Win rate', numeric: true, render: (r) => pct(r.win_rate) },
                ]}
                csvName="hardest_levels.csv"
                empty={`No level has ${minPlays}+ plays in this range`}
              />
            </section>
            <section className="card">
              <h2>Nightmare levels</h2>
              <DataTable
                rows={nightmares}
                columns={[
                  { key: 'pack', label: 'Pack' },
                  { key: 'level_id', label: 'Level', numeric: true },
                  { key: 'plays', label: 'Plays', numeric: true },
                  { key: 'win_rate', label: 'Win rate', numeric: true, render: (r) => pct(r.win_rate) },
                  { key: 'first_clears', label: 'Clears (range)', numeric: true },
                  { key: 'cleared_total', label: 'Clears (all time)', numeric: true },
                ]}
                csvName="nightmare_levels.csv"
              />
            </section>
          </div>

          {pack && (
            <section className="card">
              <h2>Progression funnel ({pack}, all time)</h2>
              <p className="muted small">Reached = players whose highest cleared level is at least this one. Cleared = players who cleared this level.</p>
              <LineSeriesChart
                data={data.funnel}
                x="level_id"
                series={[
                  { key: 'reached', label: 'Reached' },
                  { key: 'cleared', label: 'Cleared' },
                  { key: 'attempted', label: 'Attempted' },
                ]}
              />
              <DataTable
                rows={data.funnel}
                columns={[
                  { key: 'level_id', label: 'Level', numeric: true },
                  { key: 'reached', label: 'Reached', numeric: true },
                  { key: 'cleared', label: 'Cleared', numeric: true },
                  { key: 'attempted', label: 'Attempted', numeric: true },
                ]}
                csvName={`funnel_${pack}.csv`}
                limit={50}
              />
            </section>
          )}

          <section className="card">
            <h2>Coin economy</h2>
            <LineSeriesChart
              data={data.economy}
              x="day"
              series={[
                { key: 'coins_granted', label: 'Granted' },
                { key: 'coins_spent', label: 'Spent' },
                { key: 'coins_purchased', label: 'Bought (Play)' },
              ]}
            />
            <h3>Bombs and hints</h3>
            <LineSeriesChart
              data={data.economy}
              x="day"
              height={200}
              series={[
                { key: 'bombs_used', label: 'Bombs used' },
                { key: 'hints_used', label: 'Hints used' },
                { key: 'ad_hearts', label: 'Ad hearts' },
              ]}
            />
            <DataTable rows={data.economy} columns={economyColumns} csvName={`economy_${range.from}_${range.to}.csv`} limit={31} />
            <h3>By reason</h3>
            <DataTable rows={data.reasons} columns={reasonColumns} csvName={`economy_reasons_${range.from}_${range.to}.csv`} />
          </section>

          <section className="card">
            <h2>Downloadable pack adoption (all time)</h2>
            <DataTable rows={data.adoption} columns={adoptionColumns} csvName="pack_adoption.csv" empty="No downloadable packs yet" />
          </section>
        </>
      )}
    </>
  );
}
