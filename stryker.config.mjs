/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  // Keep in sync with the paths: filter and the diff step in .github/workflows/mutation.yml.
  mutate: [
    'src/**/*.ts',
    '!src/index.ts',
    '!src/mcp/server.ts',
    '!src/mcp/transport.ts',
    '!**/*.test.ts',
    '!**/*.spec.ts',
    '!**/__tests__/**',
  ],
  ignoreStatic: true,
  reporters: ['clear-text', 'progress', 'html', 'json'],
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  incremental: true,
  incrementalFile: 'reports/mutation/stryker-incremental.json',
  concurrency: 2,
  timeoutMS: 10000,
  timeoutFactor: 2,
  thresholds: { high: 80, low: 60, break: 73 },
};
