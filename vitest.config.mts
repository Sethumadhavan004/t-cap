import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: {
    include: ['apps/server/test/**/*.test.ts', 'apps/web/test/**/*.test.ts'],
    setupFiles: ['apps/server/test/made-up-home.ts'],
    // Only for a test that hangs. How fast something is, is counted in the processor's own time (work.ts).
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
