import { defineConfig } from 'vitest/config';

// SQL tests: apply TapOut's supabase/migrations (sibling checkout ../TapOut,
// or TAPOUT_MIGRATIONS=/path) to an in-process Postgres (PGlite).
// The level_packs migration lives on feat/downloadable-levels until merged;
// point LEVEL_PACKS_SQL at it to run the full suite before then.
export default defineConfig({
  test: {
    include: ['test/sql/**/*.sql.test.ts'],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
