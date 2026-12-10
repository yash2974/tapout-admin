import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadModeEnv, parseDotenv } from '../cli/envfiles';
import { toCsv } from '../src/lib/api';
import { cliProdGuard, confirmationMatches, confirmationPhrase, keyProblems, resolveEnv } from '../src/lib/env';

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (payload: object) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64(payload)}.sig`;
const LOCAL_ANON = jwt({ iss: 'supabase-demo', role: 'anon' });
const REF = 'abcdefghijklmnopqrst';
const PROD_ANON = jwt({ iss: 'supabase', ref: REF, role: 'anon' });

describe('resolveEnv', () => {
  it('accepts UAT on loopback and PROD on https with an anon key', () => {
    const uat = resolveEnv('uat', { VITE_TAPOUT_ENV: 'uat', VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_ANON_KEY: LOCAL_ANON });
    expect(uat).toMatchObject({ ok: true, config: { name: 'uat', supabaseUrl: 'http://127.0.0.1:54321' } });
    const prod = resolveEnv('prod', {
      VITE_TAPOUT_ENV: 'prod',
      VITE_SUPABASE_URL: `https://${REF}.supabase.co/`,
      VITE_SUPABASE_ANON_KEY: PROD_ANON,
    });
    expect(prod).toMatchObject({ ok: true, config: { name: 'prod', projectRef: REF, supabaseUrl: `https://${REF}.supabase.co` } });
    expect(resolveEnv('prod', { VITE_TAPOUT_ENV: 'prod', VITE_SUPABASE_URL: `https://${REF}.supabase.co`, VITE_SUPABASE_ANON_KEY: 'sb_publishable_abc' }).ok).toBe(true);
  });

  const errs = (mode: string | undefined, raw: Record<string, string>) => {
    const r = resolveEnv(mode, raw);
    return r.ok ? [] : r.errors;
  };

  it('UAT can never point at a cloud project', () => {
    expect(errs('uat', { VITE_TAPOUT_ENV: 'uat', VITE_SUPABASE_URL: `https://${REF}.supabase.co`, VITE_SUPABASE_ANON_KEY: PROD_ANON }).join()).toMatch(
      /UAT must use the local/,
    );
  });

  it('PROD cannot be loopback or plain http', () => {
    expect(errs('prod', { VITE_TAPOUT_ENV: 'prod', VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_ANON_KEY: LOCAL_ANON }).join()).toMatch(
      /must not point at a local/,
    );
    expect(errs('prod', { VITE_TAPOUT_ENV: 'prod', VITE_SUPABASE_URL: `http://${REF}.supabase.co`, VITE_SUPABASE_ANON_KEY: PROD_ANON }).join()).toMatch(/https/);
  });

  it('mode and VITE_TAPOUT_ENV must agree', () => {
    expect(errs('prod', { VITE_TAPOUT_ENV: 'uat', VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_ANON_KEY: LOCAL_ANON }).join()).toMatch(
      /does not match/,
    );
    expect(errs(undefined, { VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_ANON_KEY: LOCAL_ANON }).join()).toMatch(/VITE_TAPOUT_ENV/);
  });

  it('refuses service-role and secret keys, placeholders and mismatched projects', () => {
    expect(keyProblems(jwt({ role: 'service_role' })).join()).toMatch(/SERVICE ROLE/);
    expect(keyProblems('sb_secret_abc').join()).toMatch(/SECRET/);
    expect(keyProblems('paste-the-anon-key-here').join()).toMatch(/placeholder/);
    expect(keyProblems('').join()).toMatch(/not set/);
    expect(keyProblems('random').join()).toMatch(/neither/);
    expect(
      errs('prod', {
        VITE_TAPOUT_ENV: 'prod',
        VITE_SUPABASE_URL: 'https://zzzzzzzzzzzzzzzzzzzz.supabase.co',
        VITE_SUPABASE_ANON_KEY: PROD_ANON,
      }).join(),
    ).toMatch(/belongs to project/);
    expect(errs('prod', { VITE_TAPOUT_ENV: 'prod', VITE_SUPABASE_URL: 'https://YOUR-PROJECT-REF.supabase.co', VITE_SUPABASE_ANON_KEY: PROD_ANON }).join()).toMatch(
      /placeholder/,
    );
  });
});

describe('confirmation and CLI guards', () => {
  it('PROD needs the pack key typed for every write; UAT only for delete', () => {
    for (const a of ['enable', 'disable', 'edit', 'delete', 'upload'] as const) expect(confirmationPhrase('prod', a, 'k')).toBe('k');
    expect(confirmationPhrase('uat', 'enable', 'k')).toBeNull();
    expect(confirmationPhrase('uat', 'upload', 'k')).toBeNull();
    expect(confirmationPhrase('uat', 'delete', 'k')).toBe('k');
    expect(confirmationMatches('k', ' k ')).toBe(true);
    expect(confirmationMatches('k', 'K')).toBe(false);
    expect(confirmationMatches(null, '')).toBe(true);
  });

  it('CLI PROD writes need --yes-prod; reads and UAT do not', () => {
    expect(cliProdGuard('prod', false, true)).toMatch(/--yes-prod/);
    expect(cliProdGuard('prod', true, true)).toBeNull();
    expect(cliProdGuard('prod', false, false)).toBeNull();
    expect(cliProdGuard('uat', false, true)).toBeNull();
  });
});

describe('env files', () => {
  it('parses dotenv syntax', () => {
    expect(parseDotenv('# c\nA=1\nexport B="two words"\nC=3 # note\n\nbad line')).toEqual({ A: '1', B: 'two words', C: '3' });
  });

  it('uses .env.<mode> when present, else the example, and keeps only allowed prefixes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tapout-env-'));
    try {
      writeFileSync(join(dir, '.env.uat.example'), 'VITE_TAPOUT_ENV=uat\nVITE_SUPABASE_URL=http://127.0.0.1:54321\nSECRET_THING=x\n');
      let env = loadModeEnv('uat', dir, ['VITE_']);
      expect(env.usedExample).toBe(true);
      expect(env.values).toMatchObject({ VITE_TAPOUT_ENV: 'uat' });
      expect(env.values.SECRET_THING).toBeUndefined();
      writeFileSync(join(dir, '.env.uat'), 'VITE_TAPOUT_ENV=uat\nVITE_SUPABASE_URL=http://localhost:54321\n');
      env = loadModeEnv('uat', dir, ['VITE_']);
      expect(env.usedExample).toBe(false);
      expect(env.values.VITE_SUPABASE_URL).toBe('http://localhost:54321');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('toCsv', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(toCsv([{ a: 1, b: 'x,y' }, { a: null, b: 'say "hi"\n' }])).toBe('a,b\n1,"x,y"\n,"say ""hi""\n"\n');
  });
});
