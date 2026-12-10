// Daily Challenge rules shared by the dashboard, the CLI and the tests
// (tapout_app/DAILY_CHALLENGE.md; server: 20261129120000_daily_challenge.sql).
//
// - Daily packs have keys starting with "daily_" and are stored at
//   level-packs/daily/<key>/<key>-v<version>.tar.
// - Levels follow the weekly tier order: id 1 is a Monday (Easy), 2-4 Medium
//   (Tue-Thu), 5-6 Hard (Fri-Sat), 7 Nightmare (Sun), then again from 8.
// - A run plays one level per UTC day: level(D) = start_level + (D - start_date),
//   and expires after the pack's last level. start_date's weekday must match
//   start_level's place in the weekly order.

export const DAILY_KEY_RE = /^daily_[a-z0-9_]{1,34}$/;
export const DAILY_KEY_PREFIX = 'daily_';
export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** Tier (1 Easy .. 4 Nightmare) by weekday, Monday first. */
export const WEEKLY_TIERS = [1, 2, 2, 2, 3, 3, 4] as const;
const DAY_MS = 86_400_000;

export function dailyObjectPath(key: string, version: number): string {
  return `daily/${key}/${key}-v${version}.tar`;
}

/** Weekday (0 Monday .. 6 Sunday) that level [id] is written for. */
export function weekdayOfLevel(id: number): number {
  return (id - 1) % 7;
}

/** The tier level [id] must have in the weekly order. */
export function tierOfLevel(id: number): number {
  return WEEKLY_TIERS[weekdayOfLevel(id)];
}

/** The tiers of levels 1..n in the weekly order. */
export function weeklyTiers(n: number): number[] {
  return Array.from({ length: n }, (_, i) => tierOfLevel(i + 1));
}

/** Weekday (0 Monday .. 6 Sunday) of a YYYY-MM-DD date (UTC). */
export function weekdayOfDate(iso: string): number {
  return (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;
}

export function addDays(iso: string, days: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from [a] to [b] (both YYYY-MM-DD). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
}

export function utcToday(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** The first date on or after [from] that fits start level [level]'s weekday. */
export function nextStartDate(level: number, from: string): string {
  const shift = (weekdayOfLevel(level) - weekdayOfDate(from) + 7) % 7;
  return addDays(from, shift);
}

/** Problems with a pack's tiers (by id) against the weekly order; empty when fine. */
export function checkWeeklyOrder(levels: { id: number; tier: number }[]): string[] {
  const problems: string[] = [];
  const sorted = [...levels].sort((a, b) => a.id - b.id);
  sorted.forEach((l, i) => {
    if (l.id !== i + 1) problems.push(`daily packs need ids 1..${sorted.length} with no gaps; found id ${l.id} at position ${i + 1}`);
  });
  if (problems.length) return problems.slice(0, 1);
  const names = ['', 'Easy', 'Medium', 'Hard', 'Nightmare'];
  for (const l of sorted) {
    const want = tierOfLevel(l.id);
    if (l.tier !== want) {
      problems.push(`level ${l.id} is ${names[l.tier] ?? l.tier} but the weekly order needs ${names[want]} (a ${WEEKDAYS[weekdayOfLevel(l.id)]} level)`);
    }
  }
  return problems;
}

/** A level count that ends on a Sunday (whole weeks) reads better; not required. */
export function endsOnWholeWeek(levelCount: number): boolean {
  return levelCount % 7 === 0;
}

// --- Schedule -------------------------------------------------------------------

export interface DailyRun {
  id: number;
  pack_key: string;
  start_date: string;
  start_level: number;
  ended_on: string | null;
}

export interface DailyPause {
  from_day: string;
  to_day: string | null;
}

/** Last day a run can play, from its pack's level count. */
export function runLastDay(run: Pick<DailyRun, 'start_date' | 'start_level'>, levelCount: number): string {
  return addDays(run.start_date, levelCount - run.start_level);
}

export function isPaused(pauses: DailyPause[], day: string): boolean {
  return pauses.some((p) => p.from_day <= day && (p.to_day === null || day < p.to_day));
}

export type RunState = 'scheduled' | 'running' | 'expired' | 'stopped';

export function runState(run: DailyRun, levelCount: number, today: string): RunState {
  if (run.ended_on !== null && run.ended_on <= today) return 'stopped';
  if (today < run.start_date) return 'scheduled';
  if (today > runLastDay(run, levelCount)) return 'expired';
  return 'running';
}

export interface DayChallenge {
  run: DailyRun;
  level: number;
  tier: number;
}

/**
 * The challenge on [day], or null when there is none (no run covers it, the
 * run expired, or the daily was paused that day).
 */
export function challengeOn(
  day: string,
  runs: DailyRun[],
  pauses: DailyPause[],
  levelCounts: Record<string, number>,
): DayChallenge | null {
  if (isPaused(pauses, day)) return null;
  for (const run of runs) {
    const count = levelCounts[run.pack_key];
    if (count === undefined) continue;
    if (day < run.start_date) continue;
    if (run.ended_on !== null && day >= run.ended_on) continue;
    const level = run.start_level + daysBetween(run.start_date, day);
    if (level > count) continue;
    return { run, level, tier: tierOfLevel(level) };
  }
  return null;
}
