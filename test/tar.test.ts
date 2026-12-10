import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BLOCK, buildTar, parseTar } from '../src/lib/tar';
import { gunzip, gzip, isGzip, sha256Hex } from '../src/lib/bytes';

const enc = new TextEncoder();
const dec = new TextDecoder();

describe('tar', () => {
  it('round-trips files in order, padded to 512-byte blocks', () => {
    const files = [
      { name: 'pack.json', data: enc.encode('{"a":1}') },
      { name: 'empty.txt', data: new Uint8Array() },
      { name: '1.json.gz', data: new Uint8Array(600).fill(7) },
    ];
    const tar = buildTar(files);
    // 3 headers + data blocks (1 + 0 + 2) + 2 end blocks
    expect(tar.length).toBe(BLOCK * (3 + 3 + 2));
    const { entries, problems } = parseTar(tar);
    expect(problems).toEqual([]);
    expect(entries.map((e) => [e.name, e.type, e.data.length])).toEqual([
      ['pack.json', '0', 7],
      ['empty.txt', '0', 0],
      ['1.json.gz', '0', 600],
    ]);
    expect(dec.decode(entries[0].data)).toBe('{"a":1}');
    expect(entries[2].data.every((b) => b === 7)).toBe(true);
  });

  it('is deterministic', async () => {
    const files = [{ name: 'a', data: enc.encode('x') }];
    expect(await sha256Hex(buildTar(files))).toBe(await sha256Hex(buildTar(files)));
  });

  it('handles long paths with the ustar prefix field', () => {
    const name = `${'d'.repeat(120)}/file.json`;
    const { entries } = parseTar(buildTar([{ name, data: enc.encode('1') }]));
    expect(entries[0].name).toBe(name);
  });

  it('refuses duplicate names', () => {
    expect(() => buildTar([{ name: 'a', data: new Uint8Array() }, { name: 'a', data: new Uint8Array() }])).toThrow(/duplicate/);
  });

  it('reports corrupt headers and truncation instead of throwing', () => {
    const tar = buildTar([{ name: 'a', data: enc.encode('hello') }]);
    const bad = tar.slice();
    bad[0] = 'b'.charCodeAt(0); // checksum no longer matches
    expect(parseTar(bad).problems.join()).toMatch(/checksum/);
    expect(parseTar(tar.slice(0, BLOCK)).problems.join()).toMatch(/truncated/);
    expect(parseTar(new Uint8Array()).problems).toEqual(['archive is empty']);
  });

  it('is readable by the system tar, and reads archives made by it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tapout-tar-'));
    try {
      const ours = join(dir, 'ours.tar');
      writeFileSync(ours, buildTar([{ name: 'index.json', data: enc.encode('[]') }, { name: '1.json.gz', data: enc.encode('zz') }]));
      expect(execFileSync('tar', ['-tf', ours], { encoding: 'utf8' }).trim().split('\n')).toEqual(['index.json', '1.json.gz']);

      writeFileSync(join(dir, 'x.json'), '{"x":1}');
      const theirs = join(dir, 'theirs.tar');
      execFileSync('tar', ['--format', 'ustar', '-cf', theirs, '-C', dir, 'x.json']);
      const { entries } = parseTar(new Uint8Array(readFileSync(theirs)));
      expect(entries.map((e) => [e.name, dec.decode(e.data)])).toEqual([['x.json', '{"x":1}']]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('sha256 and gzip', () => {
  it('matches known SHA-256 vectors', async () => {
    expect(await sha256Hex(new Uint8Array())).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(await sha256Hex(enc.encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it('gzip round-trips and rejects non-gzip data', async () => {
    const z = await gzip(enc.encode('{"XSize":1}'));
    expect(isGzip(z)).toBe(true);
    expect(dec.decode(await gunzip(z))).toBe('{"XSize":1}');
    await expect(gunzip(enc.encode('plain'))).rejects.toThrow(/not gzip/);
  });
});
