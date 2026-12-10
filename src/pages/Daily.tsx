import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../auth';
import { ConfirmDialog, type PendingAction } from '../components/ConfirmDialog';
import { LevelTypeBadge } from '../components/LevelTypeBadge';
import { deleteDailyPack, listDaily, setDailyPaused, startDailyRun, stopDailyRun, type DailyState } from '../lib/api';
import { formatBytes } from '../lib/bytes';
import {
  WEEKDAYS,
  addDays,
  challengeOn,
  isPaused,
  nextStartDate,
  runLastDay,
  runState,
  tierOfLevel,
  utcToday,
  weekdayOfDate,
  weekdayOfLevel,
} from '../lib/daily';
import { when } from '../format';

const TIERS = ['', 'Easy', 'Medium', 'Hard', 'Nightmare'];

/**
 * The Daily Challenge (DAILY_CHALLENGE.md): which daily pack is running, the
 * kill switch, starting a run (pack + start level + start date), and the
 * daily packs. Days are UTC.
 */
export function DailyPage() {
  const { client } = useAuth();
  const [state, setState] = useState<DailyState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const today = utcToday();
  const [form, setForm] = useState({ pack: '', level: '1', date: '' });

  const load = useCallback(() => {
    listDaily(client).then(setState, (e: Error) => setError(e.message));
  }, [client]);
  useEffect(load, [load]);

  const counts = useMemo(() => Object.fromEntries((state?.packs ?? []).map((p) => [p.key, p.level_count])), [state]);
  const current = state ? challengeOn(today, state.runs, state.pauses, counts) : null;
  const paused = state ? state.pauses.some((p) => p.to_day === null) || isPaused(state.pauses, today) : false;
  const open = state?.runs.find((r) => r.ended_on === null) ?? null;

  const pack = state?.packs.find((p) => p.key === form.pack) ?? null;
  const level = Number(form.level);
  const levelOk = pack !== null && Number.isInteger(level) && level >= 1 && level <= pack.level_count;
  const date = form.date || (levelOk ? nextStartDate(level, today) : '');
  const dateOk = levelOk && date >= today && weekdayOfDate(date) === weekdayOfLevel(level);
  const lastDay = levelOk && date ? runLastDay({ start_date: date, start_level: level }, pack!.level_count) : null;

  const start = () =>
    setPending({
      action: 'enable',
      packKey: form.pack,
      title: `Start ${form.pack} at level ${level} on ${date}?`,
      body: (
        <ul>
          <li>
            Plays levels {level}-{pack!.level_count}, one a day from {date} (UTC) to {lastDay}, then turns off on its own.
          </li>
          <li>
            {open
              ? open.start_date >= date
                ? `The run of ${open.pack_key} that starts ${open.start_date} is replaced.`
                : `The current run of ${open.pack_key} ends on ${date}.`
              : 'No other run is open.'}
          </li>
          {paused && <li>The daily is PAUSED: nothing plays until you resume it.</li>}
        </ul>
      ),
      run: async () => {
        await startDailyRun(client, form.pack, date, level);
        setForm({ pack: '', level: '1', date: '' });
        load();
      },
    });

  const stop = () =>
    setPending({
      action: 'disable',
      packKey: open!.pack_key,
      title: `Stop the run of ${open!.pack_key}?`,
      body: <p>From today ({today}, UTC) there is no Daily Challenge until you start a new run. To turn it off for a while, pause instead.</p>,
      run: async () => {
        await stopDailyRun(client);
        load();
      },
    });

  const togglePause = () =>
    setPending({
      action: paused ? 'enable' : 'disable',
      packKey: 'daily',
      title: paused ? 'Resume the Daily Challenge?' : 'Pause the Daily Challenge?',
      body: paused ? (
        <p>Players get today&apos;s level again at their next sync. The run carries on by date: levels of the paused days are skipped.</p>
      ) : (
        <p>From today ({today}, UTC) the daily is off for every player, at their next sync. Paused days do not break streaks.</p>
      ),
      run: async () => {
        await setDailyPaused(client, !paused);
        load();
      },
    });

  const remove = (key: string) =>
    setPending({
      action: 'delete',
      packKey: key,
      title: `Delete daily pack ${key}?`,
      body: <p>Only a pack no run has used can be deleted. Its bundle files are removed too.</p>,
      run: async () => {
        await deleteDailyPack(client, key);
        load();
      },
    });

  return (
    <>
      <div className="row between">
        <h1>Daily Challenge</h1>
        <Link to="/daily/upload" className="button primary">
          Upload daily pack
        </Link>
      </div>
      <p className="muted">
        One level a day for every player, from the one active daily pack. Days change at 00:00 UTC; today is <strong>{today}</strong> (
        {WEEKDAYS[weekdayOfDate(today)]}).
      </p>
      {error && <p className="issue error">{error}</p>}
      {state === null && !error && <p className="muted">Loading...</p>}

      {state && (
        <>
          <section className="card stack">
            <h2>Today</h2>
            <dl className="kv">
              <dt>Status</dt>
              <dd>
                {paused ? (
                  <span className="badge bad">PAUSED</span>
                ) : current ? (
                  <span className="badge ok">ON</span>
                ) : (
                  <span className="badge">OFF</span>
                )}{' '}
                <button className={`switch ${paused ? 'off' : 'on'}`} onClick={togglePause}>
                  {paused ? 'Resume' : 'Pause'}
                </button>
              </dd>
              <dt>Today&apos;s level</dt>
              <dd>
                {current
                  ? `${current.run.pack_key} level ${current.level} (${TIERS[current.tier]})`
                  : paused
                    ? 'none (paused)'
                    : 'none (no run covers today, or it expired)'}
              </dd>
              <dt>Open run</dt>
              <dd>
                {open ? (
                  <>
                    {open.pack_key} from level {open.start_level} on {open.start_date}, last day {runLastDay(open, counts[open.pack_key] ?? 0)} (
                    {runState(open, counts[open.pack_key] ?? 0, today)}){' '}
                    <button className="link" onClick={stop}>
                      Stop
                    </button>
                  </>
                ) : (
                  'none'
                )}
              </dd>
            </dl>
          </section>

          <section className="card stack">
            <h2>Start a run</h2>
            <p className="muted small">
              Pick the pack and the level to start from. The start date must fall on that level&apos;s weekday (level 1 is a Monday), so Mondays
              stay Easy and Sundays Nightmare; the first fitting date is filled in. Running a pack again after it expired is just a new run. A new
              run ends the open one on its start date: only one pack is active.
            </p>
            <div className="grid3">
              <label className="field">
                Daily pack
                <select value={form.pack} onChange={(e) => setForm({ ...form, pack: e.target.value, date: '' })}>
                  <option value="">-</option>
                  {state.packs.map((p) => (
                    <option key={p.key} value={p.key}>
                      {p.key} ({p.level_count} levels)
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Start level
                <input inputMode="numeric" value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value, date: '' })} />
              </label>
              <label className="field">
                Start date (UTC)
                <input type="date" min={today} value={date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
              </label>
            </div>
            {pack && levelOk && (
              <p className="muted small">
                Level {level} is a {WEEKDAYS[weekdayOfLevel(level)]} {TIERS[tierOfLevel(level)]} level.{' '}
                {dateOk
                  ? `Plays ${pack.level_count - level + 1} days, ${date} to ${lastDay}.`
                  : `Pick a ${WEEKDAYS[weekdayOfLevel(level)]} on or after ${today}, e.g. ${nextStartDate(level, today)} or ${addDays(nextStartDate(level, today), 7)}.`}
              </p>
            )}
            {pack && !levelOk && <p className="issue error">Start level must be 1-{pack.level_count}.</p>}
            <div className="row">
              <button className="primary" disabled={!dateOk} onClick={start}>
                Start run
              </button>
            </div>
          </section>

          <section className="card stack">
            <h2>Runs</h2>
            <div className="scroll-x">
              <table>
                <thead>
                  <tr>
                    <th>Pack</th>
                    <th className="num">Start level</th>
                    <th>Start</th>
                    <th>Last day</th>
                    <th>Ended</th>
                    <th>State</th>
                  </tr>
                </thead>
                <tbody>
                  {state.runs.length === 0 && (
                    <tr>
                      <td colSpan={6} className="muted">
                        No runs yet.
                      </td>
                    </tr>
                  )}
                  {state.runs.map((r) => (
                    <tr key={r.id}>
                      <td>
                        <code>{r.pack_key}</code>
                      </td>
                      <td className="num">{r.start_level}</td>
                      <td>{r.start_date}</td>
                      <td>{runLastDay(r, counts[r.pack_key] ?? 0)}</td>
                      <td>{r.ended_on ?? '-'}</td>
                      <td>{runState(r, counts[r.pack_key] ?? 0, today)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {state.pauses.length > 0 && (
              <p className="muted small">
                Pauses: {state.pauses.map((p) => `${p.from_day} to ${p.to_day ?? 'now'}`).join('; ')}
              </p>
            )}
          </section>

          <section className="card stack">
            <h2>Daily packs</h2>
            <div className="scroll-x">
              <table>
                <thead>
                  <tr>
                    <th>Key</th>
                    <th>Title</th>
                    <th>Type</th>
                    <th className="num">Version</th>
                    <th className="num">Min app build</th>
                    <th className="num">Levels</th>
                    <th className="num">Size</th>
                    <th>Updated</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {state.packs.length === 0 && (
                    <tr>
                      <td colSpan={9} className="muted">
                        No daily packs yet. <Link to="/daily/upload">Upload one</Link>.
                      </td>
                    </tr>
                  )}
                  {state.packs.map((p) => (
                    <tr key={p.key}>
                      <td>
                        <code>{p.key}</code>
                      </td>
                      <td>{p.title}</td>
                      <td>
                        <LevelTypeBadge type={p.level_type} />
                      </td>
                      <td className="num">{p.version}</td>
                      <td className="num">{p.min_app_version}</td>
                      <td className="num">{p.level_count}</td>
                      <td className="num">{formatBytes(p.size_bytes)}</td>
                      <td>{when(p.updated_at)}</td>
                      <td>
                        {!state.runs.some((r) => r.pack_key === p.key) && (
                          <button className="link" onClick={() => remove(p.key)}>
                            Delete
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
      <ConfirmDialog pending={pending} onClose={() => setPending(null)} />
    </>
  );
}
