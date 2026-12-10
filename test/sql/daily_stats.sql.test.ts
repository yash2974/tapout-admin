import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { addUser, asUser, freshDb, levelPacksSql } from './harness';

// Migration 20261210120000_admin_daily_stats.sql (TapOut repo).
const ADMIN = '00000000-0000-0000-0000-0000000000a1';
const P1 = '00000000-0000-0000-0000-0000000000b1';
const P2 = '00000000-0000-0000-0000-0000000000b2';
const DEV1 = '00000000-0000-0000-0000-0000000000d1';
const DEV2 = '00000000-0000-0000-0000-0000000000d2';
const admin = { uid: ADMIN, email: 'admin@example.test' };
const player = { uid: P1, email: 'p1@example.test' };
const anon = { uid: null };

let n = 0;
const uuid = () => `00000000-0000-0000-0001-${String(++n).padStart(12, '0')}`;

async function play(db: PGlite, account: string, device: string, pack: string, result: 'won' | 'lost', endedAt: string, version = '0.1.3+12') {
  await db.query(
    `INSERT INTO public.play_events (id, account_id, device_id, pack, level_id, result, taps, max_moves,
       hints_used, arrows_left, started_at, ended_at, duration_ms, app_version)
     VALUES ($1, $2, $3, $4, 1, $5, 10, 20, 1, 0, $6::timestamptz - interval '1 minute', $6::timestamptz, 60000, $7)`,
    [uuid(), account, device, pack, result, endedAt, version],
  );
}

describe.skipIf(!levelPacksSql())('admin daily stats', () => {
  let db: PGlite;

  beforeAll(async () => {
    ({ db } = await freshDb({ withLevelPacks: true }));
    await addUser(db, ADMIN, admin.email);
    await addUser(db, P1, player.email);
    await addUser(db, P2, 'p2@example.test');
    await db.query(`INSERT INTO public.admins (account_id) VALUES ($1)`, [ADMIN]);
    // P1 joined 2026-12-01 10:00 UTC; P2 joined 2026-12-01 20:00 UTC (= 2026-12-02 01:30 IST).
    await db.query(`UPDATE public.profiles SET created_at = '2026-12-01T10:00:00Z' WHERE account_id = $1`, [P1]);
    await db.query(`UPDATE public.profiles SET created_at = '2026-12-01T20:00:00Z' WHERE account_id = $1`, [P2]);
    await db.query(`UPDATE public.profiles SET created_at = '2026-11-01T00:00:00Z' WHERE account_id = $1`, [ADMIN]);
    await db.query(`INSERT INTO public.devices (device_id, account_id) VALUES ($1, $2), ($3, $4)`, [DEV1, P1, DEV2, P2]);
    await db.query(
      `INSERT INTO public.level_packs (key, title, version, file_path, sha256, size_bytes, level_count, level_type, min_app_version)
       VALUES ('time_attack', 'Time Attack', 1, 'time_attack/time_attack-v1.tar', $1, 1, 1, '002', 8)`,
      ['a'.repeat(64)],
    );
    await play(db, P1, DEV1, 'rect', 'won', '2026-12-01T12:00:00Z');
    await play(db, P1, DEV1, 'rect', 'lost', '2026-12-02T12:00:00Z');
    await play(db, P1, DEV1, 'daily_main', 'won', '2026-12-02T13:00:00Z');
    await play(db, P2, DEV2, 'time_attack', 'lost', '2026-12-01T21:00:00Z', '0.1.2+9'); // 02:30 IST on Dec 2
    await play(db, P2, DEV2, 'daily_main', 'lost', '2026-12-02T14:00:00Z', '0.1.2+9');
    await db.query(
      `INSERT INTO public.heart_credits (id, account_id, earned_at) VALUES ($1, $2, '2026-12-02T09:00:00Z')`,
      [uuid(), P1],
    );
  });

  it('is admin only', async () => {
    await expect(asUser(db, player, `SELECT * FROM public.admin_stats_days('2026-12-01', '2026-12-02', 'UTC')`)).rejects.toThrow(/admin only/);
    await expect(asUser(db, anon, `SELECT * FROM public.admin_stats_hours('2026-12-01', '2026-12-02', 'UTC')`)).rejects.toThrow(/permission denied/);
    await expect(asUser(db, admin, `SELECT * FROM public.admin_stats_days('2026-12-01', '2026-12-02', 'Europe/Paris')`)).rejects.toThrow(/UTC or Asia\/Kolkata/);
  });

  it('buckets days in UTC', async () => {
    const rows = await asUser<Record<string, unknown>>(db, admin, `SELECT * FROM public.admin_stats_days('2026-12-01', '2026-12-02', 'UTC')`);
    expect(rows.map((r) => [String(r.day).slice(0, 10), r.players, r.new_players, r.returning_players, r.plays])).toEqual([
      // Dec 1: P1 won rect, P2 lost TA; both new that day
      [expect.any(String), 2, 2, 0, 2],
      // Dec 2: P1 (rect + daily), P2 (daily); both returning
      [expect.any(String), 2, 0, 2, 3],
    ]);
    expect(rows[0]).toMatchObject({ classic_players: 1, ta_players: 1, daily_players: 0, wins: 1, losses: 1, play_minutes: 2 });
    expect(rows[1]).toMatchObject({ daily_players: 2, daily_plays: 2, daily_winners: 1, ad_hearts: 1, hints_used: 3 });
  });

  it('buckets days in IST', async () => {
    const rows = await asUser<Record<string, unknown>>(db, admin, `SELECT * FROM public.admin_stats_days('2026-12-01', '2026-12-02', 'Asia/Kolkata')`);
    // P2 joined and played the TA level after midnight IST, so both move to Dec 2.
    expect(rows[0]).toMatchObject({ players: 1, new_players: 1, plays: 1, ta_players: 0 });
    expect(rows[1]).toMatchObject({ players: 2, new_players: 1, returning_players: 1, plays: 4, ta_players: 1 });
  });

  it('retention, hours and versions', async () => {
    const ret = await asUser<Record<string, unknown>>(db, admin, `SELECT * FROM public.admin_stats_retention('2026-12-01', '2026-12-01', 'UTC')`);
    expect(ret[0]).toMatchObject({ new_players: 2, d1: 2, d3: 0, d7: 0 });
    const hours = await asUser<{ hour: number; plays: number }>(db, admin, `SELECT * FROM public.admin_stats_hours('2026-12-01', '2026-12-02', 'Asia/Kolkata')`);
    expect(hours).toHaveLength(24);
    expect(hours.find((h) => h.hour === 17)?.plays).toBe(2); // 12:00 UTC on both days = 17:30 IST
    expect(hours.find((h) => h.hour === 2)?.plays).toBe(1); // P2's TA play, 21:00 UTC = 02:30 IST
    const versions = await asUser<{ app_version: string; players: number; plays: number }>(
      db, admin, `SELECT * FROM public.admin_stats_versions('2026-12-01', '2026-12-02', 'UTC')`,
    );
    expect(versions.map((v) => [v.app_version, v.players, v.plays])).toEqual([
      ['0.1.3+12', 1, 3],
      ['0.1.2+9', 1, 2],
    ]);
  });
});
