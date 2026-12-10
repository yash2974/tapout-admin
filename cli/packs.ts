#!/usr/bin/env node
// TapOut packs CLI: the same validation / tar / sha256 / publish code as the
// dashboard, for scripted use (Claude Code). Signs in as an ADMIN USER
// (TAPOUT_ADMIN_EMAIL / TAPOUT_ADMIN_PASSWORD) with the env's anon key, so
// every write goes through RLS and is audited with source 'claude-cli'.
//
//   npm run packs -- validate <dir|file.tar> [--key k --title t --version n --min-app-version n --type 001|002] [--out file.tar]
//   npm run packs -- publish  <dir|file.tar> --key k --title t --version n [--min-app-version n] [--type 001|002] [--sort n]
//                             --env uat|prod [--dry-run] [--yes-prod]
//
// --type is the pack's level type (TIME_ATTACK.md section 14: 001 classic,
// 002 Time Attack). Without it the type comes from the input's pack.json,
// else '002' when every index.json entry has "ta" timings, else '001'.
// --min-app-version defaults to the type's minimum (8 for 002).
//   npm run packs -- list     --env uat|prod
//   npm run packs -- enable   <key> --env uat|prod [--yes-prod]
//   npm run packs -- disable  <key> --env uat|prod [--yes-prod]
//   npm run packs -- audit    [--pack k] [--limit n] --env uat|prod
//   npm run packs -- stats    --env uat|prod [--from YYYY-MM-DD --to YYYY-MM-DD] [--pack k]
//
// Daily Challenge (DAILY_CHALLENGE.md): validate / publish with --daily upload a
// daily pack (key daily_*, weekly tier order, level-packs/daily/). Then:
//   npm run packs -- daily        --env uat|prod                     (today, runs, packs)
//   npm run packs -- daily-start  <key> --level n [--date YYYY-MM-DD] --env uat|prod [--yes-prod]
//   npm run packs -- daily-stop   --env uat|prod [--yes-prod]
//   npm run packs -- daily-pause  --env uat|prod [--yes-prod]
//   npm run packs -- daily-resume --env uat|prod [--yes-prod]

import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createAdminClient,
  downloadBundle,
  isAdmin,
  lastNDays,
  listAudit,
  listPacks,
  getPack,
  getDailyPack,
  listDaily,
  planDailyPublish,
  publicBundleUrl,
  publishDailyPack,
  publishPack,
  setDailyPaused,
  setPackEnabled,
  startDailyRun,
  stats,
  stopDailyRun,
} from '../src/lib/api';
import { WEEKDAYS, challengeOn, nextStartDate, runLastDay, runState, utcToday } from '../src/lib/daily';
import { sha256Hex } from '../src/lib/bytes';
import { cliProdGuard, isEnvName, resolveEnv, type EnvConfig, type EnvName } from '../src/lib/env';
import { CLASSIC, levelTypeInfo, levelTypeLabel } from '../src/lib/levelTypes';
import {
  buildAndValidatePack,
  detectLevelType,
  planPublish,
  readPackJsonFromTar,
  summarizeReport,
  type PackInput,
  type PackMeta,
  type PackReport,
} from '../src/lib/pack';
import { loadModeEnv } from './envfiles';

const DASHBOARD_DIR = resolve(import.meta.dirname, '..');

const USAGE = `usage: npm run packs -- <command> [options]
  validate <dir|file.tar> [--key k] [--title t] [--version n] [--min-app-version n] [--type 001|002] [--out file.tar]
  publish  <dir|file.tar> --key k --title t --version n [--min-app-version n] [--type 001|002] [--sort n] --env uat|prod [--dry-run] [--yes-prod]
  list     --env uat|prod
  enable   <key> --env uat|prod [--yes-prod]
  disable  <key> --env uat|prod [--yes-prod]
  audit    --env uat|prod [--pack k] [--limit n]
  stats    --env uat|prod [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--pack k]
  validate|publish ... --daily          a Daily Challenge pack (key daily_*, weekly tier order)
  daily        --env uat|prod
  daily-start  <key> --level n [--date YYYY-MM-DD] --env uat|prod [--yes-prod]
  daily-stop | daily-pause | daily-resume  --env uat|prod [--yes-prod]
Level types: 001 Classic, 002 Time Attack (auto-detected from pack.json / index.json "ta" when --type is not given).
Auth: TAPOUT_ADMIN_EMAIL / TAPOUT_ADMIN_PASSWORD (env or .env.<env>.local). Never a service-role key.`;

class CliError extends Error {}

function readInput(path: string): { input: PackInput; fromTar: Partial<PackMeta> | null } {
  const abs = resolve(path);
  const st = statSync(abs);
  if (st.isDirectory()) {
    const files = readdirSync(abs)
      .filter((n) => statSync(join(abs, n)).isFile())
      .map((name) => ({ name, data: new Uint8Array(readFileSync(join(abs, name))) }));
    let fromTar: Partial<PackMeta> | null = null;
    const pj = files.find((f) => f.name === 'pack.json');
    if (pj) {
      try {
        const v = JSON.parse(new TextDecoder().decode(pj.data));
        fromTar = { key: v.key, title: v.title, version: v.version, minAppVersion: v.min_app_version, levelType: v.level_type };
      } catch {
        /* reported by validation */
      }
    }
    return { input: { kind: 'folder', files }, fromTar };
  }
  const bytes = new Uint8Array(readFileSync(abs));
  return { input: { kind: 'tar', bytes }, fromTar: readPackJsonFromTar(bytes) };
}

function intOpt(v: string | undefined, name: string): number | undefined {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v)) throw new CliError(`--${name} must be a whole number`);
  return parseInt(v, 10);
}

type Opts = Record<string, string | boolean | undefined>;

/** --type, else detected from the input (pack.json, then index.json timings). */
function levelTypeFrom(opts: Opts, input: PackInput): string {
  const explicit = opts.type as string | undefined;
  if (explicit !== undefined) {
    const detected = detectLevelType(input);
    if (detected.source !== 'default' && detected.levelType !== explicit) {
      console.log(`  note: --type ${explicit} given, but the ${detected.source} says ${detected.levelType}`);
    }
    return explicit;
  }
  const d = detectLevelType(input);
  console.log(`level type ${levelTypeLabel(d.levelType)} (${d.source === 'default' ? 'default; pass --type 002 for Time Attack' : `from ${d.source}`})`);
  return d.levelType;
}

function metaFrom(opts: Opts, path: string, fromFile: Partial<PackMeta> | null, strict: boolean, levelType: string): PackMeta {
  const key = (opts.key as string | undefined) ?? fromFile?.key;
  const title = (opts.title as string | undefined) ?? fromFile?.title;
  const version = intOpt(opts.version as string | undefined, 'version') ?? fromFile?.version;
  if (strict) {
    const missing = [!key && '--key', !title && '--title', version === undefined && '--version'].filter(Boolean);
    if (missing.length) throw new CliError(`publish needs ${missing.join(', ')}`);
  }
  return {
    key: key ?? basename(resolve(path)).replace(/\.tar$/, '').toLowerCase(),
    title: title ?? key ?? basename(resolve(path)),
    version: version ?? 1,
    minAppVersion:
      intOpt(opts['min-app-version'] as string | undefined, 'min-app-version') ??
      fromFile?.minAppVersion ??
      levelTypeInfo(levelType)?.minAppVersion ??
      1,
    levelType,
  };
}

function printReport(r: PackReport): void {
  console.log(summarizeReport(r));
  const errors = r.issues.filter((i) => i.level === 'error');
  const warnings = r.issues.filter((i) => i.level === 'warning');
  for (const w of warnings) console.log(`  warning: ${w.message}`);
  for (const e of errors.slice(0, 50)) console.log(`  ERROR: ${e.message}`);
  if (errors.length > 50) console.log(`  ... and ${errors.length - 50} more errors`);
  console.log(r.ok ? 'validation: OK' : `validation: FAILED (${errors.length} errors)`);
}

function envConfig(opts: Opts): { env: EnvConfig; values: Record<string, string> } {
  const name = opts.env;
  if (!isEnvName(name)) throw new CliError('--env uat|prod is required');
  const loaded = loadModeEnv(name, DASHBOARD_DIR);
  const res = resolveEnv(name, loaded.values);
  if (!res.ok) {
    throw new CliError(`env "${name}" is not usable (${loaded.files.join(', ') || 'no env file'}):\n  - ${res.errors.join('\n  - ')}`);
  }
  return { env: res.config, values: loaded.values };
}

async function signIn(env: EnvConfig, values: Record<string, string>): Promise<SupabaseClient> {
  const email = values.TAPOUT_ADMIN_EMAIL;
  const password = values.TAPOUT_ADMIN_PASSWORD;
  if (!email || !password) throw new CliError('set TAPOUT_ADMIN_EMAIL and TAPOUT_ADMIN_PASSWORD (an admin user of this env)');
  const client = createAdminClient(env, 'claude-cli', { persistSession: false });
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new CliError(`sign-in failed for ${email} on ${env.name}: ${error.message}`);
  if (!(await isAdmin(client))) throw new CliError(`${email} is not an admin on ${env.name} (see README: bootstrapping an admin)`);
  return client;
}

function banner(env: EnvConfig): void {
  const label = env.name === 'prod' ? `PROD (${env.projectRef ?? env.supabaseUrl})  <-- PRODUCTION` : `UAT (${env.supabaseUrl})`;
  console.log(`== TapOut packs :: ${label} ==`);
}

function guard(env: EnvName, opts: Opts, write: boolean): void {
  const msg = cliProdGuard(env, opts['yes-prod'] === true, write);
  if (msg) throw new CliError(msg);
}

async function cmdValidate(path: string, opts: Opts): Promise<number> {
  const { input, fromTar } = readInput(path);
  const report = await buildAndValidatePack(input, metaFrom(opts, path, fromTar, false, levelTypeFrom(opts, input)), {
    daily: opts.daily === true,
  });
  printReport(report);
  if (opts.out && report.ok) {
    writeFileSync(resolve(opts.out as string), report.tar);
    console.log(`wrote ${opts.out}`);
  }
  return report.ok ? 0 : 1;
}

async function cmdPublish(path: string, opts: Opts): Promise<number> {
  const { env, values } = envConfig(opts);
  banner(env);
  const { input, fromTar } = readInput(path);
  const meta = metaFrom(opts, path, input.kind === 'tar' ? fromTar : null, true, levelTypeFrom(opts, input));
  const daily = opts.daily === true;
  const report = await buildAndValidatePack(input, meta, { daily });
  printReport(report);
  if (!report.ok) return 1;
  const dryRun = opts['dry-run'] === true;
  if (daily) return publishDaily(report, env, values, opts, dryRun);
  const sort = intOpt(opts.sort as string | undefined, 'sort') ?? null;

  const client = await signIn(env, values);
  const existing = await getPack(client, meta.key);
  const plan = planPublish(existing, report);
  console.log(
    `plan: ${plan.kind}` +
      (plan.kind === 'update' ? ` (v${plan.fromVersion} -> v${meta.version}, stays ${plan.enabled ? 'ENABLED' : 'disabled'})` : '') +
      (plan.kind === 'create' ? ' (new pack, starts DISABLED)' : '') +
      ('reason' in plan ? `: ${plan.reason}` : ''),
  );
  if (plan.kind === 'reject') return 1;
  if (plan.kind === 'noop') return 0;
  if (dryRun) {
    console.log('dry run: nothing uploaded or written');
    return 0;
  }
  guard(env.name, opts, true);
  const res = await publishPack(client, report, { sort, onStep: (m) => console.log(`.. ${m}`) });
  console.log(`published ${meta.key} v${meta.version}: enabled=${res.row?.enabled} sort=${res.row?.sort}`);

  // Verify: download the public object and compare the hash.
  const back = await downloadBundle(client, report.objectPath);
  const sha = await sha256Hex(back);
  if (sha !== report.sha256) throw new CliError(`verification failed: downloaded sha256 ${sha} != ${report.sha256}`);
  console.log(`verified download: sha256 matches (${publicBundleUrl(env.supabaseUrl, report.objectPath)})`);
  if (plan.kind === 'create') console.log(`next: check it in UAT, then enable with: npm run packs -- enable ${meta.key} --env ${env.name}`);
  return 0;
}

async function publishDaily(report: PackReport, env: EnvConfig, values: Record<string, string>, opts: Opts, dryRun: boolean): Promise<number> {
  const client = await signIn(env, values);
  const plan = planDailyPublish(await getDailyPack(client, report.meta.key), report);
  console.log(`plan: ${plan.kind}` + ('reason' in plan ? `: ${plan.reason}` : '') + (plan.kind === 'create' ? ' (new daily pack; start a run to play it)' : ''));
  if (plan.kind === 'reject') return 1;
  if (plan.kind === 'noop') return 0;
  if (dryRun) {
    console.log('dry run: nothing uploaded or written');
    return 0;
  }
  guard(env.name, opts, true);
  await publishDailyPack(client, report, { onStep: (m) => console.log(`.. ${m}`) });
  const back = await downloadBundle(client, report.objectPath);
  const sha = await sha256Hex(back);
  if (sha !== report.sha256) throw new CliError(`verification failed: downloaded sha256 ${sha} != ${report.sha256}`);
  console.log(`published daily pack ${report.meta.key} v${report.meta.version}; verified download (${publicBundleUrl(env.supabaseUrl, report.objectPath)})`);
  if (plan.kind === 'create') {
    console.log(`next: npm run packs -- daily-start ${report.meta.key} --level 1 --env ${env.name}   (first Monday: ${nextStartDate(1, utcToday())})`);
  }
  return 0;
}

async function cmdDaily(opts: Opts): Promise<number> {
  const { env, values } = envConfig(opts);
  banner(env);
  const client = await signIn(env, values);
  const s = await listDaily(client);
  const today = utcToday();
  const counts = Object.fromEntries(s.packs.map((p) => [p.key, p.level_count]));
  const c = challengeOn(today, s.runs, s.pauses, counts);
  const paused = s.pauses.some((p) => p.to_day === null);
  console.log(`today ${today} (${WEEKDAYS[(new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7]}, UTC): ` +
    (c ? `${c.run.pack_key} level ${c.level} (tier ${c.tier})` : paused ? 'PAUSED' : 'no challenge'));
  if (s.runs.length) {
    console.table(s.runs.map((r) => ({ pack: r.pack_key, start_level: r.start_level, start: r.start_date, last_day: runLastDay(r, counts[r.pack_key] ?? 0), ended: r.ended_on, state: runState(r, counts[r.pack_key] ?? 0, today) })));
  }
  if (s.packs.length) console.table(s.packs.map((p) => ({ key: p.key, version: p.version, levels: p.level_count, min_app: p.min_app_version, bytes: p.size_bytes })));
  return 0;
}

async function cmdDailyStart(key: string, opts: Opts): Promise<number> {
  const { env, values } = envConfig(opts);
  banner(env);
  const level = intOpt(opts.level as string | undefined, 'level');
  if (level === undefined) throw new CliError('daily-start needs --level n');
  const date = (opts.date as string | undefined) ?? nextStartDate(level, utcToday());
  const client = await signIn(env, values);
  guard(env.name, opts, true);
  const run = await startDailyRun(client, key, date, level);
  const pack = await getDailyPack(client, key);
  console.log(`started ${key} at level ${run.start_level} on ${run.start_date}; last day ${runLastDay(run, pack?.level_count ?? 0)}`);
  return 0;
}

async function cmdDailySwitch(what: 'stop' | 'pause' | 'resume', opts: Opts): Promise<number> {
  const { env, values } = envConfig(opts);
  banner(env);
  const client = await signIn(env, values);
  guard(env.name, opts, true);
  if (what === 'stop') {
    const r = await stopDailyRun(client);
    console.log(r ? `stopped the run of ${r.pack_key}` : 'no open run');
  } else {
    await setDailyPaused(client, what === 'pause');
    console.log(what === 'pause' ? 'daily paused from today (UTC)' : 'daily resumed from today (UTC)');
  }
  return 0;
}

async function cmdList(opts: Opts): Promise<number> {
  const { env, values } = envConfig(opts);
  banner(env);
  const client = await signIn(env, values);
  const packs = await listPacks(client);
  if (!packs.length) console.log('(no packs)');
  console.table(
    packs.map((p) => ({
      key: p.key,
      type: levelTypeLabel(p.level_type ?? CLASSIC),
      title: p.title,
      enabled: p.enabled,
      version: p.version,
      min_app: p.min_app_version,
      levels: p.level_count,
      bytes: p.size_bytes,
      sort: p.sort,
      updated: p.updated_at,
    })),
  );
  return 0;
}

async function cmdToggle(key: string, enabled: boolean, opts: Opts): Promise<number> {
  const { env, values } = envConfig(opts);
  banner(env);
  const client = await signIn(env, values);
  const before = await getPack(client, key);
  if (!before) throw new CliError(`no pack ${key} on ${env.name}`);
  console.log(`${key} v${before.version}: enabled ${before.enabled} -> ${enabled}`);
  if (before.enabled === enabled) {
    console.log('already in that state; nothing to do');
    return 0;
  }
  guard(env.name, opts, true);
  const row = await setPackEnabled(client, key, enabled);
  console.log(`done: ${row.key} enabled=${row.enabled}`);
  return 0;
}

async function cmdAudit(opts: Opts): Promise<number> {
  const { env, values } = envConfig(opts);
  banner(env);
  const client = await signIn(env, values);
  const rows = await listAudit(client, { packKey: opts.pack as string | undefined, limit: intOpt(opts.limit as string, 'limit') ?? 30 });
  console.table(rows.map((r) => ({ at: r.at, source: r.source, action: r.action, pack: r.pack_key, by: r.actor_email })));
  return 0;
}

async function cmdStats(opts: Opts): Promise<number> {
  const { env, values } = envConfig(opts);
  banner(env);
  const client = await signIn(env, values);
  const def = lastNDays(30);
  const range = { from: (opts.from as string) ?? def.from, to: (opts.to as string) ?? def.to };
  const pack = (opts.pack as string | undefined) ?? null;
  console.log(`range ${range.from} .. ${range.to}${pack ? `  pack ${pack}` : ''}`);
  const summary = await stats.summary(client, range, pack);
  console.table(summary);
  const packStats = await stats.packs(client, range);
  if (packStats.length) {
    console.log('per pack:');
    console.table(packStats);
  }
  const levels = (await stats.levels(client, range, pack)).filter((l) => l.plays >= 5 && l.win_rate !== null);
  levels.sort((a, b) => (a.win_rate ?? 1) - (b.win_rate ?? 1));
  if (levels.length) {
    console.log('hardest levels (>= 5 plays, lowest win rate):');
    console.table(levels.slice(0, 10).map((l) => ({ pack: l.pack, level: l.level_id, plays: l.plays, win_rate: l.win_rate, nightmare: l.is_nightmare })));
  }
  const adoption = await stats.adoption(client);
  if (adoption.length) {
    console.log('downloadable pack adoption (all time):');
    console.table(adoption.map((a) => ({ key: a.key, type: a.level_type ?? CLASSIC, enabled: a.enabled, v: a.version, players: a.players, cleared: a.players_cleared, plays: a.plays })));
  }
  return 0;
}

export async function main(argv: string[]): Promise<number> {
  const { values: opts, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      env: { type: 'string' },
      key: { type: 'string' },
      title: { type: 'string' },
      version: { type: 'string' },
      'min-app-version': { type: 'string' },
      type: { type: 'string' },
      'level-type': { type: 'string' },
      sort: { type: 'string' },
      out: { type: 'string' },
      pack: { type: 'string' },
      from: { type: 'string' },
      to: { type: 'string' },
      limit: { type: 'string' },
      level: { type: 'string' },
      date: { type: 'string' },
      daily: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'yes-prod': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (opts['level-type'] !== undefined) {
    if (opts.type !== undefined && opts.type !== opts['level-type']) throw new CliError('--type and --level-type disagree');
    opts.type = opts['level-type'];
  }
  const [cmd, arg] = positionals;
  if (!cmd || opts.help) {
    console.log(USAGE);
    return cmd ? 0 : 2;
  }
  const need = (what: string) => {
    if (!arg) throw new CliError(`${cmd} needs ${what}\n${USAGE}`);
    return arg;
  };
  switch (cmd) {
    case 'validate':
      return cmdValidate(need('<dir|file.tar>'), opts);
    case 'publish':
      return cmdPublish(need('<dir|file.tar>'), opts);
    case 'list':
      return cmdList(opts);
    case 'enable':
      return cmdToggle(need('<key>'), true, opts);
    case 'disable':
      return cmdToggle(need('<key>'), false, opts);
    case 'audit':
      return cmdAudit(opts);
    case 'stats':
      return cmdStats(opts);
    case 'daily':
      return cmdDaily(opts);
    case 'daily-start':
      return cmdDailyStart(need('<key>'), opts);
    case 'daily-stop':
      return cmdDailySwitch('stop', opts);
    case 'daily-pause':
      return cmdDailySwitch('pause', opts);
    case 'daily-resume':
      return cmdDailySwitch('resume', opts);
    default:
      throw new CliError(`unknown command ${cmd}\n${USAGE}`);
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof CliError || e instanceof TypeError ? `error: ${(e as Error).message}` : e);
    process.exit(1);
  },
);
