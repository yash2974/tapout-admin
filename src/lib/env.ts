// Environment selection and safety guards. Pure functions, shared by the web
// app (import.meta.env) and the CLI (.env.<mode> files + process.env).
//
// Rules:
//  - Exactly two environments: uat (local Supabase stack) and prod (cloud).
//  - UAT must point at a loopback host, so a UAT build can never write to
//    production by mistake. PROD must be https and not loopback.
//  - The key must be the anon / publishable key. A service-role / secret key
//    is refused everywhere: the dashboard and CLI act as a signed-in admin
//    user, so every write goes through RLS and the audit log.

export type EnvName = 'uat' | 'prod';
export const ENV_NAMES: readonly EnvName[] = ['uat', 'prod'];

export interface EnvConfig {
  name: EnvName;
  supabaseUrl: string;
  anonKey: string;
  /** Project ref for *.supabase.co URLs, for display. */
  projectRef: string | null;
}

export interface RawEnv {
  VITE_TAPOUT_ENV?: string;
  VITE_SUPABASE_URL?: string;
  VITE_SUPABASE_ANON_KEY?: string;
}

export type EnvResult = { ok: true; config: EnvConfig } | { ok: false; errors: string[] };

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
// Placeholders used by the .env.*.example files. Anchored, so random base64
// inside a real key can never match.
const PLACEHOLDER = /^(paste|your|change_?me)|YOUR-PROJECT-REF/i;

export function isEnvName(v: unknown): v is EnvName {
  return v === 'uat' || v === 'prod';
}

function base64UrlDecode(s: string): string {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  return atob(b64);
}

/** Payload of a JWT-style key, or null for opaque keys (sb_publishable_...). */
export function decodeJwtPayload(key: string): Record<string, unknown> | null {
  const parts = key.split('.');
  if (parts.length !== 3) return null;
  try {
    const v = JSON.parse(base64UrlDecode(parts[1]));
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Errors when the key is not a browser-safe anon / publishable key. */
export function keyProblems(key: string): string[] {
  const errors: string[] = [];
  if (!key) return ['VITE_SUPABASE_ANON_KEY is not set'];
  if (PLACEHOLDER.test(key)) return ['VITE_SUPABASE_ANON_KEY is still a placeholder; paste the real anon / publishable key'];
  if (key.startsWith('sb_secret_')) errors.push('VITE_SUPABASE_ANON_KEY is a SECRET key; use the publishable (anon) key');
  const payload = decodeJwtPayload(key);
  if (payload && payload.role === 'service_role') {
    errors.push('VITE_SUPABASE_ANON_KEY is the SERVICE ROLE key; never use it here, use the anon key');
  }
  if (!payload && !key.startsWith('sb_publishable_') && !key.startsWith('sb_secret_')) {
    errors.push('VITE_SUPABASE_ANON_KEY is neither a JWT anon key nor an sb_publishable_ key');
  }
  return errors;
}

export function projectRefOf(url: URL): string | null {
  const m = /^([a-z0-9]{20})\.supabase\.co$/.exec(url.hostname);
  return m ? m[1] : null;
}

/**
 * Validates an environment. `mode` is the Vite mode or the CLI --env value;
 * it must agree with VITE_TAPOUT_ENV from the env file.
 */
export function resolveEnv(mode: string | undefined, raw: RawEnv): EnvResult {
  const errors: string[] = [];
  const name = raw.VITE_TAPOUT_ENV;
  if (!isEnvName(name)) {
    errors.push(`VITE_TAPOUT_ENV must be "uat" or "prod" (got ${JSON.stringify(name ?? null)})`);
  }
  if (mode !== undefined && name !== mode) {
    errors.push(`mode "${mode}" does not match VITE_TAPOUT_ENV "${name ?? ''}"; check .env.${mode}`);
  }

  const rawUrl = raw.VITE_SUPABASE_URL ?? '';
  let url: URL | null = null;
  if (!rawUrl) errors.push('VITE_SUPABASE_URL is not set');
  else if (PLACEHOLDER.test(rawUrl)) errors.push('VITE_SUPABASE_URL is still a placeholder');
  else {
    try {
      url = new URL(rawUrl);
    } catch {
      errors.push(`VITE_SUPABASE_URL is not a URL: ${rawUrl}`);
    }
  }
  if (url && isEnvName(name)) {
    const loopback = LOOPBACK.has(url.hostname);
    if (name === 'uat' && !loopback) {
      errors.push(`UAT must use the local Supabase stack (127.0.0.1 / localhost), not ${url.hostname}`);
    }
    if (name === 'prod') {
      if (loopback) errors.push('PROD must not point at a local stack; use the cloud project URL');
      if (url.protocol !== 'https:') errors.push('PROD URL must be https');
    }
  }

  const key = raw.VITE_SUPABASE_ANON_KEY ?? '';
  errors.push(...keyProblems(key));
  const projectRef = url ? projectRefOf(url) : null;
  const payload = decodeJwtPayload(key);
  if (projectRef && payload && typeof payload.ref === 'string' && payload.ref !== projectRef) {
    errors.push(`the anon key belongs to project ${payload.ref}, but the URL is project ${projectRef}`);
  }

  if (errors.length || !url || !isEnvName(name)) return { ok: false, errors };
  return {
    ok: true,
    config: { name, supabaseUrl: rawUrl.replace(/\/+$/, ''), anonKey: key, projectRef },
  };
}

export type AdminAction = 'enable' | 'disable' | 'edit' | 'delete' | 'upload';

/**
 * The text an admin must type to confirm an action, or null when a plain
 * click is enough. PROD: every write needs the pack key typed. UAT: only
 * delete does.
 */
export function confirmationPhrase(env: EnvName, action: AdminAction, packKey: string): string | null {
  if (env === 'prod') return packKey;
  return action === 'delete' ? packKey : null;
}

export function confirmationMatches(expected: string | null, typed: string): boolean {
  return expected === null || typed.trim() === expected;
}

/** CLI guard: PROD writes need an explicit --yes-prod. */
export function cliProdGuard(env: EnvName, yesProd: boolean, write: boolean): string | null {
  if (env === 'prod' && write && !yesProd) {
    return 'refusing to change PROD without --yes-prod (run with --dry-run first, and get the owner\'s approval)';
  }
  return null;
}

export const AUDIT_SOURCE_HEADER = 'x-tapout-source';
export type AuditSource = 'dashboard' | 'claude-cli';
