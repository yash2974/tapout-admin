import { useEffect, useMemo, useState } from 'react';
import { useAuth } from '../auth';
import { BarSeriesChart, LineSeriesChart, StatTile } from '../components/Charts';
import { DataTable, type Column } from '../components/DataTable';
import { fmt, pct, when } from '../format';
import {
  dayStats,
  lastNDaysIn,
  todayIn,
  type DateRange,
  type DayStat,
  type HourRow,
  type NewPlayer,
  type RetentionRow,
  type StatsTz,
  type VersionRow,
} from '../lib/api';

interface Data {
  days: DayStat[];
  retention: RetentionRow[];
  hours: HourRow[];
  versions: VersionRow[];
}

const TZ_KEY = 'tapout-admin.stats-tz';
const ZONES: { tz: StatsTz; label: string }[] = [
  { tz: 'Asia/Kolkata', label: 'IST' },
  { tz: 'UTC', label: 'UTC' },
];
const PRESETS = [1, 7, 14, 30, 90];

const ratio = (a: number, b: number) => (b ? a / b : null);

const dayColumns: Column<DayStat>[] = [
  { key: 'day', label: 'Day' },
  { key: 'players', label: 'Players', numeric: true },
  { key: 'new_players', label: 'New', numeric: true },
  { key: 'returning_players', label: 'Returning', numeric: true },
  { key: 'plays', label: 'Plays', numeric: true },
  { key: 'wins', label: 'Wins', numeric: true },
  { key: 'losses', label: 'Losses', numeric: true },
  { key: 'play_minutes', label: 'Minutes played', numeric: true },
  { key: 'classic_players', label: 'Classic players', numeric: true },
  { key: 'ta_players', label: 'Time Attack players', numeric: true },
  { key: 'daily_players', label: 'Daily players', numeric: true },
  { key: 'daily_plays', label: 'Daily attempts', numeric: true },
  { key: 'daily_winners', label: 'Daily winners', numeric: true },
  { key: 'hints_used', label: 'Hints', numeric: true },
  { key: 'bombs_used', label: 'Bombs', numeric: true },
  { key: 'moves_bought', label: 'Ad moves', numeric: true },
  { key: 'ad_hearts', label: 'Ad hearts', numeric: true },
  { key: 'coins_spent', label: 'Coins spent', numeric: true },
  { key: 'purchases', label: 'Purchases', numeric: true },
  { key: 'buyers', label: 'Buyers', numeric: true },
  { key: 'coins_purchased', label: 'Coins bought', numeric: true },
];

const retentionPct = (r: RetentionRow, k: 'd1' | 'd3' | 'd7' | 'd30') => {
  const v = r[k];
  if (v === null) return <span className="muted">-</span>;
  return r.new_players ? `${pct(v / r.new_players)} (${v})` : '-';
};

const retentionColumns: Column<RetentionRow>[] = [
  { key: 'cohort_day', label: 'Signed up' },
  { key: 'new_players', label: 'New players', numeric: true },
  { key: 'd1', label: 'Day 1', numeric: true, render: (r) => retentionPct(r, 'd1') },
  { key: 'd3', label: 'Day 3', numeric: true, render: (r) => retentionPct(r, 'd3') },
  { key: 'd7', label: 'Day 7', numeric: true, render: (r) => retentionPct(r, 'd7') },
  { key: 'd30', label: 'Day 30', numeric: true, render: (r) => retentionPct(r, 'd30') },
];

const versionColumns: Column<VersionRow>[] = [
  { key: 'app_version', label: 'App version' },
  { key: 'players', label: 'Players', numeric: true },
  { key: 'plays', label: 'Plays', numeric: true },
  { key: 'last_play', label: 'Last play', render: (r) => when(r.last_play) },
];

const newPlayerColumns: Column<NewPlayer>[] = [
  { key: 'email', label: 'Email', render: (r) => r.email ?? <span className="muted">-</span> },
  { key: 'display_name', label: 'Name', render: (r) => r.display_name ?? '-' },
  { key: 'joined_at', label: 'Signed up', render: (r) => when(r.joined_at) },
  { key: 'platform', label: 'Platform', render: (r) => r.platform ?? '-' },
  { key: 'app_version', label: 'App version', render: (r) => r.app_version ?? '-' },
  { key: 'plays', label: 'Plays (all time)', numeric: true },
  { key: 'last_play', label: 'Last play', render: (r) => when(r.last_play) },
];

/** Who the list was loaded for; a new range or zone hides it again. */
interface NewPlayersState {
  key: string;
  range: DateRange;
  rows?: NewPlayer[];
  error?: string;
}

function sum(rows: DayStat[], k: keyof DayStat): number {
  return rows.reduce((t, r) => t + (r[k] as number), 0);
}

export function DailyStatsPage() {
  const { client } = useAuth();
  const [tz, setTzState] = useState<StatsTz>(() => (localStorage.getItem(TZ_KEY) as StatsTz) || 'Asia/Kolkata');
  const [days, setDays] = useState<number | null>(7);
  const [custom, setCustom] = useState<DateRange>(() => lastNDaysIn(7, tz));
  const range = useMemo(() => (days ? lastNDaysIn(days, tz) : custom), [days, tz, custom]);
  const queryKey = `${tz}|${range.from}|${range.to}`;
  const [result, setResult] = useState<{ key: string; data?: Data; error?: string } | null>(null);
  const data = result?.data ?? null;
  const error = result?.key === queryKey ? (result.error ?? null) : null;
  const loading = result?.key !== queryKey;
  const zoneLabel = ZONES.find((z) => z.tz === tz)?.label ?? tz;

  const [newList, setNewList] = useState<NewPlayersState | null>(null);
  const shownList = newList && newList.key.startsWith(`${tz}|`) ? newList : null;
  const showNewPlayers = (r: DateRange) => {
    const key = `${tz}|${r.from}|${r.to}`;
    setNewList({ key, range: r });
    dayStats.newPlayers(client, r, tz).then(
      (rows) => setNewList((cur) => (cur?.key === key ? { ...cur, rows } : cur)),
      (e: Error) => setNewList((cur) => (cur?.key === key ? { ...cur, error: e.message } : cur)),
    );
    requestAnimationFrame(() => document.getElementById('new-players')?.scrollIntoView({ behavior: 'smooth' }));
  };

  const setTz = (next: StatsTz) => {
    localStorage.setItem(TZ_KEY, next);
    setTzState(next);
  };

  useEffect(() => {
    let cancelled = false;
    const key = `${tz}|${range.from}|${range.to}`;
    Promise.all([
      dayStats.days(client, range, tz),
      dayStats.retention(client, range, tz),
      dayStats.hours(client, range, tz),
      dayStats.versions(client, range, tz),
    ]).then(
      ([d, retention, hours, versions]) => {
        if (!cancelled) setResult({ key, data: { days: d, retention, hours, versions } });
      },
      (e: Error) => {
        if (!cancelled) setResult((prev) => ({ key, data: prev?.data, error: e.message }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [client, range, tz]);

  const rows = useMemo(() => data?.days ?? [], [data]);
  const latest = rows.length ? rows[rows.length - 1] : null;
  const today = todayIn(tz);
  const latestLabel = latest ? (latest.day === today ? `Today (${zoneLabel})` : latest.day) : '';
  const totals = useMemo(
    () => ({
      newPlayers: sum(rows, 'new_players'),
      plays: sum(rows, 'plays'),
      wins: sum(rows, 'wins'),
      minutes: sum(rows, 'play_minutes'),
      dailyPlays: sum(rows, 'daily_plays'),
      dailyWinners: sum(rows, 'daily_winners'),
      dailyPlayers: sum(rows, 'daily_players'),
      adHearts: sum(rows, 'ad_hearts'),
      movesBought: sum(rows, 'moves_bought'),
      purchases: sum(rows, 'purchases'),
      coinsBought: sum(rows, 'coins_purchased'),
      avgPlayers: rows.length ? sum(rows, 'players') / rows.length : 0,
    }),
    [rows],
  );

  return (
    <>
      <h1>Daily stats</h1>
      <div className="filters row wrap">
        <span className="muted small">Time zone</span>
        {ZONES.map((z) => (
          <button key={z.tz} className={`small ${tz === z.tz ? 'selected' : ''}`} onClick={() => setTz(z.tz)}>
            {z.label}
          </button>
        ))}
        <span className="muted small">Range</span>
        {PRESETS.map((n) => (
          <button key={n} className={`small ${days === n ? 'selected' : ''}`} onClick={() => setDays(n)}>
            {n === 1 ? 'Today' : `${n}d`}
          </button>
        ))}
        <input
          type="date"
          value={range.from}
          max={range.to}
          onChange={(e) => {
            if (!e.target.value) return;
            setCustom({ ...range, from: e.target.value });
            setDays(null);
          }}
        />
        <span className="muted">to</span>
        <input
          type="date"
          value={range.to}
          min={range.from}
          onChange={(e) => {
            if (!e.target.value) return;
            setCustom({ ...range, to: e.target.value });
            setDays(null);
          }}
        />
        {loading && <span className="muted small">Loading...</span>}
      </div>
      <p className="muted small">
        Days run midnight to midnight in {zoneLabel === 'IST' ? 'India time (IST, UTC+5:30)' : 'UTC'}. A player "played" when they finished at least
        one attempt that reached the cloud, so guests (not signed in) are not counted and attempts are dated by the phone's clock. Daily challenge =
        packs starting with <code>daily_</code>; Time Attack = type 002 packs. Ad hearts are rewarded ads watched for a heart; interstitials are not
        tracked on the server.
      </p>
      {error && <p className="issue error">{error}</p>}

      {latest && (
        <>
          <h2>{latestLabel}</h2>
          <div className="tiles">
            <StatTile label="Players" value={fmt(latest.players)} />
            <StatTile
              label="New players"
              value={fmt(latest.new_players)}
              hint="Click to list their emails"
              onClick={() => showNewPlayers({ from: latest.day, to: latest.day })}
            />
            <StatTile label="Returning players" value={fmt(latest.returning_players)} />
            <StatTile label="Plays" value={fmt(latest.plays)} />
            <StatTile label="Win rate" value={pct(ratio(latest.wins, latest.plays))} />
            <StatTile label="Minutes played" value={fmt(latest.play_minutes)} />
            <StatTile label="Daily challenge players" value={fmt(latest.daily_players)} />
            <StatTile label="Daily challenge winners" value={fmt(latest.daily_winners)} hint={`${latest.daily_plays} attempts`} />
            <StatTile label="Time Attack players" value={fmt(latest.ta_players)} />
            <StatTile label="Ad hearts" value={fmt(latest.ad_hearts)} />
            <StatTile label="Purchases" value={fmt(latest.purchases)} hint={`${latest.coins_purchased} coins, ${latest.buyers} buyers`} />
          </div>
        </>
      )}

      {shownList && (
        <section className="card" id="new-players">
          <div className="row wrap">
            <h2>
              New players {shownList.range.from === shownList.range.to ? shownList.range.from : `${shownList.range.from} to ${shownList.range.to}`} ({zoneLabel})
            </h2>
            <button className="small" onClick={() => setNewList(null)}>
              Close
            </button>
          </div>
          <p className="muted small">
            Google sign-in emails of accounts created in this range. Guests are not listed: they have no account or email on the server until they sign
            in. Personal data: each load is recorded in the audit log; do not share or export it beyond what support needs.
          </p>
          {shownList.error && <p className="issue error">{shownList.error}</p>}
          {!shownList.rows && !shownList.error && <p className="muted small">Loading...</p>}
          {shownList.rows && (
            <DataTable
              rows={shownList.rows}
              columns={newPlayerColumns}
              csvName={`new_players_${tz}_${shownList.range.from}_${shownList.range.to}.csv`}
              empty="No new accounts in this range"
            />
          )}
        </section>
      )}

      {data && rows.length > 1 && (
        <>
          <h2>
            {range.from} to {range.to} ({zoneLabel})
          </h2>
          <div className="tiles">
            <StatTile label="Avg players / day" value={fmt(Math.round(totals.avgPlayers * 10) / 10)} />
            <StatTile label="New players" value={fmt(totals.newPlayers)} hint="Click to list their emails" onClick={() => showNewPlayers(range)} />
            <StatTile label="Plays" value={fmt(totals.plays)} />
            <StatTile label="Win rate" value={pct(ratio(totals.wins, totals.plays))} />
            <StatTile label="Minutes played" value={fmt(totals.minutes)} />
            <StatTile label="Daily challenge attempts" value={fmt(totals.dailyPlays)} />
            <StatTile label="Daily clear rate" value={pct(ratio(totals.dailyWinners, totals.dailyPlayers))} hint="Winners / players, summed over days" />
            <StatTile label="Ad hearts" value={fmt(totals.adHearts)} />
            <StatTile label="Ad moves" value={fmt(totals.movesBought)} />
            <StatTile label="Purchases" value={fmt(totals.purchases)} hint={`${totals.coinsBought} coins bought`} />
          </div>

          <section className="card">
            <h2>Players per day</h2>
            <LineSeriesChart
              data={rows}
              x="day"
              series={[
                { key: 'players', label: 'Played' },
                { key: 'new_players', label: 'New' },
                { key: 'returning_players', label: 'Returning' },
              ]}
            />
          </section>
          <div className="grid2">
            <section className="card">
              <h2>Daily challenge</h2>
              <BarSeriesChart
                data={rows}
                x="day"
                series={[
                  { key: 'daily_players', label: 'Players' },
                  { key: 'daily_winners', label: 'Winners' },
                  { key: 'daily_plays', label: 'Attempts' },
                ]}
              />
            </section>
            <section className="card">
              <h2>Players by mode</h2>
              <LineSeriesChart
                data={rows}
                x="day"
                series={[
                  { key: 'classic_players', label: 'Classic' },
                  { key: 'ta_players', label: 'Time Attack' },
                  { key: 'daily_players', label: 'Daily' },
                ]}
              />
            </section>
          </div>
          <div className="grid2">
            <section className="card">
              <h2>Plays per day</h2>
              <BarSeriesChart
                data={rows}
                x="day"
                series={[
                  { key: 'wins', label: 'Won' },
                  { key: 'losses', label: 'Lost' },
                ]}
              />
            </section>
            <section className="card">
              <h2>Ads and purchases</h2>
              <LineSeriesChart
                data={rows}
                x="day"
                series={[
                  { key: 'ad_hearts', label: 'Ad hearts' },
                  { key: 'moves_bought', label: 'Ad moves' },
                  { key: 'purchases', label: 'Purchases' },
                ]}
              />
            </section>
          </div>
        </>
      )}

      {data && (
        <>
          <section className="card">
            <h2>Time of day ({zoneLabel})</h2>
            <p className="muted small">All plays in the range by the hour they finished.</p>
            <BarSeriesChart
              data={data.hours}
              x="hour"
              series={[
                { key: 'plays', label: 'Plays' },
                { key: 'players', label: 'Players' },
              ]}
            />
          </section>

          <section className="card">
            <h2>Retention by sign-up day</h2>
            <p className="muted small">
              Of the players who signed up that day, how many finished an attempt exactly 1, 3, 7 or 30 days later. "-" until that day is over.
            </p>
            <DataTable rows={[...data.retention].reverse()} columns={retentionColumns} csvName={`retention_${tz}_${range.from}_${range.to}.csv`} limit={31} />
          </section>

          <div className="grid2">
            <section className="card">
              <h2>App versions</h2>
              <DataTable rows={data.versions} columns={versionColumns} csvName={`versions_${range.from}_${range.to}.csv`} empty="No plays in this range" />
            </section>
            <section className="card">
              <h2>Economy per day</h2>
              <DataTable
                rows={[...rows].reverse()}
                columns={[
                  { key: 'day', label: 'Day' },
                  { key: 'hints_used', label: 'Hints', numeric: true },
                  { key: 'bombs_used', label: 'Bombs', numeric: true },
                  { key: 'coins_spent', label: 'Coins spent', numeric: true },
                  { key: 'coins_purchased', label: 'Coins bought', numeric: true },
                  { key: 'buyers', label: 'Buyers', numeric: true },
                ]}
                limit={31}
              />
            </section>
          </div>

          <details className="card" open={rows.length <= 7}>
            <summary>All numbers per day</summary>
            <DataTable rows={[...rows].reverse()} columns={dayColumns} csvName={`daily_stats_${tz}_${range.from}_${range.to}.csv`} />
          </details>
        </>
      )}
    </>
  );
}
