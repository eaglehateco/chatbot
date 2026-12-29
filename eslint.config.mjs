import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettierConfig from 'eslint-config-prettier';

const API_MODULES = [
  'widget',
  'leads',
  'chat',
  'orchestrator',
  'retrieval',
  'llm',
  'handoff',
  'meta',
  'zalo',
  'profile',
  'health',
];

const siblingModulePatterns = API_MODULES.flatMap((mod) => [`../${mod}`, `../${mod}/**`]);

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      'design_doc/**',
      'prompt/**',
      '**/*.d.ts',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-console': 'error',
    },
  },
  // 1. packages/shared-types: cannot depend on any other workspace package
  {
    files: ['packages/shared-types/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/*'],
              message: '@app/shared-types must not depend on any other workspace package.',
            },
            {
              group: ['../../*'],
              message: '@app/shared-types must not import files outside packages/shared-types.',
            },
          ],
        },
      ],
    },
  },
  // 2. packages/core-utils: may only depend on @app/shared-types
  {
    files: ['packages/core-utils/**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/*', '!@app/shared-types'],
              message: '@app/core-utils may only depend on @app/shared-types.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['packages/core-utils/**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/*', '!@app/shared-types', '!@app/test-infra'],
              message:
                '@app/core-utils tests may only import @app/shared-types and @app/test-infra.',
            },
          ],
        },
      ],
    },
  },
  // 3. packages/{llm,meta,zalo,handoff}: may only depend on @app/shared-types and @app/core-utils (never each other)
  {
    files: [
      'packages/llm/**/*.{ts,tsx}',
      'packages/meta/**/*.{ts,tsx}',
      'packages/zalo/**/*.{ts,tsx}',
      'packages/handoff/**/*.{ts,tsx}',
    ],
    ignores: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/*', '!@app/shared-types', '!@app/core-utils'],
              message:
                'Domain packages (@app/llm, @app/meta, @app/zalo, @app/handoff) may only depend on @app/shared-types and @app/core-utils, never on each other or @app/test-infra.',
            },
          ],
        },
      ],
    },
  },
  {
    files: [
      'packages/llm/**/*.{test,spec}.{ts,tsx}',
      'packages/meta/**/*.{test,spec}.{ts,tsx}',
      'packages/zalo/**/*.{test,spec}.{ts,tsx}',
      'packages/handoff/**/*.{test,spec}.{ts,tsx}',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/*', '!@app/shared-types', '!@app/core-utils', '!@app/test-infra'],
              message:
                'Domain package tests may only import @app/shared-types, @app/core-utils, and @app/test-infra.',
            },
          ],
        },
      ],
    },
  },
  // 4. apps/api: cannot import apps/worker, apps/widget, or @app/test-infra (in runtime code)
  {
    files: ['apps/api/**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/worker', '@app/worker/*', '@app/widget', '@app/widget/*'],
              message: 'apps/api must not import apps/worker or apps/widget.',
            },
            {
              group: ['@app/test-infra', '@app/test-infra/*'],
              message: '@app/test-infra may only be imported in test files.',
            },
            {
              group: [
                '**/apps/worker/**',
                '**/apps/widget/**',
                '../../../worker/**',
                '../../../widget/**',
              ],
              message: 'apps/api must not import apps/worker or apps/widget via relative paths.',
            },
          ],
        },
      ],
    },
  },
  // 5. apps/api/src/modules/*: modules communicate only via @app/shared-types interfaces (no cross-module concrete imports)
  {
    files: ['apps/api/src/modules/**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/worker', '@app/worker/*', '@app/widget', '@app/widget/*'],
              message: 'apps/api must not import apps/worker or apps/widget.',
            },
            {
              group: ['@app/test-infra', '@app/test-infra/*'],
              message: '@app/test-infra may only be imported in test files.',
            },
            {
              group: siblingModulePatterns,
              message:
                'Modules under apps/api/src/modules/* must communicate through interfaces in @app/shared-types, not import sibling modules directly.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/api/**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/worker', '@app/worker/*', '@app/widget', '@app/widget/*'],
              message: 'apps/api tests must not import apps/worker or apps/widget.',
            },
          ],
        },
      ],
    },
  },
  // 6. apps/worker: cannot import apps/api, apps/widget, or @app/test-infra (in runtime code)
  {
    files: ['apps/worker/**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/api', '@app/api/*', '@app/widget', '@app/widget/*'],
              message: 'apps/worker must not import apps/api or apps/widget.',
            },
            {
              group: ['@app/test-infra', '@app/test-infra/*'],
              message: '@app/test-infra may only be imported in test files.',
            },
            {
              group: [
                '**/apps/api/**',
                '**/apps/widget/**',
                '../../../api/**',
                '../../../widget/**',
              ],
              message: 'apps/worker must not import apps/api or apps/widget via relative paths.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['apps/worker/**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/api', '@app/api/*', '@app/widget', '@app/widget/*'],
              message: 'apps/worker tests must not import apps/api or apps/widget.',
            },
          ],
        },
      ],
    },
  },
  // 7. apps/widget: browser bundle may only import @app/shared-types among workspace packages
  {
    files: ['apps/widget/**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/*', '!@app/shared-types'],
              message: 'apps/widget may only depend on @app/shared-types among workspace packages.',
            },
          ],
        },
      ],
    },
  },
  // 8. ops scripts cannot import @app/test-infra
  {
    files: ['ops/**/*.{ts,tsx}'],
    ignores: ['**/*.{test,spec}.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@app/test-infra', '@app/test-infra/*'],
              message: '@app/test-infra may only be imported in test files.',
            },
          ],
        },
      ],
    },
  },
  prettierConfig,
);
