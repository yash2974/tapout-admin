/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { loadModeEnv } from './cli/envfiles.ts';

// Modes: `uat` (local Supabase stack) and `prod` (cloud project).
// Only VITE_* values reach the browser. The service-role key must never be in
// any of these files: src/lib/env.ts refuses it at runtime as well.
export default defineConfig(({ mode }) => {
  if (mode === 'uat' || mode === 'prod') {
    const env = loadModeEnv(mode, import.meta.dirname, ['VITE_']);
    if (env.usedExample) {
      console.warn(`[tapout-admin] .env.${mode} not found; using .env.${mode}.example`);
    }
    // Vite gives existing process.env VITE_* values priority over env files.
    for (const [k, v] of Object.entries(env.values)) process.env[k] = v;
  }
  return {
    plugins: [react()],
    base: './', // static hosting from any path
    server: { port: 5180, strictPort: false },
    build: { sourcemap: false, chunkSizeWarningLimit: 1200 },
    test: {
      include: ['test/**/*.test.ts'],
      exclude: ['test/sql/**'],
    },
  };
});
