// Level pack bundle: build + validate. Shared by the web dashboard and the CLI.
//
// Bundle layout (tapout_app/DOWNLOADABLE_LEVELS.md; level types: TIME_ATTACK.md section 14):
//   an uncompressed ustar archive of flat files
//     pack.json          {format, key, title, version, level_count, min_app_version[, level_type]}
//                        format 1 for classic ('001'), format 2 + level_type for any other type
//     index.json         [{id, name, difficulty[, arrows][, ta]}, ...]   (difficulty = tier 1..4)
//                        ta = {start_ms, gain_ms, penalty_ms, cap_ms}, required for Time Attack ('002')
//     <id>.json.gz       {XSize, YSize, Arrows: [{Points: [cell, ...]}, ...]}
//   stored at level-packs/<key>/<key>-v<version>.tar
//
// Whatever is given (a generator export folder or a ready .tar), validation
// always runs on the exact tar bytes that will be uploaded.

import { gunzip, sha256Hex } from './bytes';
import { buildTar, parseTar, type TarFile } from './tar';
import { CLASSIC, LEVEL_TYPE_ID_RE, LEVEL_TYPES, levelTypeInfo, levelTypeLabel } from './levelTypes';
import { DAILY_KEY_PREFIX, DAILY_KEY_RE, checkWeeklyOrder, dailyObjectPath } from './daily';

export const PACK_KEY_RE = /^[a-z0-9_]{1,40}$/;
export const MAX_BUNDLE_BYTES = 52_428_800; // level-packs bucket file_size_limit (50 MB)
/** Packs bundled inside the app (assets/levels/packs.json). A download must not reuse their keys. */
export const BUNDLED_PACK_KEYS = ['rect'];
export const NIGHTMARE_TIER = 4;
const MAX_GRID = 200;

export interface PackMeta {
  key: string;
  title: string;
  version: number;
  minAppVersion: number;
  /** Level type id ('001' classic when missing). See levelTypes.ts. */
  levelType?: string;
}

/** Time Attack clock values of one level (index.json `ta`, integer ms). */
export interface TaTimings {
  start_ms: number;
  gain_ms: number;
  penalty_ms: number;
  cap_ms: number;
}

export const TA_FIELDS = ['start_ms', 'gain_ms', 'penalty_ms', 'cap_ms'] as const;

/** Per tier: how many levels and the [min, max] of each timing (ms). */
export type TimingSummary = Record<string, { levels: number } & Record<(typeof TA_FIELDS)[number], [number, number]>>;

export interface Issue {
  level: 'error' | 'warning';
  message: string;
  file?: string;
}

export interface LevelSummary {
  id: number;
  name: string;
  tier: number;
  width: number;
  height: number;
  arrows: number;
  ta?: TaTimings;
}

export interface PackReport {
  ok: boolean;
  issues: Issue[];
  meta: PackMeta;
  objectPath: string;
  sha256: string;
  sizeBytes: number;
  levelCount: number;
  tierCounts: Record<string, number>;
  nightmareIds: number[];
  levels: LevelSummary[];
  /** Level type the bundle was built / checked as. */
  levelType: string;
  /** Time Attack timings per tier (types that need timings), else null. */
  timings: TimingSummary | null;
  /** The bytes to upload. Empty when the input could not be bundled. */
  tar: Uint8Array;
}

export type PackInput =
  | { kind: 'folder'; files: TarFile[] }
  | { kind: 'tar'; bytes: Uint8Array };

export function objectPathFor(key: string, version: number): string {
  return `${key}/${key}-v${version}.tar`;
}

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

function parseJson(data: Uint8Array): unknown {
  return JSON.parse(textDecoder.decode(data));
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** What a pack is published as: a downloadable level pack, or a Daily Challenge pack (daily.ts). */
export interface PackKind {
  daily?: boolean;
}

/** Checks the publish parameters alone (no files). */
export function validateMeta(meta: PackMeta, kind: PackKind = {}): Issue[] {
  const issues: Issue[] = [];
  const err = (message: string) => issues.push({ level: 'error', message });
  if (kind.daily) {
    if (!DAILY_KEY_RE.test(meta.key)) err(`daily pack key "${meta.key}" must match ${DAILY_KEY_RE} (start with ${DAILY_KEY_PREFIX}; lowercase letters, digits, _; max 40)`);
  } else if (!PACK_KEY_RE.test(meta.key)) err(`key "${meta.key}" must match ${PACK_KEY_RE} (lowercase letters, digits, _; max 40)`);
  else if (meta.key.startsWith(DAILY_KEY_PREFIX)) err(`key "${meta.key}" starts with ${DAILY_KEY_PREFIX}, which is kept for Daily Challenge packs; upload it on the Daily page or pick another key`);
  if (BUNDLED_PACK_KEYS.includes(meta.key)) err(`key "${meta.key}" is a pack bundled in the app; pick another key`);
  if (!meta.title || !meta.title.trim()) err('title is required');
  else if (meta.title.length > 80) err('title is longer than 80 characters');
  if (!isInt(meta.version) || meta.version < 1) err('version must be an integer >= 1');
  if (!isInt(meta.minAppVersion) || meta.minAppVersion < 1) err('min_app_version must be an integer >= 1 (an Android build number)');
  const typeId = meta.levelType ?? CLASSIC;
  const type = levelTypeInfo(typeId);
  if (!LEVEL_TYPE_ID_RE.test(typeId)) err(`level type "${typeId}" must be a three-digit id like 001 or 002`);
  else if (!type) err(`level type ${typeId} is unknown; known types: ${Object.values(LEVEL_TYPES).map((t) => `${t.id} ${t.name}`).join(', ')}`);
  else if (isInt(meta.minAppVersion) && meta.minAppVersion < type.minAppVersion) {
    err(`${type.name} (${type.id}) packs need min_app_version >= ${type.minAppVersion} (the first app build that plays them); got ${meta.minAppVersion}`);
  }
  return issues;
}

/** Cells covered by one arrow: its corner points joined by straight runs. */
function arrowCells(points: number[], width: number): number[] | string {
  const cells: number[] = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const ax = a % width, ay = Math.floor(a / width);
    const bx = b % width, by = Math.floor(b / width);
    if (a === b) return `repeats point ${a}`;
    if (ax !== bx && ay !== by) return `points ${a} -> ${b} are not in one row or column`;
    const steps = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
    const dx = Math.sign(bx - ax), dy = Math.sign(by - ay);
    for (let s = 1; s <= steps; s++) cells.push((ay + dy * s) * width + (ax + dx * s));
  }
  return cells;
}

/** Validates one decoded level file. Returns problems (empty when fine). */
export function checkLevel(level: unknown): { problems: string[]; width: number; height: number; arrows: number } {
  const problems: string[] = [];
  const out = { problems, width: 0, height: 0, arrows: 0 };
  if (typeof level !== 'object' || level === null || Array.isArray(level)) {
    problems.push('level is not a JSON object');
    return out;
  }
  const l = level as Record<string, unknown>;
  const w = l.XSize, h = l.YSize, arrows = l.Arrows;
  if (!isInt(w) || w < 1 || w > MAX_GRID) problems.push(`XSize must be an integer 1..${MAX_GRID}`);
  if (!isInt(h) || h < 1 || h > MAX_GRID) problems.push(`YSize must be an integer 1..${MAX_GRID}`);
  if (!Array.isArray(arrows) || arrows.length === 0) problems.push('Arrows must be a non-empty array');
  if (problems.length) return out;
  const width = w as number, height = h as number, list = arrows as unknown[];
  out.width = width;
  out.height = height;
  out.arrows = list.length;
  const used = new Set<number>();
  list.forEach((arrow, i) => {
    const pts = (arrow as { Points?: unknown })?.Points;
    if (!Array.isArray(pts) || pts.length < 2 || !pts.every(isInt)) {
      problems.push(`arrow ${i}: Points must be 2+ integers`);
      return;
    }
    if (pts.some((p) => p < 0 || p >= width * height)) {
      problems.push(`arrow ${i}: point outside the ${width}x${height} grid`);
      return;
    }
    const cells = arrowCells(pts, width);
    if (typeof cells === 'string') {
      problems.push(`arrow ${i}: ${cells}`);
      return;
    }
    for (const c of cells) {
      if (used.has(c)) {
        problems.push(`arrow ${i}: overlaps another arrow at cell ${c}`);
        return;
      }
      used.add(c);
    }
  });
  return out;
}

function baseName(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1];
}

/** Junk an OS or a zip tool adds to folders. Skipped with a warning. */
function isJunk(name: string): boolean {
  const b = baseName(name);
  return b.startsWith('.') || b === 'Thumbs.db' || b === 'desktop.ini';
}

/** pack.json contents for a bundle. */
export function packJson(meta: PackMeta, levelCount: number): Uint8Array {
  const typeId = meta.levelType ?? CLASSIC;
  const manifest: Record<string, unknown> = {
    format: levelTypeInfo(typeId)?.bundleFormat ?? 2,
    key: meta.key,
    title: meta.title,
    version: meta.version,
    level_count: levelCount,
    min_app_version: meta.minAppVersion,
  };
  // Classic bundles stay byte-for-byte what they were (format 1, no level_type).
  if (typeId !== CLASSIC) manifest.level_type = typeId;
  return textEncoder.encode(JSON.stringify(manifest, null, 2) + '\n');
}

/**
 * Turns a generator export folder (index.json + <id>.json.gz, optionally an
 * old pack.json) into bundle files in a fixed order: pack.json, index.json,
 * then levels by id. Unrelated files are left out and reported.
 */
export function folderToBundleFiles(files: TarFile[], meta: PackMeta): { files: TarFile[]; issues: Issue[] } {
  const issues: Issue[] = [];
  const byName = new Map<string, TarFile>();
  for (const f of files) {
    if (isJunk(f.name)) continue;
    const name = baseName(f.name);
    // "file" or "<picked folder>/file" only; anything in a subfolder is not part of the pack.
    if (f.name.replace(/^\.\//, '').split('/').length > 2) {
      issues.push({ level: 'warning', message: `ignored (in a subfolder): ${f.name}`, file: f.name });
      continue;
    }
    if (name === 'index.json' || name === 'pack.json' || /^\d+\.json\.gz$/.test(name)) {
      if (byName.has(name)) {
        issues.push({ level: 'error', message: `two files named ${name} in the folder`, file: name });
        continue;
      }
      byName.set(name, { name, data: f.data });
    } else {
      issues.push({ level: 'warning', message: `ignored (not part of a pack): ${f.name}`, file: f.name });
    }
  }
  let count = 0;
  const index = byName.get('index.json');
  if (index) {
    try {
      const parsed = parseJson(index.data);
      if (Array.isArray(parsed)) count = parsed.length;
    } catch {
      /* reported by validateBundle */
    }
  }
  if (byName.has('pack.json')) {
    issues.push({ level: 'warning', message: 'existing pack.json replaced by the publish parameters (key, title, version, min app build and the chosen level type / format)', file: 'pack.json' });
  }
  const levels = [...byName.values()]
    .filter((f) => f.name.endsWith('.json.gz'))
    .sort((a, b) => parseInt(a.name, 10) - parseInt(b.name, 10));
  const ordered: TarFile[] = [{ name: 'pack.json', data: packJson(meta, count) }];
  if (index) ordered.push(index);
  ordered.push(...levels);
  return { files: ordered, issues };
}

interface IndexEntry {
  id: number;
  name: string;
  difficulty: number;
  arrows?: number;
  ta?: TaTimings;
}

/** Problems with one index entry's `ta` (empty when fine). */
export function checkTimings(ta: unknown): string[] {
  if (typeof ta !== 'object' || ta === null || Array.isArray(ta)) return ['ta must be an object {start_ms, gain_ms, penalty_ms, cap_ms}'];
  const t = ta as Record<string, unknown>;
  const problems: string[] = [];
  for (const f of TA_FIELDS) {
    if (!isInt(t[f]) || (t[f] as number) <= 0) problems.push(`ta.${f} must be a whole number of ms > 0 (got ${JSON.stringify(t[f])})`);
  }
  if (!problems.length && (t.cap_ms as number) < (t.start_ms as number)) {
    problems.push(`ta.cap_ms ${String(t.cap_ms)} is below ta.start_ms ${String(t.start_ms)} (the bank cannot start above its cap)`);
  }
  return problems;
}

/** Per tier min / max of every timing, for the report. */
export function summarizeTimings(levels: LevelSummary[]): TimingSummary {
  const out: TimingSummary = {};
  for (const l of levels) {
    if (!l.ta) continue;
    const key = String(l.tier);
    const row = (out[key] ??= {
      levels: 0,
      start_ms: [Infinity, -Infinity],
      gain_ms: [Infinity, -Infinity],
      penalty_ms: [Infinity, -Infinity],
      cap_ms: [Infinity, -Infinity],
    });
    row.levels++;
    for (const f of TA_FIELDS) row[f] = [Math.min(row[f][0], l.ta[f]), Math.max(row[f][1], l.ta[f])];
  }
  return out;
}

export type LevelTypeSource = 'pack.json' | 'index.json timings' | 'default';

/**
 * Best guess of an input's level type, for prefilling the CLI / UI choice:
 * a pack.json `level_type` (or `type`), else '002' when every index.json
 * entry has `ta` timings, else '001'. The choice is still validated.
 */
export function detectLevelType(input: PackInput): { levelType: string; source: LevelTypeSource } {
  let files: { name: string; data: Uint8Array }[];
  if (input.kind === 'folder') files = input.files.map((f) => ({ name: baseName(f.name), data: f.data }));
  else {
    try {
      files = parseTar(input.bytes).entries;
    } catch {
      files = [];
    }
  }
  const pj = files.find((f) => f.name === 'pack.json');
  if (pj) {
    try {
      const v = parseJson(pj.data) as Record<string, unknown>;
      const t = v?.level_type ?? v?.type;
      if (typeof t === 'string' && t) return { levelType: t, source: 'pack.json' };
      if (input.kind === 'tar') return { levelType: CLASSIC, source: 'pack.json' };
    } catch {
      /* reported by validation */
    }
  }
  const ix = files.find((f) => f.name === 'index.json');
  if (ix) {
    try {
      const v = parseJson(ix.data);
      if (Array.isArray(v) && v.length && v.every((e) => typeof e === 'object' && e !== null && 'ta' in e)) {
        return { levelType: '002', source: 'index.json timings' };
      }
    } catch {
      /* reported by validation */
    }
  }
  return { levelType: CLASSIC, source: 'default' };
}

/** Validates the files of a bundle (from a parsed tar). */
export async function validateBundleEntries(
  entries: { name: string; type: string; data: Uint8Array }[],
  meta: PackMeta,
): Promise<{ issues: Issue[]; levels: LevelSummary[] }> {
  const issues: Issue[] = [];
  const levels: LevelSummary[] = [];
  const err = (message: string, file?: string) => issues.push({ level: 'error', message, file });
  const warn = (message: string, file?: string) => issues.push({ level: 'warning', message, file });
  const typeId = meta.levelType ?? CLASSIC;
  const type = levelTypeInfo(typeId);
  const typeName = levelTypeLabel(typeId);

  const files = new Map<string, Uint8Array>();
  for (const e of entries) {
    if (e.type !== '0') {
      err(`only regular files are allowed in a bundle (entry "${e.name}" has type '${e.type}'); rebuild it from the folder`, e.name);
      continue;
    }
    if (e.name.includes('/')) {
      err(`bundle files must be at the archive root, found "${e.name}"; rebuild it from the folder`, e.name);
      continue;
    }
    if (files.has(e.name)) err(`duplicate entry ${e.name}`, e.name);
    files.set(e.name, e.data);
  }

  // pack.json
  const pj = files.get('pack.json');
  if (!pj) err('pack.json is missing', 'pack.json');
  let packInfo: Record<string, unknown> | null = null;
  if (pj) {
    try {
      const v = parseJson(pj);
      if (typeof v !== 'object' || v === null || Array.isArray(v)) err('pack.json is not an object', 'pack.json');
      else packInfo = v as Record<string, unknown>;
    } catch (e) {
      err(`pack.json is not valid JSON: ${(e as Error).message}`, 'pack.json');
    }
  }

  // index.json
  const ix = files.get('index.json');
  const index: IndexEntry[] = [];
  if (!ix) err('index.json is missing', 'index.json');
  else {
    try {
      const v = parseJson(ix);
      if (!Array.isArray(v)) err('index.json must be a JSON array', 'index.json');
      else if (v.length === 0) err('index.json lists no levels', 'index.json');
      else {
        const ids = new Set<number>();
        const names = new Set<string>();
        v.forEach((raw, i) => {
          const e = raw as Partial<IndexEntry>;
          if (!isInt(e?.id) || e.id < 1) return err(`index.json[${i}]: id must be an integer >= 1`, 'index.json');
          if (typeof e.name !== 'string' || !e.name) return err(`index.json[${i}] (id ${e.id}): name must be a non-empty string`, 'index.json');
          if (!isInt(e.difficulty) || e.difficulty < 1 || e.difficulty > 4) {
            return err(`index.json[${i}] (id ${e.id}): difficulty must be 1..4`, 'index.json');
          }
          if (ids.has(e.id)) return err(`index.json: id ${e.id} is listed twice`, 'index.json');
          if (e.arrows !== undefined && (!isInt(e.arrows) || e.arrows < 1)) {
            err(`index.json[${i}] (id ${e.id}): arrows must be an integer >= 1 when present`, 'index.json');
          }
          if (type?.needsTimings) {
            if (e.ta === undefined) {
              err(`index.json[${i}] (id ${e.id}): ${typeName} levels need "ta": {start_ms, gain_ms, penalty_ms, cap_ms} (TIME_ATTACK.md 14.3); regenerate with the level generator's --level-type ${typeId}`, 'index.json');
            } else {
              for (const p of checkTimings(e.ta)) err(`index.json[${i}] (id ${e.id}): ${p}`, 'index.json');
            }
          }
          ids.add(e.id);
          if (names.has(e.name)) warn(`index.json: name ${e.name} is used twice`, 'index.json');
          names.add(e.name);
          index.push(e as IndexEntry);
        });
      }
    } catch (e) {
      err(`index.json is not valid JSON: ${(e as Error).message}`, 'index.json');
    }
  }

  if (packInfo) {
    if (packInfo.key !== meta.key) err(`pack.json key "${String(packInfo.key)}" does not match the publish key "${meta.key}"`, 'pack.json');
    if (packInfo.version !== meta.version) {
      err(`pack.json version ${String(packInfo.version)} does not match the publish version ${meta.version}`, 'pack.json');
    }
    // level_count (ours) or count (packs.json style); checked when present.
    const count = packInfo.level_count ?? packInfo.count;
    if (count === undefined) warn('pack.json has no level_count', 'pack.json');
    else if (index.length && count !== index.length) {
      err(`pack.json level_count ${String(count)} does not match index.json (${index.length})`, 'pack.json');
    }
    if (packInfo.min_app_version !== undefined && packInfo.min_app_version !== meta.minAppVersion) {
      warn(`pack.json min_app_version ${String(packInfo.min_app_version)} differs from the publish value ${meta.minAppVersion}`, 'pack.json');
    }
    const bundleType = packInfo.level_type ?? CLASSIC;
    if (bundleType !== typeId) {
      err(`pack.json level_type ${JSON.stringify(bundleType)} does not match the chosen level type ${typeId}; rebuild the bundle or pick type ${String(bundleType)}`, 'pack.json');
    }
    const format = packInfo.format ?? 1;
    if (type && format !== type.bundleFormat) {
      err(`pack.json format ${String(format)} is wrong for ${typeName} packs (needs format ${type.bundleFormat}); rebuild the bundle from the folder`, 'pack.json');
    }
  }

  // Levels: every index entry has a file; every file has an entry.
  const expected = new Set(index.map((e) => `${e.id}.json.gz`));
  for (const name of files.keys()) {
    if (name === 'pack.json' || name === 'index.json') continue;
    if (!expected.has(name)) err(`${name} is not listed in index.json`, name);
  }
  for (const e of index) {
    const file = `${e.id}.json.gz`;
    const data = files.get(file);
    if (!data) {
      err(`level ${e.id} (${e.name}) has no ${file}`, file);
      continue;
    }
    let level: unknown;
    try {
      level = parseJson(await gunzip(data));
    } catch (ex) {
      err(`${file} does not decode (gzip + JSON): ${(ex as Error).message}`, file);
      continue;
    }
    const res = checkLevel(level);
    for (const p of res.problems) err(`${file}: ${p}`, file);
    if (e.arrows !== undefined && isInt(e.arrows) && !res.problems.length && e.arrows !== res.arrows) {
      err(`index.json (id ${e.id}): arrows ${e.arrows} but ${file} has ${res.arrows} arrows; the timings were computed for the wrong board`, 'index.json');
    }
    const ta = type?.needsTimings && e.ta !== undefined && checkTimings(e.ta).length === 0 ? (e.ta as TaTimings) : undefined;
    levels.push({ id: e.id, name: e.name, tier: e.difficulty, width: res.width, height: res.height, arrows: res.arrows, ...(ta ? { ta } : {}) });
  }
  levels.sort((a, b) => a.id - b.id);
  return { issues, levels };
}

/** Full validation of a pack input against the publish parameters. */
export async function buildAndValidatePack(input: PackInput, meta: PackMeta, kind: PackKind = {}): Promise<PackReport> {
  const issues: Issue[] = [...validateMeta(meta, kind)];
  let tar: Uint8Array = new Uint8Array();
  if (input.kind === 'folder') {
    const res = folderToBundleFiles(input.files, meta);
    issues.push(...res.issues);
    try {
      tar = buildTar(res.files);
    } catch (e) {
      issues.push({ level: 'error', message: `could not build the archive: ${(e as Error).message}` });
    }
  } else {
    tar = input.bytes;
  }

  let levels: LevelSummary[] = [];
  if (tar.length) {
    const parsed = parseTar(tar);
    for (const p of parsed.problems) issues.push({ level: 'error', message: `archive: ${p}` });
    const res = await validateBundleEntries(parsed.entries, meta);
    issues.push(...res.issues);
    levels = res.levels;
  }
  if (tar.length > MAX_BUNDLE_BYTES) {
    issues.push({ level: 'error', message: `bundle is ${tar.length} bytes; the level-packs bucket allows ${MAX_BUNDLE_BYTES}` });
  }

  const tierCounts: Record<string, number> = { '1': 0, '2': 0, '3': 0, '4': 0 };
  for (const l of levels) tierCounts[String(l.tier)] = (tierCounts[String(l.tier)] ?? 0) + 1;
  const nightmareIds = levels.filter((l) => l.tier === NIGHTMARE_TIER).map((l) => l.id);
  if (kind.daily) {
    for (const message of checkWeeklyOrder(levels)) issues.push({ level: 'error', message });
  } else if (levels.length && nightmareIds.length === 0) {
    issues.push({ level: 'warning', message: 'no Nightmare (tier 4) levels: no 50-coin grants in this pack' });
  }
  const levelType = meta.levelType ?? CLASSIC;
  const needsTimings = levelTypeInfo(levelType)?.needsTimings ?? false;
  if (!needsTimings && detectLevelType(input).source === 'index.json timings') {
    issues.push({
      level: 'warning',
      message: `index.json has Time Attack timings ("ta") but the pack is ${levelTypeLabel(levelType)}; choose type 002 if it is a Time Attack pack`,
    });
  }

  return {
    ok: !issues.some((i) => i.level === 'error'),
    issues,
    meta,
    objectPath: kind.daily ? dailyObjectPath(meta.key, meta.version) : objectPathFor(meta.key, meta.version),
    sha256: tar.length ? await sha256Hex(tar) : '',
    sizeBytes: tar.length,
    levelCount: levels.length,
    tierCounts,
    nightmareIds,
    levels,
    levelType,
    timings: needsTimings ? summarizeTimings(levels) : null,
    tar,
  };
}

/** Reads publish parameters back out of a ready bundle's pack.json (for prefilling forms). */
export function readPackJsonFromTar(bytes: Uint8Array): Partial<PackMeta> | null {
  const { entries } = parseTar(bytes);
  const pj = entries.find((e) => e.name === 'pack.json');
  if (!pj) return null;
  try {
    const v = parseJson(pj.data) as Record<string, unknown>;
    return {
      key: typeof v.key === 'string' ? v.key : undefined,
      title: typeof v.title === 'string' ? v.title : undefined,
      version: isInt(v.version) ? v.version : undefined,
      minAppVersion: isInt(v.min_app_version) ? v.min_app_version : undefined,
      levelType: typeof v.level_type === 'string' ? v.level_type : undefined,
    };
  } catch {
    return null;
  }
}

export interface ExistingPack {
  key: string;
  version: number;
  sha256: string;
  enabled: boolean;
  /** Missing on a server without the level-type migration: classic. */
  level_type?: string;
}

export type PublishPlan =
  | { kind: 'create' }
  | { kind: 'update'; fromVersion: number; enabled: boolean }
  | { kind: 'noop'; reason: string }
  | { kind: 'reject'; reason: string };

/** Decides what a publish does given the row already on the server (if any). */
export function planPublish(existing: ExistingPack | null, report: Pick<PackReport, 'meta' | 'sha256'>): PublishPlan {
  if (!existing) return { kind: 'create' };
  const have = existing.level_type ?? CLASSIC;
  const want = report.meta.levelType ?? CLASSIC;
  if (have !== want) {
    return {
      kind: 'reject',
      reason: `pack ${existing.key} is ${levelTypeLabel(have)} on the server; a pack's type cannot change (publish ${levelTypeLabel(want)} under a new key)`,
    };
  }
  const v = report.meta.version;
  if (v < existing.version) {
    return { kind: 'reject', reason: `version ${v} is older than the published version ${existing.version}` };
  }
  if (v === existing.version) {
    return existing.sha256 === report.sha256
      ? { kind: 'noop', reason: `version ${v} with this exact content is already published` }
      : { kind: 'reject', reason: `version ${v} is already published with different content; bump --version (the app caches bundles by version)` };
  }
  return { kind: 'update', fromVersion: existing.version, enabled: existing.enabled };
}

export const TIER_NAMES: Record<string, string> = { '1': 'Easy', '2': 'Medium', '3': 'Hard', '4': 'Nightmare' };

const secs = (ms: number) => `${(ms / 1000).toFixed(3).replace(/0{1,2}$/, '')}s`;
/** "15.0s" or "15.0-24.5s". */
export function msRange([lo, hi]: [number, number]): string {
  return lo === hi ? secs(lo) : `${secs(lo)}-${secs(hi)}`;
}

/** One line per tier: start / gain / penalty / cap ranges. */
export function timingLines(t: TimingSummary): string[] {
  return Object.keys(t)
    .sort()
    .map((tier) => {
      const r = t[tier];
      return `${(TIER_NAMES[tier] ?? `tier ${tier}`).padEnd(9)} ${String(r.levels).padStart(3)} levels  start ${msRange(r.start_ms)}  +${msRange(r.gain_ms)}/correct  -${msRange(r.penalty_ms)}/wrong  cap ${msRange(r.cap_ms)}`;
    });
}

export function summarizeReport(r: PackReport): string {
  const t = r.tierCounts;
  const type = levelTypeInfo(r.levelType);
  return [
    `pack ${r.meta.key} v${r.meta.version} "${r.meta.title}" (min app build ${r.meta.minAppVersion})`,
    `type ${levelTypeLabel(r.levelType)}  (bundle format ${type?.bundleFormat ?? '?'})`,
    `levels ${r.levelCount}  (Easy ${t['1']}, Medium ${t['2']}, Hard ${t['3']}, Nightmare ${t['4']})`,
    `nightmare ids ${r.nightmareIds.join(', ') || '-'}`,
    ...(r.timings ? ['timings (per tier, min-max):', ...timingLines(r.timings).map((l) => `  ${l}`)] : []),
    `bundle ${r.sizeBytes} bytes  sha256 ${r.sha256 || '-'}`,
    `object level-packs/${r.objectPath}`,
  ].join('\n');
}
