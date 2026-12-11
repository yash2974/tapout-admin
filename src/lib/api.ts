// Supabase calls for packs admin. Shared by the dashboard and the CLI. Every
// call runs as the signed-in admin user (anon key + their session), so RLS
// and the audit triggers apply. The x-tapout-source header tags audit rows.

import { createClient, type SupabaseClient, type SupportedStorage } from '@supabase/supabase-js';
import { AUDIT_SOURCE_HEADER, type AuditSource, type EnvConfig } from './env';
import { CLASSIC } from './levelTypes';
import { planPublish, type PackReport, type PublishPlan } from './pack';
import type { DailyPause, DailyRun } from './daily';

export const BUCKET = 'level-packs';

export interface PackRow {
  key: string;
  title: string;
  version: number;
  min_app_version: number;
  enabled: boolean;
  file_path: string;
  sha256: string;
  size_bytes: number;
  level_count: number;
  sort: number;
  /** Level type id ('001' classic, '002' Time Attack). Missing before migration 20261126120000. */
  level_type?: string;
  created_at: string;
  updated_at: string;
}

export interface AuditRow {
  id: number;
  at: string;
  actor_id: string | null;
  actor_email: string | null;
  source: string;
  action: string;
  pack_key: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  details: Record<string, unknown> | null;
}

export function createAdminClient(
  env: EnvConfig,
  source: AuditSource,
  opts: { persistSession?: boolean; storage?: SupportedStorage } = {},
): SupabaseClient {
  return createClient(env.supabaseUrl, env.anonKey, {
    global: { headers: { [AUDIT_SOURCE_HEADER]: source } },
    auth: {
      persistSession: opts.persistSession ?? true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storage: opts.storage,
      storageKey: `tapout-admin-${env.name}`,
    },
  });
}

function fail(what: string, error: { message: string } | null): never {
  throw new Error(`${what}: ${error?.message ?? 'unknown error'}`);
}

export async function isAdmin(client: SupabaseClient): Promise<boolean> {
  const { data, error } = await client.rpc('is_admin');
  if (error) fail('is_admin', error);
  return data === true;
}

export async function listPacks(client: SupabaseClient): Promise<PackRow[]> {
  const { data, error } = await client.from('level_packs').select('*').order('sort').order('key');
  if (error) fail('list packs', error);
  return (data ?? []) as PackRow[];
}

export async function getPack(client: SupabaseClient, key: string): Promise<PackRow | null> {
  const { data, error } = await client.from('level_packs').select('*').eq('key', key).maybeSingle();
  if (error) fail(`read pack ${key}`, error);
  return (data as PackRow | null) ?? null;
}

async function updateOne(client: SupabaseClient, key: string, patch: Partial<PackRow>, what: string): Promise<PackRow> {
  const { data, error } = await client.from('level_packs').update(patch).eq('key', key).select('*');
  if (error) fail(what, error);
  if (!data || data.length !== 1) throw new Error(`${what}: pack ${key} not found (or you are not an admin)`);
  return data[0] as PackRow;
}

export function setPackEnabled(client: SupabaseClient, key: string, enabled: boolean): Promise<PackRow> {
  return updateOne(client, key, { enabled }, enabled ? `enable ${key}` : `disable ${key}`);
}

export interface PackEdit {
  title?: string;
  sort?: number;
  min_app_version?: number;
}

export function updatePack(client: SupabaseClient, key: string, edit: PackEdit): Promise<PackRow> {
  return updateOne(client, key, edit, `edit ${key}`);
}

/** Deletes a disabled pack's row (audited) and then its bundle files. */
export async function deletePack(client: SupabaseClient, key: string): Promise<{ removedFiles: string[] }> {
  const { data, error } = await client.from('level_packs').delete().eq('key', key).select('key');
  if (error) fail(`delete ${key}`, error);
  if (!data || data.length !== 1) throw new Error(`delete ${key}: not deleted. Only disabled packs can be deleted.`);
  const { data: objects, error: listErr } = await client.storage.from(BUCKET).list(key);
  if (listErr) fail(`list files of ${key}`, listErr);
  const paths = (objects ?? []).map((o) => `${key}/${o.name}`);
  if (paths.length) {
    const { error: rmErr } = await client.storage.from(BUCKET).remove(paths);
    if (rmErr) fail(`remove files of ${key}`, rmErr);
  }
  return { removedFiles: paths };
}

export async function listAudit(client: SupabaseClient, opts: { packKey?: string; limit?: number } = {}): Promise<AuditRow[]> {
  let q = client.from('admin_audit_log').select('*').order('at', { ascending: false }).limit(opts.limit ?? 200);
  if (opts.packKey) q = q.eq('pack_key', opts.packKey);
  const { data, error } = await q;
  if (error) fail('read audit log', error);
  return (data ?? []) as AuditRow[];
}

export function publicBundleUrl(supabaseUrl: string, objectPath: string): string {
  return `${supabaseUrl}/storage/v1/object/public/${BUCKET}/${objectPath}`;
}

export interface PublishOptions {
  sort?: number | null;
  dryRun?: boolean;
  onStep?: (msg: string) => void;
}

export interface PublishResult {
  plan: PublishPlan;
  row: PackRow | null;
  uploaded: boolean;
}

/**
 * Publishes a validated pack: checks the server version, uploads the bundle
 * to level-packs/<key>/<key>-v<version>.tar, then admin_publish_pack()
 * upserts the row (new packs disabled) and the Nightmare level_meta rows.
 */
export async function publishPack(client: SupabaseClient, report: PackReport, opts: PublishOptions = {}): Promise<PublishResult> {
  const step = opts.onStep ?? (() => {});
  if (!report.ok) throw new Error('the pack has validation errors; fix them first');
  const existing = await getPack(client, report.meta.key);
  const plan = planPublish(existing, report);
  if (plan.kind === 'reject') throw new Error(plan.reason);
  if (plan.kind === 'noop' || opts.dryRun) return { plan, row: existing, uploaded: false };

  step(`uploading ${report.sizeBytes} bytes to ${BUCKET}/${report.objectPath}`);
  const body = new Blob([report.tar as BlobPart], { type: 'application/x-tar' });
  const { error: upErr } = await client.storage.from(BUCKET).upload(report.objectPath, body, {
    contentType: 'application/x-tar',
    upsert: true, // a retry after a failed publish overwrites its own orphan
    cacheControl: '31536000', // versioned path: never changes once published
  });
  if (upErr) fail('upload', upErr);

  step('writing the pack row and Nightmare levels');
  const { data, error } = await client.rpc('admin_publish_pack', {
    p_key: report.meta.key,
    p_title: report.meta.title,
    p_version: report.meta.version,
    p_min_app_version: report.meta.minAppVersion,
    p_sort: opts.sort ?? null,
    p_file_path: report.objectPath,
    p_sha256: report.sha256,
    p_size_bytes: report.sizeBytes,
    p_level_count: report.levelCount,
    p_nightmare_ids: report.nightmareIds,
    // Sent only for non-classic packs, so a classic publish still works on a
    // database without migration 20261126120000 (planPublish refuses a type change).
    ...(report.levelType !== CLASSIC ? { p_level_type: report.levelType } : {}),
  });
  if (error) fail('admin_publish_pack', error);
  return { plan, row: data as PackRow, uploaded: true };
}

/** Downloads a published bundle (public URL) for verification. */
export async function downloadBundle(client: SupabaseClient, objectPath: string): Promise<Uint8Array> {
  const { data, error } = await client.storage.from(BUCKET).download(objectPath);
  if (error) fail(`download ${objectPath}`, error);
  return new Uint8Array(await data.arrayBuffer());
}

// --- Analytics ----------------------------------------------------------------

export interface DateRange {
  from: string; // YYYY-MM-DD
  to: string;
}

export interface Summary {
  players_total: number;
  new_players: number;
  active_players: number;
  plays: number;
  wins: number;
  losses: number;
  hints_in_play: number;
  moves_bought: number;
  first_clears: number;
  nightmare_clears: number;
  coins_granted: number;
  coins_spent: number;
  coins_purchased: number;
  bombs_used: number;
  hints_used: number;
  ad_hearts: number;
}

export interface DailyRow {
  day: string;
  dau: number;
  wau: number;
  mau: number;
  new_players: number;
  plays: number;
}

export interface LevelStat {
  pack: string;
  level_id: number;
  is_nightmare: boolean;
  plays: number;
  players: number;
  wins: number;
  losses: number;
  win_rate: number | null;
  avg_moves_won: number | null;
  avg_moves_share: number | null;
  avg_seconds: number | null;
  hints_used: number;
  moves_bought: number;
  first_clears: number;
  cleared_total: number;
  avg_stars: number | null;
  three_stars: number;
}

export interface PackStat {
  pack: string;
  plays: number;
  players: number;
  wins: number;
  losses: number;
  win_rate: number | null;
  first_clears: number;
  nightmare_clears: number;
  avg_stars: number | null;
  levels_played: number;
}

export interface FunnelRow {
  level_id: number;
  cleared: number;
  reached: number;
  attempted: number;
}

export interface EconomyRow {
  day: string;
  coins_granted: number;
  coins_spent: number;
  coins_purchased: number;
  coins_refunded: number;
  coins_adjusted: number;
  bombs_granted: number;
  bombs_used: number;
  hints_granted: number;
  hints_used: number;
  hearts_bought: number;
  refills_bought: number;
  ad_hearts: number;
}

export interface ReasonRow {
  kind: string;
  reason: string;
  tx: number;
  coins: number;
  items: number;
}

export interface AdoptionRow {
  key: string;
  title: string;
  enabled: boolean;
  version: number;
  published_at: string;
  players: number;
  players_cleared: number;
  plays: number;
  first_play: string | null;
  last_play: string | null;
  level_type?: string;
}

async function rpcRows<T>(client: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T[]> {
  const { data, error } = await client.rpc(fn, args);
  if (error) fail(fn, error);
  return (data ?? []) as T[];
}

export const stats = {
  async summary(c: SupabaseClient, r: DateRange, pack?: string | null): Promise<Summary> {
    const { data, error } = await c.rpc('admin_stats_summary', { p_from: r.from, p_to: r.to, p_pack: pack ?? null });
    if (error) fail('admin_stats_summary', error);
    return data as Summary;
  },
  daily: (c: SupabaseClient, r: DateRange) => rpcRows<DailyRow>(c, 'admin_stats_daily', { p_from: r.from, p_to: r.to }),
  levels: (c: SupabaseClient, r: DateRange, pack?: string | null) =>
    rpcRows<LevelStat>(c, 'admin_stats_levels', { p_from: r.from, p_to: r.to, p_pack: pack ?? null }),
  packs: (c: SupabaseClient, r: DateRange) => rpcRows<PackStat>(c, 'admin_stats_packs', { p_from: r.from, p_to: r.to }),
  funnel: (c: SupabaseClient, pack: string) => rpcRows<FunnelRow>(c, 'admin_stats_funnel', { p_pack: pack }),
  economy: (c: SupabaseClient, r: DateRange) => rpcRows<EconomyRow>(c, 'admin_stats_economy', { p_from: r.from, p_to: r.to }),
  reasons: (c: SupabaseClient, r: DateRange) =>
    rpcRows<ReasonRow>(c, 'admin_stats_economy_reasons', { p_from: r.from, p_to: r.to }),
  adoption: (c: SupabaseClient) => rpcRows<AdoptionRow>(c, 'admin_stats_pack_adoption', {}),
};

// --- Daily stats (migration 20261210120000_admin_daily_stats.sql) ------------

/** Time zones the daily stats functions accept. */
export type StatsTz = 'UTC' | 'Asia/Kolkata';

export interface DayStat {
  day: string;
  players: number;
  new_players: number;
  returning_players: number;
  plays: number;
  wins: number;
  losses: number;
  play_minutes: number;
  classic_players: number;
  ta_players: number;
  daily_players: number;
  daily_plays: number;
  daily_winners: number;
  hints_used: number;
  moves_bought: number;
  bombs_used: number;
  ad_hearts: number;
  coins_spent: number;
  purchases: number;
  buyers: number;
  coins_purchased: number;
}

export interface RetentionRow {
  cohort_day: string;
  new_players: number;
  d1: number | null;
  d3: number | null;
  d7: number | null;
  d30: number | null;
}

export interface HourRow {
  hour: number;
  plays: number;
  players: number;
}

export interface VersionRow {
  app_version: string;
  players: number;
  plays: number;
  last_play: string;
}

export const dayStats = {
  days: (c: SupabaseClient, r: DateRange, tz: StatsTz) =>
    rpcRows<DayStat>(c, 'admin_stats_days', { p_from: r.from, p_to: r.to, p_tz: tz }),
  retention: (c: SupabaseClient, r: DateRange, tz: StatsTz) =>
    rpcRows<RetentionRow>(c, 'admin_stats_retention', { p_from: r.from, p_to: r.to, p_tz: tz }),
  hours: (c: SupabaseClient, r: DateRange, tz: StatsTz) =>
    rpcRows<HourRow>(c, 'admin_stats_hours', { p_from: r.from, p_to: r.to, p_tz: tz }),
  versions: (c: SupabaseClient, r: DateRange, tz: StatsTz) =>
    rpcRows<VersionRow>(c, 'admin_stats_versions', { p_from: r.from, p_to: r.to, p_tz: tz }),
  /** Personal data: every call is written to admin_audit_log (migration 20261211120000_admin_new_players.sql). */
  newPlayers: (c: SupabaseClient, r: DateRange, tz: StatsTz) =>
    rpcRows<NewPlayer>(c, 'admin_new_players', { p_from: r.from, p_to: r.to, p_tz: tz }),
};

/** A player whose account was created in the range. Guests have no account, so they are never listed. */
export interface NewPlayer {
  account_id: string;
  email: string | null;
  display_name: string | null;
  joined_at: string;
  platform: string | null;
  app_version: string | null;
  plays: number;
  last_play: string | null;
}

/** Today's calendar date (YYYY-MM-DD) in [tz]. */
export function todayIn(tz: StatsTz, now = new Date()): string {
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** The last [n] days up to today in [tz], inclusive. */
export function lastNDaysIn(n: number, tz: StatsTz, now = new Date()): DateRange {
  const to = todayIn(tz, now);
  const from = new Date(Date.parse(`${to}T00:00:00Z`) - (n - 1) * 86_400_000);
  return { from: isoDay(from), to };
}

export function isoDay(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function lastNDays(n: number, today = new Date()): DateRange {
  const to = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const from = new Date(to.getTime() - (n - 1) * 86_400_000);
  return { from: isoDay(from), to: isoDay(to) };
}

/** RFC 4180 CSV. */
export function toCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  const cols = columns ?? (rows.length ? Object.keys(rows[0]) : []);
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\n') + '\n';
}

// --- Daily Challenge (DAILY_CHALLENGE.md; migration 20261129120000) -----------

export interface DailyPackRow {
  key: string;
  title: string;
  version: number;
  min_app_version: number;
  level_type: string;
  file_path: string;
  sha256: string;
  size_bytes: number;
  level_count: number;
  tiers: number[];
  created_at: string;
  updated_at: string;
}

export interface DailyRunRow extends DailyRun {
  created_at: string;
}

export interface DailyPauseRow extends DailyPause {
  id: number;
  created_at: string;
}

export interface DailyState {
  packs: DailyPackRow[];
  runs: DailyRunRow[];
  pauses: DailyPauseRow[];
}

export async function listDaily(client: SupabaseClient): Promise<DailyState> {
  const [packs, runs, pauses] = await Promise.all([
    client.from('daily_packs').select('*').order('key'),
    client.from('daily_runs').select('*').order('start_date', { ascending: false }).order('id', { ascending: false }),
    client.from('daily_pauses').select('*').order('from_day', { ascending: false }),
  ]);
  if (packs.error) fail('list daily packs', packs.error);
  if (runs.error) fail('list daily runs', runs.error);
  if (pauses.error) fail('list daily pauses', pauses.error);
  return {
    packs: (packs.data ?? []) as DailyPackRow[],
    runs: (runs.data ?? []) as DailyRunRow[],
    pauses: (pauses.data ?? []) as DailyPauseRow[],
  };
}

export async function getDailyPack(client: SupabaseClient, key: string): Promise<DailyPackRow | null> {
  const { data, error } = await client.from('daily_packs').select('*').eq('key', key).maybeSingle();
  if (error) fail(`read daily pack ${key}`, error);
  return (data as DailyPackRow | null) ?? null;
}

/** Like [planPublish], plus: a daily pack only grows (levels are appended, never removed). */
export function planDailyPublish(existing: DailyPackRow | null, report: PackReport): PublishPlan {
  const plan = planPublish(existing ? { ...existing, enabled: false } : null, report);
  if (plan.kind === 'update' && existing && report.levelCount < existing.level_count) {
    return { kind: 'reject', reason: `a daily pack only grows: v${existing.version} has ${existing.level_count} levels, this one ${report.levelCount}` };
  }
  return plan;
}

/** Uploads a validated daily pack to level-packs/daily/<key>/ and records it. */
export async function publishDailyPack(
  client: SupabaseClient,
  report: PackReport,
  opts: { dryRun?: boolean; onStep?: (msg: string) => void } = {},
): Promise<{ plan: PublishPlan; row: DailyPackRow | null; uploaded: boolean }> {
  const step = opts.onStep ?? (() => {});
  if (!report.ok) throw new Error('the pack has validation errors; fix them first');
  const existing = await getDailyPack(client, report.meta.key);
  const plan = planDailyPublish(existing, report);
  if (plan.kind === 'reject') throw new Error(plan.reason);
  if (plan.kind === 'noop' || opts.dryRun) return { plan, row: existing, uploaded: false };

  step(`uploading ${report.sizeBytes} bytes to ${BUCKET}/${report.objectPath}`);
  const body = new Blob([report.tar as BlobPart], { type: 'application/x-tar' });
  const { error: upErr } = await client.storage.from(BUCKET).upload(report.objectPath, body, {
    contentType: 'application/x-tar',
    upsert: true,
    cacheControl: '31536000',
  });
  if (upErr) fail('upload', upErr);

  step('writing the daily pack row');
  const { data, error } = await client.rpc('admin_publish_daily_pack', {
    p_key: report.meta.key,
    p_title: report.meta.title,
    p_version: report.meta.version,
    p_min_app_version: report.meta.minAppVersion,
    p_file_path: report.objectPath,
    p_sha256: report.sha256,
    p_size_bytes: report.sizeBytes,
    p_level_count: report.levelCount,
    p_tiers: report.levels.map((l) => l.tier),
    p_level_type: report.levelType,
  });
  if (error) fail('admin_publish_daily_pack', error);
  return { plan, row: data as DailyPackRow, uploaded: true };
}

/** Starts [packKey] at [startLevel] on [startDate] (UTC, today or later); any open run ends that day. */
export async function startDailyRun(client: SupabaseClient, packKey: string, startDate: string, startLevel: number): Promise<DailyRunRow> {
  const { data, error } = await client.rpc('admin_start_daily_run', {
    p_pack_key: packKey,
    p_start_date: startDate,
    p_start_level: startLevel,
  });
  if (error) fail('admin_start_daily_run', error);
  return data as DailyRunRow;
}

/** Ends the open run from today (one not started yet is deleted). */
export async function stopDailyRun(client: SupabaseClient): Promise<DailyRunRow | null> {
  const { data, error } = await client.rpc('admin_stop_daily_run');
  if (error) fail('admin_stop_daily_run', error);
  return (data as DailyRunRow | null) ?? null;
}

/** The kill switch: true turns the daily off for everyone from today, false back on. */
export async function setDailyPaused(client: SupabaseClient, paused: boolean): Promise<boolean> {
  const { data, error } = await client.rpc('admin_set_daily_paused', { p_paused: paused });
  if (error) fail('admin_set_daily_paused', error);
  return data === true;
}

/** Deletes a daily pack that no run ever used, then its bundle files. */
export async function deleteDailyPack(client: SupabaseClient, key: string): Promise<{ removedFiles: string[] }> {
  const { data, error } = await client.from('daily_packs').delete().eq('key', key).select('key');
  if (error) fail(`delete ${key}`, error.message.includes('foreign key') ? { message: 'a run used this pack; it is kept for the streak history' } : error);
  if (!data || data.length !== 1) throw new Error(`delete ${key}: not deleted`);
  const dir = `daily/${key}`;
  const { data: objects, error: listErr } = await client.storage.from(BUCKET).list(dir);
  if (listErr) fail(`list files of ${key}`, listErr);
  const paths = (objects ?? []).map((o) => `${dir}/${o.name}`);
  if (paths.length) {
    const { error: rmErr } = await client.storage.from(BUCKET).remove(paths);
    if (rmErr) fail(`remove files of ${key}`, rmErr);
  }
  return { removedFiles: paths };
}
