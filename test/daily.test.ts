import { describe, expect, it } from 'vitest';
import { gzip } from '../src/lib/bytes';
import {
  challengeOn,
  checkWeeklyOrder,
  nextStartDate,
  runLastDay,
  runState,
  tierOfLevel,
  weekdayOfDate,
  weeklyTiers,
  type DailyRun,
} from '../src/lib/daily';
import { planDailyPublish, type DailyPackRow } from '../src/lib/api';
import { buildAndValidatePack, validateMeta, type PackMeta } from '../src/lib/pack';
import type { TarFile } from '../src/lib/tar';

const enc = new TextEncoder();
const level = { XSize: 4, YSize: 4, Arrows: [{ Points: [0, 3] }] };

async function dailyFolder(tiers: number[]): Promise<TarFile[]> {
  const index = tiers.map((t, i) => ({ id: i + 1, name: `d${i + 1}`, difficulty: t }));
  const files: TarFile[] = [{ name: 'export/index.json', data: enc.encode(JSON.stringify(index)) }];
  const gz = await gzip(enc.encode(JSON.stringify(level)));
  for (let i = 1; i <= tiers.length; i++) files.push({ name: `export/${i}.json.gz`, data: gz });
  return files;
}

const meta: PackMeta = { key: 'daily_test', title: 'Daily', version: 1, minAppVersion: 9 };
const run = (over: Partial<DailyRun> = {}): DailyRun => ({ id: 1, pack_key: 'daily_a', start_date: '2026-11-30', start_level: 1, ended_on: null, ...over });

describe('weekly order', () => {
  it('Mon Easy, Tue-Thu Medium, Fri-Sat Hard, Sun Nightmare from id 1', () => {
    expect(weeklyTiers(8)).toEqual([1, 2, 2, 2, 3, 3, 4, 1]);
    expect(tierOfLevel(500)).toBe(2); // 500 = 71 weeks + 3: a Wednesday
    const counts = [0, 0, 0, 0, 0];
    for (const t of weeklyTiers(500)) counts[t]++;
    expect(counts.slice(1)).toEqual([72, 215, 142, 71]);
  });

  it('reports levels out of order and gaps', () => {
    expect(checkWeeklyOrder(weeklyTiers(14).map((tier, i) => ({ id: i + 1, tier })))).toEqual([]);
    const bad = weeklyTiers(7).map((tier, i) => ({ id: i + 1, tier }));
    bad[6].tier = 3;
    expect(checkWeeklyOrder(bad)).toEqual(['level 7 is Hard but the weekly order needs Nightmare (a Sunday level)']);
    expect(checkWeeklyOrder([{ id: 2, tier: 2 }])[0]).toMatch(/no gaps/);
  });
});

describe('dates', () => {
  it('weekdays and the first fitting start date', () => {
    expect(weekdayOfDate('2026-11-30')).toBe(0); // Monday
    expect(weekdayOfDate('2026-11-29')).toBe(6); // Sunday
    expect(nextStartDate(1, '2026-11-29')).toBe('2026-11-30');
    expect(nextStartDate(20, '2026-11-29')).toBe('2026-12-05'); // level 20 is a Saturday level
    expect(nextStartDate(7, '2026-11-29')).toBe('2026-11-29');
  });
});

describe('schedule', () => {
  const counts = { daily_a: 500 };

  it('one level per day from the start level; off after the last', () => {
    const r = run({ start_level: 20, start_date: '2026-12-05' });
    expect(challengeOn('2026-12-04', [r], [], counts)).toBeNull();
    expect(challengeOn('2026-12-05', [r], [], counts)).toMatchObject({ level: 20, tier: 3 });
    expect(challengeOn('2026-12-07', [r], [], counts)).toMatchObject({ level: 22, tier: 1 }); // Monday
    const last = runLastDay(r, 500);
    expect(last).toBe('2028-03-29'); // 481 days: levels 20..500
    expect(challengeOn(last, [r], [], counts)).toMatchObject({ level: 500 });
    expect(challengeOn('2028-03-30', [r], [], counts)).toBeNull();
    expect(runState(r, 500, '2028-03-30')).toBe('expired');
    expect(runState(r, 500, '2026-12-01')).toBe('scheduled');
    expect(runState(r, 500, '2027-01-01')).toBe('running');
  });

  it('pauses and stopped runs have no challenge; the run carries on by date', () => {
    const r = run();
    const pauses = [{ from_day: '2026-12-02', to_day: '2026-12-04' }];
    expect(challengeOn('2026-12-01', [r], pauses, counts)).toMatchObject({ level: 2 });
    expect(challengeOn('2026-12-02', [r], pauses, counts)).toBeNull();
    expect(challengeOn('2026-12-03', [r], pauses, counts)).toBeNull();
    expect(challengeOn('2026-12-04', [r], pauses, counts)).toMatchObject({ level: 5 });
    const stopped = run({ ended_on: '2026-12-10' });
    expect(challengeOn('2026-12-09', [stopped], [], counts)).toMatchObject({ level: 10 });
    expect(challengeOn('2026-12-10', [stopped], [], counts)).toBeNull();
    expect(runState(stopped, 500, '2026-12-10')).toBe('stopped');
  });

  it('the same pack again after it expired is a new run', () => {
    const first = run({ ended_on: '2028-05-01' });
    const again = run({ id: 2, start_date: '2028-05-01', start_level: 1 });
    expect(challengeOn('2028-05-01', [first, again], [], counts)).toMatchObject({ run: { id: 2 }, level: 1 });
  });
});

describe('daily pack validation', () => {
  it('keys: daily packs need daily_, level packs may not use it', () => {
    expect(validateMeta(meta, { daily: true })).toEqual([]);
    expect(validateMeta({ ...meta, key: 'test' }, { daily: true })[0].message).toMatch(/start with daily_/);
    expect(validateMeta({ ...meta, key: 'daily_x' })[0].message).toMatch(/kept for Daily Challenge/);
  });

  it('accepts the weekly order and stores under daily/', async () => {
    const r = await buildAndValidatePack({ kind: 'folder', files: await dailyFolder(weeklyTiers(14)) }, meta, { daily: true });
    expect(r.issues.filter((i) => i.level === 'error')).toEqual([]);
    expect(r.objectPath).toBe('daily/daily_test/daily_test-v1.tar');
  });

  it('refuses levels out of the weekly order', async () => {
    const tiers = weeklyTiers(7);
    tiers[0] = 2;
    const r = await buildAndValidatePack({ kind: 'folder', files: await dailyFolder(tiers) }, meta, { daily: true });
    expect(r.ok).toBe(false);
    expect(r.issues.map((i) => i.message)).toContain('level 1 is Medium but the weekly order needs Easy (a Monday level)');
  });

  it('a new version may only add levels', async () => {
    const r = await buildAndValidatePack({ kind: 'folder', files: await dailyFolder(weeklyTiers(7)) }, { ...meta, version: 2 }, { daily: true });
    const existing = { key: 'daily_test', version: 1, sha256: 'x', level_count: 14, level_type: '001' } as DailyPackRow;
    expect(planDailyPublish(existing, r)).toMatchObject({ kind: 'reject', reason: expect.stringMatching(/only grows/) });
    expect(planDailyPublish({ ...existing, level_count: 7 }, r)).toMatchObject({ kind: 'update', fromVersion: 1 });
    expect(planDailyPublish(null, r)).toEqual({ kind: 'create' });
  });
});
