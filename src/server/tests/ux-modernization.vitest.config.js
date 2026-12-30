import { defineConfig } from 'vitest/config';

// Dedicated config for T1 unit tests: intentionally omits tests/setup.js so no real
// PostgreSQL or Redis instance is ever contacted during this suite.
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    include: ['tests/ux-modernization.test.js'],
    pool: 'threads',
    fileParallelism: false,
    minThreads: 1,
    maxThreads: 1,
    setupFiles: [],
    env: {
      NODE_ENV: 'test',
      LOG_LEVEL: 'error',
    },
  },
});
