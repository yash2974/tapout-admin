// In-process Postgres (PGlite) with just enough of Supabase stubbed (roles,
// auth.uid()/auth.jwt(), auth.users, storage.buckets/objects) to apply the
// repo's migrations and exercise RLS. Not a replacement for the local stack;
// it catches SQL and policy mistakes without Docker.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

// Migrations live in the private TapOut repo. Default: a sibling checkout
// (../TapOut next to this repo); override with TAPOUT_MIGRATIONS.
export const REPO = resolve(__dirname, '..', '..');
const MIGRATIONS = process.env.TAPOUT_MIGRATIONS ?? resolve(REPO, '..', 'TapOut', 'supabase', 'migrations');
export const LEVEL_PACKS_FILE = '20261125000000_level_packs.sql';
/** Later migrations that need level_packs; left out with it. */
const NEEDS_LEVEL_PACKS = [
  '20261126120000_level_pack_types.sql',
  '20261129120000_daily_challenge.sql',
  '20261210120000_admin_daily_stats.sql',
  '20261211120000_admin_new_players.sql',
];

const STUBS = `
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE SCHEMA storage;
GRANT USAGE ON SCHEMA public, auth, storage TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;

CREATE TABLE auth.users (
  instance_id uuid, id uuid PRIMARY KEY, aud text, role text, email text,
  encrypted_password text, email_confirmed_at timestamptz,
  raw_app_meta_data jsonb, raw_user_meta_data jsonb,
  created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now(),
  confirmation_token text, recovery_token text, email_change_token_new text, email_change text);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''),
                  nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT coalesce(nullif(current_setting('request.jwt.claim', true), ''),
                  nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;

CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean,
  file_size_limit bigint, allowed_mime_types text[]);
CREATE TABLE storage.objects (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text,
  name text, owner uuid, created_at timestamptz DEFAULT now());
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
GRANT ALL ON ALL TABLES IN SCHEMA storage TO anon, authenticated, service_role;
`;

/** Path of the level_packs migration: in the repo once merged, else LEVEL_PACKS_SQL. */
export function levelPacksSql(): string | null {
  const inRepo = join(MIGRATIONS, LEVEL_PACKS_FILE);
  if (existsSync(inRepo)) return inRepo;
  const env = process.env.LEVEL_PACKS_SQL;
  return env && existsSync(env) ? env : null;
}

export async function freshDb(opts: { withLevelPacks: boolean }): Promise<{ db: PGlite; notices: string[] }> {
  const notices: string[] = [];
  const db = new PGlite();
  await db.exec(STUBS);
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).map((f) => join(MIGRATIONS, f));
  const draft = levelPacksSql();
  if (opts.withLevelPacks) {
    if (!draft) throw new Error('level_packs migration not found (set LEVEL_PACKS_SQL)');
    if (!files.includes(draft)) files.push(draft);
  } else {
    for (const name of [LEVEL_PACKS_FILE, ...NEEDS_LEVEL_PACKS]) {
      const i = files.findIndex((f) => f.endsWith(name));
      if (i >= 0) files.splice(i, 1);
    }
  }
  files.sort((a, b) => a.split('/').pop()!.localeCompare(b.split('/').pop()!));
  for (const f of files) {
    try {
      const res = await db.exec(readFileSync(f, 'utf8'), {
        onNotice: (n: { message?: string }) => notices.push(n.message ?? String(n)),
      } as never);
      void res;
    } catch (e) {
      throw new Error(`${f.split('/').pop()}: ${(e as Error).message}`, { cause: e });
    }
  }
  return { db, notices };
}

export async function addUser(db: PGlite, id: string, email: string): Promise<void> {
  await db.query(
    `INSERT INTO auth.users (id, email, raw_user_meta_data, raw_app_meta_data) VALUES ($1, $2, '{}', '{}')`,
    [id, email],
  );
}

/**
 * Runs one statement as an API caller: role authenticated (or anon when uid
 * is null), JWT claims and request headers set like PostgREST does.
 */
export async function asUser<T = Record<string, unknown>>(
  db: PGlite,
  who: { uid: string | null; email?: string; source?: string },
  sql: string,
  params: readonly unknown[] = [],
): Promise<T[]> {
  return db.transaction(async (tx) => {
    const role = who.uid ? 'authenticated' : 'anon';
    const claims = JSON.stringify(who.uid ? { sub: who.uid, role, email: who.email } : { role });
    const headers = JSON.stringify(who.source ? { 'x-tapout-source': who.source } : {});
    await tx.query(`SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)`, [
      claims,
      headers,
    ]);
    await tx.exec(`SET LOCAL ROLE ${role}`);
    const res = await tx.query<T>(sql, [...params]);
    return res.rows;
  });
}
