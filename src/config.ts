import { resolveEnv, type EnvResult } from './lib/env';

// Resolved once at startup from the build mode's env file (.env.uat / .env.prod).
export const envResult: EnvResult = resolveEnv(import.meta.env.MODE, {
  VITE_TAPOUT_ENV: import.meta.env.VITE_TAPOUT_ENV,
  VITE_SUPABASE_URL: import.meta.env.VITE_SUPABASE_URL,
  VITE_SUPABASE_ANON_KEY: import.meta.env.VITE_SUPABASE_ANON_KEY,
});
