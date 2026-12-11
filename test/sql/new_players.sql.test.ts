import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { addUser, asUser, freshDb, levelPacksSql } from './harness';

// Migration 20261211120000_admin_new_players.sql (TapOut repo).
const ADMIN = '00000000-0000-0000-0000-0000000000a1';
const P1 = '00000000-0000-0000-0000-0000000000b1';
const P2 = '00000000-0000-0000-0000-0000000000b2';
const admin = { uid: ADMIN, email: 'admin@example.test', source: 'dashboard' };
const player = { uid: P1, email: 'p1@example.test' };
const anon = { uid: null };

describe.skipIf(!levelPacksSql())('admin new players', () => {
  let db: PGlite;

  beforeAll(async () => {
    ({ db } = await freshDb({ withLevelPacks: true }));
    await addUser(db, ADMIN, admin.email);
    await addUser(db, P1, player.email);
    await addUser(db, P2, 'p2@example.test');
    await db.query(`INSERT INTO public.admins (account_id) VALUES ($1)`, [ADMIN]);
    await db.query(`UPDATE public.profiles SET created_at = '2026-11-01T00:00:00Z' WHERE account_id = $1`, [ADMIN]);
    await db.query(`UPDATE public.profiles SET created_at = '2026-12-01T10:00:00Z', display_name = 'Pat' WHERE account_id = $1`, [P1]);
    // 20:00 UTC = 01:30 IST the next day.
    await db.query(`UPDATE public.profiles SET created_at = '2026-12-01T20:00:00Z' WHERE account_id = $1`, [P2]);
    await db.query(`INSERT INTO public.devices (device_id, account_id, platform, app_version) VALUES ($1, $2, 'android', '0.1.3+14')`, [
      '00000000-0000-0000-0000-0000000000d1',
      P1,
    ]);
  });

  it('is admin only', async () => {
    await expect(asUser(db, player, `SELECT * FROM public.admin_new_players('2026-12-01', '2026-12-01', 'UTC')`)).rejects.toThrow(/admin only/);
    await expect(asUser(db, anon, `SELECT * FROM public.admin_new_players('2026-12-01', '2026-12-01', 'UTC')`)).rejects.toThrow(/permission denied/);
  });

  it('lists emails by sign-up day in the chosen zone, newest first', async () => {
    const utc = await asUser<Record<string, unknown>>(db, admin, `SELECT * FROM public.admin_new_players('2026-12-01', '2026-12-01', 'UTC')`);
    expect(utc.map((r) => r.email)).toEqual(['p2@example.test', 'p1@example.test']);
    expect(utc[1]).toMatchObject({ display_name: 'Pat', platform: 'android', app_version: '0.1.3+14', plays: 0, last_play: null });
    const ist = await asUser<Record<string, unknown>>(db, admin, `SELECT * FROM public.admin_new_players('2026-12-01', '2026-12-01', 'Asia/Kolkata')`);
    expect(ist.map((r) => r.email)).toEqual(['p1@example.test']);
  });

  it('writes an audit row per call', async () => {
    const rows = await asUser<Record<string, unknown>>(
      db,
      admin,
      `SELECT actor_email, source, action, details FROM public.admin_audit_log WHERE action = 'view_new_player_emails' ORDER BY id`,
    );
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actor_email: admin.email, source: 'dashboard', details: { from: '2026-12-01', to: '2026-12-01', tz: 'UTC', rows: 2 } });
  });
});
