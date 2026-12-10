// Minimal POSIX ustar reader/writer. Isomorphic: no Node or DOM APIs, so the
// browser dashboard and the Node CLI build byte-identical bundles.
//
// A pack bundle is an uncompressed ustar archive of flat, regular files
// (pack.json, index.json, <id>.json.gz). The writer is deterministic: fixed
// mtime/uid/gid/mode, entries in the order given, so the same input always
// gives the same bytes (and the same sha256).

export interface TarFile {
  name: string;
  data: Uint8Array;
}

export interface TarEntry extends TarFile {
  /** ustar typeflag: '0' regular file, '5' directory, 'x' pax header, ... */
  type: string;
}

export interface TarParseResult {
  entries: TarEntry[];
  problems: string[];
}

export const BLOCK = 512;
const enc = new TextEncoder();
const dec = new TextDecoder();

function writeString(buf: Uint8Array, offset: number, length: number, value: string): void {
  const bytes = enc.encode(value);
  if (bytes.length > length) throw new Error(`tar field too long: ${value}`);
  buf.set(bytes, offset);
}

function writeOctal(buf: Uint8Array, offset: number, length: number, value: number): void {
  // length-1 octal digits, zero padded, then NUL.
  const digits = value.toString(8).padStart(length - 1, '0');
  if (digits.length > length - 1) throw new Error(`tar numeric field overflow: ${value}`);
  writeString(buf, offset, length, digits + '\0');
}

function readString(buf: Uint8Array, offset: number, length: number): string {
  let end = offset;
  while (end < offset + length && buf[end] !== 0) end++;
  return dec.decode(buf.subarray(offset, end));
}

function readOctal(buf: Uint8Array, offset: number, length: number): number {
  const s = readString(buf, offset, length).trim();
  if (s === '') return 0;
  if (!/^[0-7]+$/.test(s)) return NaN;
  return parseInt(s, 8);
}

function checksum(header: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) {
    // The checksum field itself (148..155) counts as spaces.
    sum += i >= 148 && i < 156 ? 32 : header[i];
  }
  return sum;
}

/** Splits a path into ustar (prefix, name) parts. */
function splitName(path: string): [string, string] {
  if (enc.encode(path).length <= 100) return ['', path];
  const slash = path.lastIndexOf('/', path.length - 1);
  if (slash > 0) {
    const prefix = path.slice(0, slash);
    const name = path.slice(slash + 1);
    if (enc.encode(prefix).length <= 155 && enc.encode(name).length <= 100) return [prefix, name];
  }
  throw new Error(`tar path too long for ustar: ${path}`);
}

function header(file: TarFile, mtime: number): Uint8Array {
  const h = new Uint8Array(BLOCK);
  const [prefix, name] = splitName(file.name);
  writeString(h, 0, 100, name);
  writeOctal(h, 100, 8, 0o644); // mode
  writeOctal(h, 108, 8, 0); // uid
  writeOctal(h, 116, 8, 0); // gid
  writeOctal(h, 124, 12, file.data.length); // size
  writeOctal(h, 136, 12, mtime); // mtime
  h[156] = 0x30; // typeflag '0'
  writeString(h, 257, 6, 'ustar\0'); // magic
  writeString(h, 263, 2, '00'); // version
  writeString(h, 345, 155, prefix);
  // Checksum: 6 octal digits, NUL, space.
  const sum = checksum(h);
  writeString(h, 148, 8, sum.toString(8).padStart(6, '0') + '\0 ');
  return h;
}

/**
 * Builds an uncompressed ustar archive of regular files, in the given order.
 * `mtime` (seconds) defaults to 0 so output is reproducible.
 */
export function buildTar(files: TarFile[], mtime = 0): Uint8Array {
  const seen = new Set<string>();
  let total = BLOCK * 2; // end-of-archive marker
  for (const f of files) {
    if (seen.has(f.name)) throw new Error(`duplicate tar entry: ${f.name}`);
    seen.add(f.name);
    total += BLOCK + Math.ceil(f.data.length / BLOCK) * BLOCK;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const f of files) {
    out.set(header(f, mtime), offset);
    offset += BLOCK;
    out.set(f.data, offset);
    offset += Math.ceil(f.data.length / BLOCK) * BLOCK;
  }
  return out; // trailing two zero blocks are already zero
}

function isZeroBlock(buf: Uint8Array, offset: number): boolean {
  for (let i = offset; i < offset + BLOCK; i++) if (buf[i] !== 0) return false;
  return true;
}

/**
 * Reads a tar archive. Never throws on malformed input: problems are reported
 * and parsing stops at the first unreadable header.
 */
export function parseTar(bytes: Uint8Array): TarParseResult {
  const entries: TarEntry[] = [];
  const problems: string[] = [];
  if (bytes.length === 0) return { entries, problems: ['archive is empty'] };
  if (bytes.length % BLOCK !== 0) problems.push(`archive size ${bytes.length} is not a multiple of 512`);
  let offset = 0;
  let sawEnd = false;
  while (offset + BLOCK <= bytes.length) {
    if (isZeroBlock(bytes, offset)) {
      sawEnd = true;
      break;
    }
    const h = bytes.subarray(offset, offset + BLOCK);
    const stored = readOctal(h, 148, 8);
    if (Number.isNaN(stored) || stored !== checksum(h)) {
      problems.push(`bad header checksum at offset ${offset}`);
      break;
    }
    const magic = readString(h, 257, 6);
    if (magic !== 'ustar') problems.push(`entry at offset ${offset} is not ustar (magic "${magic}")`);
    const name = readString(h, 0, 100);
    const prefix = readString(h, 345, 155);
    const size = readOctal(h, 124, 12);
    if (Number.isNaN(size)) {
      problems.push(`bad size field for ${name}`);
      break;
    }
    const flag = h[156] === 0 ? '0' : String.fromCharCode(h[156]);
    const start = offset + BLOCK;
    const end = start + size;
    if (end > bytes.length) {
      problems.push(`entry ${name} is truncated`);
      break;
    }
    entries.push({ name: prefix ? `${prefix}/${name}` : name, type: flag, data: bytes.slice(start, end) });
    offset = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  if (!sawEnd) problems.push('archive has no end-of-archive marker');
  return { entries, problems };
}
