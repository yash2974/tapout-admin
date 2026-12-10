import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { addUser, asUser, freshDb, levelPacksSql } from './harness';
import { weeklyTiers } from '../../src/lib/daily';

const ADMIN = '00000000-0000-0000-0000-0000000000a1';
const PLAYER = '00000000-0000-0000-0000-0000000000b2';
const admin = { uid: ADMIN, email: 'admin@example.test', source: 'dashboard' };
const player = { uid: PLAYER, email: 'player@example.test' };
const anon = { uid: null };
const SHA1 = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);

const iso = (d: Date) => d.toISOString().slice(0, 10);
const todayUtc = () => {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
};
/** The first day on or after today whose weekday (Mon 0 .. Sun 6) is [wd]. */
const nextWeekday = (wd: number, from = todayUtc()) => {
  const d = new Date(from);
  while ((d.getUTCDay() + 6) % 7 !== wd) d.setUTCDate(d.getUTCDate() + 1);
  return iso(d);
};

const publishSql = `SELECT public.admin_publish_daily_pack($1, $2, $3, $4, $5, $6, $7, $8, $9) AS row`;
const publishArgs = (key: string, version: number, sha: string, tiers: number[]) => [
  key, `Daily ${key}`, version, 9, `daily/${key}/${key}-v${version}.tar`, sha, 4321, tiers.length, tiers,
];

describe.skipIf(!levelPacksSql())('daily challenge migration', () => {
  let db: PGlite;

  beforeAll(async () => {
    ({ db } = await freshDb({ withLevelPacks: true }));
    await addUser(db, ADMIN, admin.email);
    await addUser(db, PLAYER, player.email);
    await db.query(`INSERT INTO public.admins (account_id) SELECT id FROM auth.users WHERE email = $1`, [admin.email]);
  });

  it('players cannot publish, schedule or pause', async () => {
    await expect(asUser(db, player, publishSql, publishArgs('daily_a', 1, SHA1, weeklyTiers(14)))).rejects.toThrow(/admin only/);
    await expect(asUser(db, player, `SELECT public.admin_start_daily_run('daily_a', current_date, 1)`)).rejects.toThrow(/admin only/);
    await expect(asUser(db, player, `SELECT public.admin_set_daily_paused(true)`)).rejects.toThrow(/admin only/);
    await expect(asUser(db, anon, `SELECT public.admin_stop_daily_run()`)).rejects.toThrow(/permission denied/);
    expect(await asUser(db, player, `SELECT * FROM public.daily_packs`)).toEqual([]);
  });

  it('refuses a pack out of weekly order, a bad key or a bad path', async () => {
    const tiers = weeklyTiers(14);
    tiers[9] = 4; // id 10 is a Wednesday (Medium)
    await expect(asUser(db, admin, publishSql, publishArgs('daily_a', 1, SHA1, tiers))).rejects.toThrow(/level 10 is tier 4/);
    await expect(asUser(db, admin, publishSql, publishArgs('dailya', 1, SHA1, weeklyTiers(7)))).rejects.toThrow(/start with daily_/);
    await expect(
      asUser(db, admin, publishSql, ['daily_a', 'x', 1, 9, 'daily_a/daily_a-v1.tar', SHA1, 1, 7, weeklyTiers(7)]),
    ).rejects.toThrow(/file_path/);
  });

  it('level_packs keys may not start with daily_', async () => {
    await expect(
      asUser(db, admin, `SELECT public.admin_publish_pack($1, 'x', 1, 1, 100, $2, $3, 1, 1, '{}')`, [
        'daily_x', 'daily_x/daily_x-v1.tar', SHA1,
      ]),
    ).rejects.toThrow(/level_packs_not_daily_key/);
  });

  it('publishes, audits, and only lets a pack grow', async () => {
    const [{ row }] = await asUser<{ row: Record<string, unknown> }>(db, admin, publishSql, publishArgs('daily_a', 1, SHA1, weeklyTiers(14)));
    expect(row).toMatchObject({ key: 'daily_a', version: 1, level_count: 14 });
    await expect(asUser(db, admin, publishSql, publishArgs('daily_a', 2, SHA2, weeklyTiers(7)))).rejects.toThrow(/only grows/);
    await expect(asUser(db, admin, publishSql, publishArgs('daily_a', 1, SHA2, weeklyTiers(14)))).rejects.toThrow(/bump the version/);
    const audit = await asUser(db, admin, `SELECT action, pack_key FROM public.admin_audit_log WHERE action LIKE 'daily%'`);
    expect(audit).toEqual([{ action: 'daily_publish', pack_key: 'daily_a' }]);
  });

  it('a run must start today or later, inside the pack, on the matching weekday', async () => {
    await expect(asUser(db, admin, `SELECT public.admin_start_daily_run('daily_a', current_date - 1, 1)`)).rejects.toThrow(/today/);
    await expect(asUser(db, admin, `SELECT public.admin_start_daily_run('daily_a', $1::date, 15)`, [nextWeekday(0)])).rejects.toThrow(
      /start level must be 1..14/,
    );
    // Level 3 is a Wednesday level; a Monday does not fit.
    await expect(asUser(db, admin, `SELECT public.admin_start_daily_run('daily_a', $1::date, 3)`, [nextWeekday(0)])).rejects.toThrow(
      /level 3 is a Wednesday level \(Medium\)/,
    );
    await expect(asUser(db, admin, `SELECT public.admin_start_daily_run('nope', $1::date, 1)`, [nextWeekday(0)])).rejects.toThrow(
      /no daily pack/,
    );
  });

  it('only one run is open: a new one ends or replaces it', async () => {
    const sat = nextWeekday(5); // level 13 (id 13 = 2nd Saturday) fits a Saturday
    await asUser(db, admin, `SELECT public.admin_start_daily_run('daily_a', $1::date, 6)`, [sat]);
    await asUser(db, admin, `SELECT public.admin_start_daily_run('daily_a', $1::date, 13)`, [sat]);
    // The first had not started before the second: it was dropped.
    const runs = await asUser(db, admin, `SELECT start_level, ended_on FROM public.daily_runs ORDER BY id`);
    expect(runs).toEqual([{ start_level: 13, ended_on: null }]);
  });

  it('daily_schedule() is readable by anyone and lists runs, pauses and packs', async () => {
    const [{ s }] = await asUser<{ s: Record<string, unknown> }>(db, anon, `SELECT public.daily_schedule() AS s`);
    expect(s.paused).toBe(false);
    expect((s.runs as unknown[]).length).toBe(1);
    expect(s.packs).toEqual([
      expect.objectContaining({ key: 'daily_a', version: 1, level_count: 14, file_path: 'daily/daily_a/daily_a-v1.tar' }),
    ]);
    expect(typeof s.server_now).toBe('number');
    expect(s.today).toBe(iso(todayUtc()));
  });

  it('pause and resume on the same day leave no pause behind', async () => {
    expect(await asUser(db, admin, `SELECT public.admin_set_daily_paused(true) AS p`)).toEqual([{ p: true }]);
    const [{ s }] = await asUser<{ s: { paused: boolean; pauses: unknown[] } }>(db, player, `SELECT public.daily_schedule() AS s`);
    expect(s.paused).toBe(true);
    expect(s.pauses).toEqual([{ from_day: iso(todayUtc()), to_day: null }]);
    await asUser(db, admin, `SELECT public.admin_set_daily_paused(false)`);
    expect(await asUser(db, admin, `SELECT * FROM public.daily_pauses`)).toEqual([]);
  });

  it('a pause from an earlier day is closed on resume', async () => {
    await db.query(`INSERT INTO public.daily_pauses (from_day) VALUES (current_date - 3)`);
    await asUser(db, admin, `SELECT public.admin_set_daily_paused(false)`);
    const rows = await asUser<{ from_day: string; to_day: string }>(db, admin, `SELECT from_day::text, to_day::text FROM public.daily_pauses`);
    expect(rows).toHaveLength(1);
    expect(rows[0].to_day).toBe(iso(todayUtc()));
  });

  it('stop drops a run that has not started; a pack in use cannot be deleted', async () => {
    await expect(asUser(db, admin, `DELETE FROM public.daily_packs WHERE key = 'daily_a'`)).rejects.toThrow(/foreign key/);
    const [{ r }] = await asUser<{ r: Record<string, unknown> }>(db, admin, `SELECT public.admin_stop_daily_run() AS r`);
    // It starts today or later, so it is deleted rather than ended.
    expect(r).toMatchObject({ deleted: true, start_level: 13 });
    expect(await asUser(db, admin, `SELECT public.admin_stop_daily_run() AS r`)).toEqual([{ r: null }]);
    await asUser(db, admin, `DELETE FROM public.daily_packs WHERE key = 'daily_a'`);
    const audit = await asUser(db, admin, `SELECT action FROM public.admin_audit_log WHERE action = 'daily_delete'`);
    expect(audit).toEqual([{ action: 'daily_delete' }]);
  });
});
