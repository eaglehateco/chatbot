import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
  resolve: {
    alias: {
      '@app/shared-types': path.resolve(__dirname, 'packages/shared-types/src/index.ts'),
      '@app/core-utils': path.resolve(__dirname, 'packages/core-utils/src/index.ts'),
      '@app/llm': path.resolve(__dirname, 'packages/llm/src/index.ts'),
      '@app/meta': path.resolve(__dirname, 'packages/meta/src/index.ts'),
      '@app/zalo': path.resolve(__dirname, 'packages/zalo/src/index.ts'),
      '@app/handoff': path.resolve(__dirname, 'packages/handoff/src/index.ts'),
      '@app/test-infra': path.resolve(__dirname, 'packages/test-infra/src/index.ts'),
    },
  },
  test: {
    globals: false,
    environment: 'node',
    include: [
      'packages/**/*.test.ts',
      'apps/**/*.test.ts',
      'db/**/*.test.ts',
      'ops/**/*.test.ts',
      'tests/**/*.test.ts',
    ],
    exclude: ['**/node_modules/**', '**/dist/**'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary'],
      include: [
        'packages/shared-types/src/**/*.ts',
        'apps/api/src/**/*.ts',
        'apps/worker/src/**/*.ts',
        'ops/scripts/**/*.ts',
      ],
      exclude: ['**/*.test.ts', '**/main.ts', '**/*.module.ts'],
    },
  },
});
