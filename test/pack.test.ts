import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gzip } from '../src/lib/bytes';
import {
  buildAndValidatePack,
  checkLevel,
  checkTimings,
  detectLevelType,
  packJson,
  summarizeReport,
  planPublish,
  readPackJsonFromTar,
  validateMeta,
  type PackMeta,
} from '../src/lib/pack';
import { buildTar, parseTar, type TarFile } from '../src/lib/tar';

const enc = new TextEncoder();
// The real Rectangles pack lives in the private TapOut repo (sibling checkout
// ../TapOut). Skipped when it is not there, e.g. in this repo's CI.
const RECT = resolve(__dirname, '..', '..', 'TapOut', 'tapout_app', 'assets', 'levels', 'rect');
const meta: PackMeta = { key: 'test_pack', title: 'Test', version: 1, minAppVersion: 3 };

const level = (arrows: number[][], w = 4, h = 4) => ({ XSize: w, YSize: h, Arrows: arrows.map((Points) => ({ Points })) });

async function folder(index: unknown, levels: Record<string, unknown>, extra: TarFile[] = []): Promise<TarFile[]> {
  const files: TarFile[] = [{ name: 'export/index.json', data: enc.encode(JSON.stringify(index)) }];
  for (const [id, l] of Object.entries(levels)) {
    files.push({ name: `export/${id}.json.gz`, data: await gzip(enc.encode(JSON.stringify(l))) });
  }
  return [...files, ...extra];
}

const errors = (r: { issues: { level: string; message: string }[] }) => r.issues.filter((i) => i.level === 'error').map((i) => i.message);

describe('checkLevel', () => {
  it('accepts straight runs and corners', () => {
    expect(checkLevel(level([[0, 3], [4, 12, 13]])).problems).toEqual([]);
  });
  it('rejects overlap, diagonals, out-of-grid and bad shapes', () => {
    expect(checkLevel(level([[0, 2], [1, 5]])).problems.join()).toMatch(/overlaps/);
    expect(checkLevel(level([[0, 5]])).problems.join()).toMatch(/row or column/);
    expect(checkLevel(level([[0, 16]])).problems.join()).toMatch(/outside/);
    expect(checkLevel(level([[0]])).problems.join()).toMatch(/2\+ integers/);
    expect(checkLevel({ XSize: 0, YSize: 1, Arrows: [] }).problems.length).toBeGreaterThan(0);
    expect(checkLevel([]).problems).toEqual(['level is not a JSON object']);
  });
});

describe('validateMeta', () => {
  it('checks key, title, version and min app version', () => {
    expect(validateMeta(meta)).toEqual([]);
    expect(validateMeta({ ...meta, key: 'Bad-Key' })[0].message).toMatch(/must match/);
    expect(validateMeta({ ...meta, key: 'rect' })[0].message).toMatch(/bundled/);
    expect(validateMeta({ ...meta, title: ' ' })[0].message).toMatch(/title/);
    expect(validateMeta({ ...meta, version: 0 })[0].message).toMatch(/version/);
    expect(validateMeta({ ...meta, minAppVersion: 1.5 })[0].message).toMatch(/min_app_version/);
  });
});

describe('buildAndValidatePack', () => {
  it('builds a valid bundle from a folder: pack.json first, levels by id, Nightmare ids', async () => {
    const files = await folder(
      [
        { id: 10, name: 'b', difficulty: 4 },
        { id: 2, name: 'a', difficulty: 1 },
      ],
      { 2: level([[0, 1]]), 10: level([[0, 4]]) },
      [{ name: 'export/.DS_Store', data: new Uint8Array(1) }, { name: 'export/preview.png', data: new Uint8Array(1) }],
    );
    const r = await buildAndValidatePack({ kind: 'folder', files }, meta);
    expect(errors(r)).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.levelCount).toBe(2);
    expect(r.nightmareIds).toEqual([10]);
    expect(r.objectPath).toBe('test_pack/test_pack-v1.tar');
    expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(parseTar(r.tar).entries.map((e) => e.name)).toEqual(['pack.json', 'index.json', '2.json.gz', '10.json.gz']);
    expect(readPackJsonFromTar(r.tar)).toEqual({ key: 'test_pack', title: 'Test', version: 1, minAppVersion: 3 });
    // Classic bundles keep format 1 and no level_type.
    const pj = JSON.parse(new TextDecoder().decode(parseTar(r.tar).entries[0].data));
    expect(pj).toEqual({ format: 1, key: 'test_pack', title: 'Test', version: 1, level_count: 2, min_app_version: 3 });
    expect(r.levelType).toBe('001');
    expect(r.timings).toBeNull();
    expect(r.issues.some((i) => i.message.includes('preview.png'))).toBe(true);
  });

  it('reports index/file mismatches, duplicate ids, bad gzip and bad JSON', async () => {
    const files = await folder(
      [
        { id: 1, name: 'a', difficulty: 1 },
        { id: 1, name: 'dup', difficulty: 1 },
        { id: 2, name: 'missing', difficulty: 2 },
        { id: 3, name: 'x', difficulty: 9 },
      ],
      { 1: level([[0, 1]]), 7: level([[0, 1]]) },
      [
        { name: 'export/4.json.gz', data: enc.encode('not gzip') },
        { name: 'export/5.json.gz', data: await gzip(enc.encode('{nope')) },
      ],
    );
    const r = await buildAndValidatePack({ kind: 'folder', files }, meta);
    const e = errors(r).join('\n');
    expect(r.ok).toBe(false);
    expect(e).toMatch(/id 1 is listed twice/);
    expect(e).toMatch(/level 2 \(missing\) has no 2.json.gz/);
    expect(e).toMatch(/difficulty must be 1..4/);
    expect(e).toMatch(/7.json.gz is not listed/);
    expect(e).toMatch(/4.json.gz is not listed/);
  });

  it('decode errors are reported per level', async () => {
    const files: TarFile[] = [
      { name: 'index.json', data: enc.encode(JSON.stringify([{ id: 1, name: 'a', difficulty: 1 }, { id: 2, name: 'b', difficulty: 1 }])) },
      { name: '1.json.gz', data: enc.encode('not gzip') },
      { name: '2.json.gz', data: await gzip(enc.encode('{nope')) },
    ];
    const e = errors(await buildAndValidatePack({ kind: 'folder', files }, meta)).join('\n');
    expect(e).toMatch(/1.json.gz does not decode.*not gzip/);
    expect(e).toMatch(/2.json.gz does not decode/);
  });

  it('checks a ready tar: root-only regular files and a matching pack.json', async () => {
    const good = await buildAndValidatePack({ kind: 'folder', files: await folder([{ id: 1, name: 'a', difficulty: 1 }], { 1: level([[0, 1]]) }) }, meta);
    expect((await buildAndValidatePack({ kind: 'tar', bytes: good.tar }, meta)).ok).toBe(true);

    const wrongVersion = await buildAndValidatePack({ kind: 'tar', bytes: good.tar }, { ...meta, version: 2 });
    expect(errors(wrongVersion).join()).toMatch(/pack.json version 1 does not match/);

    const nested = buildTar(parseTar(good.tar).entries.map((e) => ({ name: `pack/${e.name}`, data: e.data })));
    expect(errors(await buildAndValidatePack({ kind: 'tar', bytes: nested }, meta)).join()).toMatch(/archive root/);

    const noPackJson = buildTar(parseTar(good.tar).entries.filter((e) => e.name !== 'pack.json'));
    expect(errors(await buildAndValidatePack({ kind: 'tar', bytes: noPackJson }, meta)).join()).toMatch(/pack.json is missing/);

    expect(errors(await buildAndValidatePack({ kind: 'tar', bytes: enc.encode('garbage') }, meta)).length).toBeGreaterThan(0);
  });

  it.skipIf(!existsSync(RECT))('validates the real Rectangles pack', async () => {
    const files = readdirSync(RECT).map((name) => ({ name, data: new Uint8Array(readFileSync(join(RECT, name))) }));
    const r = await buildAndValidatePack({ kind: 'folder', files }, { ...meta, key: 'rect_test' });
    expect(errors(r)).toEqual([]);
    expect(r.levelCount).toBe(100);
    expect(r.nightmareIds).toEqual([20, 40, 60, 80, 100]);
  });
});

describe('planPublish', () => {
  const report = { meta: { ...meta, version: 2 }, sha256: 'b'.repeat(64) };
  it('create / update / noop / reject', () => {
    expect(planPublish(null, report)).toEqual({ kind: 'create' });
    expect(planPublish({ key: 'k', version: 1, sha256: 'a'.repeat(64), enabled: true }, report)).toEqual({
      kind: 'update',
      fromVersion: 1,
      enabled: true,
    });
    expect(planPublish({ key: 'k', version: 2, sha256: 'b'.repeat(64), enabled: false }, report).kind).toBe('noop');
    expect(planPublish({ key: 'k', version: 2, sha256: 'a'.repeat(64), enabled: false }, report).kind).toBe('reject');
    expect(planPublish({ key: 'k', version: 3, sha256: 'a'.repeat(64), enabled: false }, report).kind).toBe('reject');
  });
});

describe('level type 002 (Time Attack)', () => {
  const ta = (start: number, cap = Math.round(start * 1.5)) => ({ start_ms: start, gain_ms: 1600, penalty_ms: 4000, cap_ms: cap });
  const taMeta: PackMeta = { key: 'ta_test', title: 'TA', version: 1, minAppVersion: 8, levelType: '002' };
  const taIndex = [
    { id: 1, name: 'e', difficulty: 1, arrows: 2, ta: ta(15000) },
    { id: 2, name: 'n', difficulty: 4, arrows: 1, ta: { start_ms: 15000, gain_ms: 1000, penalty_ms: 12000, cap_ms: 22500 } },
  ];
  const taLevels = { 1: level([[0, 1], [4, 5]]), 2: level([[0, 4]]) };

  it('checkTimings: ints > 0 and cap >= start', () => {
    expect(checkTimings(ta(15000))).toEqual([]);
    expect(checkTimings(undefined).join()).toMatch(/must be an object/);
    expect(checkTimings({ ...ta(15000), gain_ms: 1.5 }).join()).toMatch(/gain_ms must be a whole number/);
    expect(checkTimings({ ...ta(15000), penalty_ms: 0 }).join()).toMatch(/penalty_ms/);
    expect(checkTimings({ ...ta(15000), cap_ms: '22500' }).join()).toMatch(/cap_ms/);
    expect(checkTimings(ta(15000, 14000)).join()).toMatch(/below ta.start_ms/);
  });

  it('validateMeta: unknown types and min_app_version below 8', () => {
    expect(validateMeta(taMeta)).toEqual([]);
    expect(validateMeta({ ...taMeta, minAppVersion: 7 })[0].message).toMatch(/Time Attack \(002\) packs need min_app_version >= 8/);
    expect(validateMeta({ ...taMeta, levelType: '009' })[0].message).toMatch(/unknown/);
    expect(validateMeta({ ...taMeta, levelType: '2' })[0].message).toMatch(/three-digit/);
  });

  it('builds a format 2 bundle with level_type and summarizes timings per tier', async () => {
    const r = await buildAndValidatePack({ kind: 'folder', files: await folder(taIndex, taLevels) }, taMeta);
    expect(errors(r)).toEqual([]);
    const pj = JSON.parse(new TextDecoder().decode(parseTar(r.tar).entries[0].data));
    expect(pj).toEqual({ format: 2, key: 'ta_test', title: 'TA', version: 1, level_count: 2, min_app_version: 8, level_type: '002' });
    expect(readPackJsonFromTar(r.tar)?.levelType).toBe('002');
    expect(r.levelType).toBe('002');
    expect(r.timings).toEqual({
      '1': { levels: 1, start_ms: [15000, 15000], gain_ms: [1600, 1600], penalty_ms: [4000, 4000], cap_ms: [22500, 22500] },
      '4': { levels: 1, start_ms: [15000, 15000], gain_ms: [1000, 1000], penalty_ms: [12000, 12000], cap_ms: [22500, 22500] },
    });
    expect(summarizeReport(r)).toMatch(/type 002 Time Attack {2}\(bundle format 2\)/);
    expect(summarizeReport(r)).toMatch(/Nightmare .*start 15.0s .*-12.0s\/wrong/);
    // The ready tar re-validates as 002, but not as classic.
    expect((await buildAndValidatePack({ kind: 'tar', bytes: r.tar }, taMeta)).ok).toBe(true);
    const asClassic = await buildAndValidatePack({ kind: 'tar', bytes: r.tar }, { ...taMeta, levelType: '001' });
    expect(errors(asClassic).join()).toMatch(/level_type "002" does not match the chosen level type 001/);
  });

  it('rejects missing or bad ta, wrong arrows, low min app, and a format 1 bundle', async () => {
    const bad = [
      { id: 1, name: 'e', difficulty: 1, arrows: 3, ta: ta(15000) },
      { id: 2, name: 'n', difficulty: 4 },
      { id: 3, name: 'h', difficulty: 3, ta: ta(15000, 1000) },
    ];
    const r = await buildAndValidatePack(
      { kind: 'folder', files: await folder(bad, { ...taLevels, 3: level([[0, 1]]) }) },
      { ...taMeta, minAppVersion: 7 },
    );
    const e = errors(r).join('\n');
    expect(r.ok).toBe(false);
    expect(e).toMatch(/need min_app_version >= 8/);
    expect(e).toMatch(/\(id 2\): 002 Time Attack levels need "ta"/);
    expect(e).toMatch(/\(id 3\): ta.cap_ms 1000 is below ta.start_ms 15000/);
    expect(e).toMatch(/arrows 3 but 1.json.gz has 2 arrows/);

    const format1 = buildTar([
      { name: 'pack.json', data: packJson({ ...taMeta, levelType: '001' }, 2) },
      ...parseTar((await buildAndValidatePack({ kind: 'folder', files: await folder(taIndex, taLevels) }, taMeta)).tar).entries.slice(1),
    ]);
    const f1 = await buildAndValidatePack({ kind: 'tar', bytes: format1 }, taMeta);
    expect(errors(f1).join()).toMatch(/level_type "001" does not match/);
  });

  it('a format 2 manifest with the wrong format number is refused', async () => {
    const good = await buildAndValidatePack({ kind: 'folder', files: await folder(taIndex, taLevels) }, taMeta);
    const entries = parseTar(good.tar).entries;
    const pj = JSON.parse(new TextDecoder().decode(entries[0].data));
    const tar = buildTar([{ name: 'pack.json', data: enc.encode(JSON.stringify({ ...pj, format: 1 })) }, ...entries.slice(1)]);
    expect(errors(await buildAndValidatePack({ kind: 'tar', bytes: tar }, taMeta)).join()).toMatch(/format 1 is wrong for 002 Time Attack/);
  });

  it('classic packs: ta in index is only a warning; arrows mismatch is still an error', async () => {
    const r = await buildAndValidatePack({ kind: 'folder', files: await folder(taIndex, taLevels) }, meta);
    expect(errors(r)).toEqual([]);
    expect(r.issues.some((i) => /has Time Attack timings/.test(i.message))).toBe(true);
    const wrong = await buildAndValidatePack(
      { kind: 'folder', files: await folder([{ id: 1, name: 'a', difficulty: 1, arrows: 9 }], { 1: level([[0, 1]]) }) },
      meta,
    );
    expect(errors(wrong).join()).toMatch(/arrows 9 but 1.json.gz has 1 arrows/);
  });

  it('detectLevelType: pack.json, then index timings, then classic', async () => {
    expect(detectLevelType({ kind: 'folder', files: await folder(taIndex, taLevels) })).toEqual({ levelType: '002', source: 'index.json timings' });
    expect(detectLevelType({ kind: 'folder', files: await folder([{ id: 1, name: 'a', difficulty: 1 }], {}) })).toEqual({
      levelType: '001',
      source: 'default',
    });
    const withPj = await folder([{ id: 1, name: 'a', difficulty: 1 }], {}, [{ name: 'export/pack.json', data: enc.encode('{"level_type":"002"}') }]);
    expect(detectLevelType({ kind: 'folder', files: withPj })).toEqual({ levelType: '002', source: 'pack.json' });
    const classicTar = (await buildAndValidatePack({ kind: 'folder', files: await folder([{ id: 1, name: 'a', difficulty: 1 }], { 1: level([[0, 1]]) }) }, meta)).tar;
    expect(detectLevelType({ kind: 'tar', bytes: classicTar })).toEqual({ levelType: '001', source: 'pack.json' });
  });

  it('planPublish refuses a type change of an existing key', () => {
    const report = { meta: { ...taMeta, version: 2 }, sha256: 'b'.repeat(64) };
    expect(planPublish({ key: 'ta_test', version: 1, sha256: 'a'.repeat(64), enabled: true }, report)).toMatchObject({
      kind: 'reject',
      reason: expect.stringMatching(/is 001 Classic on the server/),
    });
    expect(planPublish({ key: 'ta_test', version: 1, sha256: 'a'.repeat(64), enabled: true, level_type: '002' }, report).kind).toBe('update');
  });
});
