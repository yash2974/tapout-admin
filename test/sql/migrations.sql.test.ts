import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { addUser, asUser, freshDb, levelPacksSql } from './harness';

const ADMIN = '00000000-0000-0000-0000-0000000000a1';
const PLAYER = '00000000-0000-0000-0000-0000000000b2';
const admin = { uid: ADMIN, email: 'admin@example.test', source: 'dashboard' };
const cli = { ...admin, source: 'claude-cli' };
const player = { uid: PLAYER, email: 'player@example.test' };
const SHA1 = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);

const publish = (key: string, version: number, sha: string, nightmares: number[]) =>
  [
    `SELECT public.admin_publish_pack($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) AS row`,
    [key, `Pack ${key}`, version, 3, 50, `${key}/${key}-v${version}.tar`, sha, 1234, 100, nightmares],
  ] as const;

describe('admin_dashboard migration without level_packs (this branch alone)', () => {
  it('applies and skips the level_packs parts with a notice', async () => {
    const { db, notices } = await freshDb({ withLevelPacks: false });
    expect(notices.join('\n')).toMatch(/level_packs does not exist/);
    const r = await db.query(`SELECT count(*)::int AS n FROM public.admins`);
    expect(r.rows).toEqual([{ n: 0 }]);
    await db.close();
  });
});

const draft = levelPacksSql();
describe.skipIf(!draft)('admin_dashboard migration with level_packs', () => {
  let db: PGlite;

  beforeAll(async () => {
    ({ db } = await freshDb({ withLevelPacks: true }));
    await addUser(db, ADMIN, admin.email);
    await addUser(db, PLAYER, player.email);
    await db.query(`INSERT INTO public.admins (account_id) SELECT id FROM auth.users WHERE email = $1`, [admin.email]);
  });

  it('is_admin() tells admins from players', async () => {
    expect(await asUser(db, admin, `SELECT public.is_admin() AS a`)).toEqual([{ a: true }]);
    expect(await asUser(db, player, `SELECT public.is_admin() AS a`)).toEqual([{ a: false }]);
    await expect(asUser(db, { uid: null }, `SELECT public.is_admin()`)).rejects.toThrow(/permission denied/);
  });

  it('players cannot list admins, write packs, publish, or read stats/audit', async () => {
    expect(await asUser(db, player, `SELECT * FROM public.admins`)).toEqual([]);
    await expect(asUser(db, player, ...publish('p1', 1, SHA1, []))).rejects.toThrow(/admin only/);
    await expect(
      asUser(db, player, `INSERT INTO public.level_packs (key, title, file_path, sha256, size_bytes, level_count)
                           VALUES ('x', 'x', 'x/x-v1.tar', $1, 1, 1)`, [SHA1]),
    ).rejects.toThrow(/row-level security/);
    await expect(asUser(db, player, `INSERT INTO public.level_meta VALUES ('x', 1, 4)`)).rejects.toThrow(/row-level security/);
    await expect(asUser(db, player, `SELECT public.admin_stats_summary('2026-11-01', '2026-11-30')`)).rejects.toThrow(/admin only/);
    expect(await asUser(db, player, `SELECT * FROM public.admin_audit_log`)).toEqual([]);
    await expect(asUser(db, player, `INSERT INTO public.admin_audit_log (source, action) VALUES ('x', 'x')`)).rejects.toThrow(
      /permission denied/,
    );
    await expect(
      asUser(db, player, `INSERT INTO storage.objects (bucket_id, name) VALUES ('level-packs', 'x/x-v1.tar')`),
    ).rejects.toThrow(/row-level security/);
  });

  it('admin publishes: row disabled, Nightmare rows in level_meta, one audit row', async () => {
    await asUser(db, admin, `INSERT INTO storage.objects (bucket_id, name) VALUES ('level-packs', 'p1/p1-v1.tar')`);
    const [{ row }] = await asUser<{ row: Record<string, unknown> }>(db, cli, ...publish('p1', 1, SHA1, [20, 40]));
    expect(row).toMatchObject({ key: 'p1', version: 1, enabled: false, min_app_version: 3, sort: 50 });
    const meta = await asUser(db, player, `SELECT level_id, tier FROM public.level_meta WHERE pack = 'p1' ORDER BY 1`);
    expect(meta).toEqual([{ level_id: 20, tier: 4 }, { level_id: 40, tier: 4 }]);
    const audit = await asUser(db, admin, `SELECT action, source, pack_key, actor_email, details FROM public.admin_audit_log`);
    expect(audit).toEqual([
      { action: 'publish', source: 'claude-cli', pack_key: 'p1', actor_email: admin.email, details: { nightmare_ids: [20, 40], level_type: '001' } },
    ]);
  });

  it('players do not see a disabled pack; admins do', async () => {
    expect(await asUser(db, player, `SELECT key FROM public.level_packs`)).toEqual([]);
    expect(await asUser(db, admin, `SELECT key FROM public.level_packs`)).toEqual([{ key: 'p1' }]);
  });

  it('version rules: same sha is a no-op, different sha or older version is refused', async () => {
    await asUser(db, admin, ...publish('p1', 1, SHA1, [20, 40]));
    await expect(asUser(db, admin, ...publish('p1', 1, SHA2, []))).rejects.toThrow(/already published/);
    await expect(asUser(db, admin, ...publish('p1', 0, SHA2, []))).rejects.toThrow();
    const n = await asUser(db, admin, `SELECT count(*)::int AS n FROM public.admin_audit_log WHERE pack_key = 'p1'`);
    expect(n).toEqual([{ n: 1 }]);
  });

  it('enable / edit / disable are audited with the right action and source', async () => {
    await asUser(db, admin, `UPDATE public.level_packs SET enabled = true WHERE key = 'p1'`);
    expect(await asUser(db, player, `SELECT key FROM public.level_packs`)).toEqual([{ key: 'p1' }]);
    await asUser(db, cli, `UPDATE public.level_packs SET title = 'Renamed', sort = 5 WHERE key = 'p1'`);
    await asUser(db, admin, `UPDATE public.level_packs SET enabled = false WHERE key = 'p1'`);
    const rows = await asUser<{ action: string; source: string }>(
      db,
      admin,
      `SELECT action, source FROM public.admin_audit_log WHERE pack_key = 'p1' ORDER BY id`,
    );
    expect(rows.map((r) => `${r.action}:${r.source}`)).toEqual([
      'publish:claude-cli',
      'enable:dashboard',
      'edit:claude-cli',
      'disable:dashboard',
    ]);
  });

  it('a new version keeps level_meta rows and audits as publish', async () => {
    await asUser(db, admin, ...publish('p1', 2, SHA2, [60]));
    const meta = await asUser(db, admin, `SELECT level_id FROM public.level_meta WHERE pack = 'p1' ORDER BY 1`);
    expect(meta).toEqual([{ level_id: 20 }, { level_id: 40 }, { level_id: 60 }]);
    const [last] = await asUser<{ action: string; before: { version: number }; after: { version: number } }>(
      db,
      admin,
      `SELECT action, before, after FROM public.admin_audit_log ORDER BY id DESC LIMIT 1`,
    );
    expect(last.action).toBe('publish');
    expect(last.before.version).toBe(1);
    expect(last.after.version).toBe(2);
  });

  it('only disabled packs can be deleted; deletes are audited', async () => {
    await asUser(db, admin, `UPDATE public.level_packs SET enabled = true WHERE key = 'p1'`);
    expect(await asUser(db, admin, `DELETE FROM public.level_packs WHERE key = 'p1' RETURNING key`)).toEqual([]);
    await asUser(db, admin, `UPDATE public.level_packs SET enabled = false WHERE key = 'p1'`);
    expect(await asUser(db, admin, `DELETE FROM public.level_packs WHERE key = 'p1' RETURNING key`)).toEqual([{ key: 'p1' }]);
    const [last] = await asUser<{ action: string }>(db, admin, `SELECT action FROM public.admin_audit_log ORDER BY id DESC LIMIT 1`);
    expect(last.action).toBe('delete');
  });

  it('admins cannot insert an enabled pack directly', async () => {
    await expect(
      asUser(db, admin, `INSERT INTO public.level_packs (key, title, enabled, file_path, sha256, size_bytes, level_count)
                          VALUES ('p2', 'x', true, 'p2/p2-v1.tar', $1, 1, 1)`, [SHA1]),
    ).rejects.toThrow(/row-level security/);
  });

  it('direct level_meta edits by admins are audited; SQL changes are tagged sql', async () => {
    await asUser(db, admin, `INSERT INTO public.level_meta VALUES ('p9', 7, 4)`);
    await db.query(`DELETE FROM public.level_meta WHERE pack = 'p9'`);
    const rows = await asUser<{ action: string; source: string }>(
      db,
      admin,
      `SELECT action, source FROM public.admin_audit_log WHERE pack_key = 'p9' ORDER BY id`,
    );
    expect(rows).toEqual([
      { action: 'level_meta_insert', source: 'dashboard' },
      { action: 'level_meta_delete', source: 'sql' },
    ]);
  });

  it('analytics functions run for admins and return aggregates', async () => {
    const dev = '00000000-0000-0000-0000-0000000000d1';
    await db.exec(`
      INSERT INTO public.devices (device_id, account_id) VALUES ('${dev}', '${PLAYER}');
      INSERT INTO public.play_events (id, account_id, device_id, pack, level_id, result, taps, max_moves,
        hints_used, arrows_left, started_at, ended_at, duration_ms, app_version)
      VALUES (gen_random_uuid(), '${PLAYER}', '${dev}', 'rect', 1, 'won', 10, 20, 1, 0, '2026-11-20T10:00Z', '2026-11-20T10:01Z', 60000, '0.1.1'),
             (gen_random_uuid(), '${PLAYER}', '${dev}', 'rect', 2, 'lost', 20, 20, 0, 3, '2026-11-21T10:00Z', '2026-11-21T10:01Z', 60000, '0.1.1');
      INSERT INTO public.level_progress (account_id, pack, level_id, level_name, cleared, best_stars, first_cleared_at, last_played_at)
      VALUES ('${PLAYER}', 'rect', 1, 'a', true, 3, '2026-11-20T10:01Z', '2026-11-20T10:01Z'),
             ('${PLAYER}', 'rect', 20, 'n', true, 2, '2026-11-22T10:01Z', '2026-11-22T10:01Z');
      INSERT INTO public.level_meta VALUES ('rect', 20, 4) ON CONFLICT DO NOTHING;
      INSERT INTO public.wallet_tx (id, account_id, kind, reason, coins_delta, item, item_qty, created_at)
      VALUES (gen_random_uuid(), '${PLAYER}', 'grant', 'nightmare:rect:20', 50, NULL, 0, '2026-11-22T10:02Z'),
             (gen_random_uuid(), '${PLAYER}', 'spend', 'heart', -2, 'heart', 1, '2026-11-22T10:03Z');
    `);
    const [{ s }] = await asUser<{ s: Record<string, number> }>(
      db,
      admin,
      `SELECT public.admin_stats_summary('2026-11-01', '2026-11-30') AS s`,
    );
    expect(s).toMatchObject({ plays: 2, wins: 1, losses: 1, active_players: 1, nightmare_clears: 1, coins_granted: 50, coins_spent: 2 });
    const daily = await asUser(db, admin, `SELECT * FROM public.admin_stats_daily('2026-11-19', '2026-11-22')`);
    expect(daily).toHaveLength(4);
    expect(daily[1]).toMatchObject({ dau: 1, wau: 1, plays: 1 });
    const levels = await asUser(db, admin, `SELECT * FROM public.admin_stats_levels('2026-11-01', '2026-11-30', 'rect')`);
    expect(levels.find((l) => l.level_id === 20)).toMatchObject({ is_nightmare: true, cleared_total: 1 });
    expect(levels.find((l) => l.level_id === 1)).toMatchObject({ plays: 1, wins: 1 });
    expect(await asUser(db, admin, `SELECT * FROM public.admin_stats_packs('2026-11-01', '2026-11-30')`)).toHaveLength(1);
    const funnel = await asUser(db, admin, `SELECT * FROM public.admin_stats_funnel('rect')`);
    expect(funnel.find((f) => f.level_id === 2)).toMatchObject({ cleared: 0, reached: 1, attempted: 1 });
    const econ = await asUser(db, admin, `SELECT * FROM public.admin_stats_economy('2026-11-22', '2026-11-22')`);
    expect(econ[0]).toMatchObject({ coins_granted: 50, coins_spent: 2, hearts_bought: 1 });
    expect(await asUser(db, admin, `SELECT * FROM public.admin_stats_economy_reasons('2026-11-01', '2026-11-30')`)).toHaveLength(2);
    await asUser(db, admin, `SELECT * FROM public.admin_stats_pack_adoption()`);
    await expect(asUser(db, admin, `SELECT public.admin_stats_summary('2025-01-01', '2026-11-30')`)).rejects.toThrow(/366/);
  });
});

describe.skipIf(!draft)('level types (20261126120000_level_pack_types.sql)', () => {
  let db: PGlite;
  const publishTyped = (key: string, version: number, sha: string, minApp: number, type: string | null) =>
    [
      `SELECT public.admin_publish_pack($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) AS row`,
      [key, `Pack ${key}`, version, minApp, null, `${key}/${key}-v${version}.tar`, sha, 1234, 4, [4], type],
    ] as const;

  beforeAll(async () => {
    ({ db } = await freshDb({ withLevelPacks: true }));
    await addUser(db, ADMIN, admin.email);
    await addUser(db, PLAYER, player.email);
    await db.query(`INSERT INTO public.admins (account_id) SELECT id FROM auth.users WHERE email = $1`, [admin.email]);
  });

  it('old 10-argument calls still publish classic packs (level_type 001)', async () => {
    const [{ row }] = await asUser<{ row: Record<string, unknown> }>(db, admin, ...publish('c1', 1, SHA1, []));
    expect(row).toMatchObject({ key: 'c1', level_type: '001', min_app_version: 3 });
  });

  it('publishes a Time Attack (002) pack with min_app_version 8 and audits the type', async () => {
    const [{ row }] = await asUser<{ row: Record<string, unknown> }>(db, cli, ...publishTyped('ta1', 1, SHA1, 8, '002'));
    expect(row).toMatchObject({ key: 'ta1', level_type: '002', min_app_version: 8, enabled: false });
    const [last] = await asUser<{ details: Record<string, unknown> }>(
      db,
      admin,
      `SELECT details FROM public.admin_audit_log WHERE pack_key = 'ta1' ORDER BY id DESC LIMIT 1`,
    );
    expect(last.details).toEqual({ nightmare_ids: [4], level_type: '002' });
    // A new version without p_level_type keeps the type.
    const [{ row: v2 }] = await asUser<{ row: Record<string, unknown> }>(db, admin, ...publishTyped('ta1', 2, SHA2, 8, null));
    expect(v2).toMatchObject({ version: 2, level_type: '002' });
  });

  it('refuses type 002 below min_app_version 8, a bad id, and a type change', async () => {
    await expect(asUser(db, admin, ...publishTyped('ta2', 1, SHA1, 7, '002'))).rejects.toThrow(/min_app_version >= 8/);
    await expect(asUser(db, admin, ...publishTyped('ta2', 1, SHA1, 8, '2'))).rejects.toThrow(/three-digit/);
    await expect(asUser(db, admin, ...publishTyped('ta1', 3, SHA1, 8, '001'))).rejects.toThrow(/cannot change/);
    await expect(asUser(db, admin, ...publishTyped('c1', 2, SHA2, 8, '002'))).rejects.toThrow(/cannot change/);
    expect(await asUser(db, admin, `SELECT key FROM public.level_packs WHERE key = 'ta2'`)).toEqual([]);
  });

  it('table CHECKs: id shape, and min_app_version >= 8 for non-classic rows (also on edit)', async () => {
    await expect(
      db.query(`INSERT INTO public.level_packs (key, title, file_path, sha256, size_bytes, level_count, level_type)
                VALUES ('x1', 'x', 'x1/x1-v1.tar', $1, 1, 1, 'ta')`, [SHA1]),
    ).rejects.toThrow(/level_packs_level_type_check/);
    await expect(
      db.query(`INSERT INTO public.level_packs (key, title, file_path, sha256, size_bytes, level_count, level_type, min_app_version)
                VALUES ('x2', 'x', 'x2/x2-v1.tar', $1, 1, 1, '002', 7)`, [SHA1]),
    ).rejects.toThrow(/level_packs_type_min_app_check/);
    await expect(asUser(db, admin, `UPDATE public.level_packs SET min_app_version = 7 WHERE key = 'ta1'`)).rejects.toThrow(
      /level_packs_type_min_app_check/,
    );
    // Classic rows keep any build >= 1.
    await asUser(db, admin, `UPDATE public.level_packs SET min_app_version = 1 WHERE key = 'c1'`);
  });

  it('players see level_type on enabled rows; adoption stats return it', async () => {
    await asUser(db, admin, `UPDATE public.level_packs SET enabled = true WHERE key = 'ta1'`);
    expect(await asUser(db, player, `SELECT key, level_type FROM public.level_packs`)).toEqual([{ key: 'ta1', level_type: '002' }]);
    const adoption = await asUser<{ key: string; level_type: string }>(db, admin, `SELECT key, level_type FROM public.admin_stats_pack_adoption()`);
    expect(adoption.map((a) => `${a.key}:${a.level_type}`).sort()).toEqual(['c1:001', 'ta1:002']);
  });
});
