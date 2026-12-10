// Loads the env file for a mode, shared by vite.config.ts and the CLI.
//
// Order (later wins): .env, .env.local, .env.<mode>, .env.<mode>.local, then
// real environment variables. When neither .env.<mode> nor .env.<mode>.local
// exists, .env.<mode>.example is used instead (so `npm run build:uat` works
// out of the box; the PROD example only holds placeholders, which the env
// guard rejects at runtime).

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  return out;
}

export interface LoadedEnv {
  values: Record<string, string>;
  files: string[];
  usedExample: boolean;
}

export function loadModeEnv(mode: string, dir: string, prefixes = ['VITE_', 'TAPOUT_']): LoadedEnv {
  const files: string[] = [];
  const values: Record<string, string> = {};
  const modeFiles = [`.env.${mode}`, `.env.${mode}.local`];
  const usedExample = !modeFiles.some((f) => existsSync(join(dir, f)));
  const names = ['.env', '.env.local', ...(usedExample ? [`.env.${mode}.example`] : modeFiles)];
  for (const name of names) {
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    files.push(name);
    Object.assign(values, parseDotenv(readFileSync(path, 'utf8')));
  }
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && prefixes.some((p) => k.startsWith(p))) values[k] = v;
  }
  for (const k of Object.keys(values)) if (!prefixes.some((p) => k.startsWith(p))) delete values[k];
  return { values, files, usedExample };
}
