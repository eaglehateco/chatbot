import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ESLint } from 'eslint';

const repoRoot = path.resolve(__dirname, '../../..');

describe('ESLint package dependency boundary rules', () => {
  const eslint = new ESLint({ cwd: repoRoot });

  async function lintSnippet(relativeFilePath: string, code: string): Promise<number> {
    const filePath = path.join(repoRoot, relativeFilePath);
    const results = await eslint.lintText(code, { filePath });
    return results.reduce((sum, r) => sum + r.errorCount, 0);
  }

  it('cấm @app/shared-types import package nội bộ khác', async () => {
    const errors = await lintSnippet(
      'packages/shared-types/src/violation.ts',
      "import '@app/core-utils';\nexport const x = 1;\n",
    );
    expect(errors).toBeGreaterThan(0);
  });

  it('cấm @app/core-utils import @app/llm', async () => {
    const errors = await lintSnippet(
      'packages/core-utils/src/violation.ts',
      "import '@app/llm';\nexport const x = 1;\n",
    );
    expect(errors).toBeGreaterThan(0);
  });

  it('cấm @app/llm, @app/meta, @app/handoff import lẫn nhau', async () => {
    expect(
      await lintSnippet(
        'packages/llm/src/violation.ts',
        "import '@app/meta';\nexport const x = 1;\n",
      ),
    ).toBeGreaterThan(0);
    expect(
      await lintSnippet(
        'packages/meta/src/violation.ts',
        "import '@app/handoff';\nexport const x = 1;\n",
      ),
    ).toBeGreaterThan(0);
    expect(
      await lintSnippet(
        'packages/handoff/src/violation.ts',
        "import '@app/llm';\nexport const x = 1;\n",
      ),
    ).toBeGreaterThan(0);
  });

  it('cấm apps/api và apps/worker import lẫn nhau', async () => {
    expect(
      await lintSnippet(
        'apps/api/src/violation.ts',
        "import '@app/worker';\nexport const x = 1;\n",
      ),
    ).toBeGreaterThan(0);
    expect(
      await lintSnippet(
        'apps/worker/src/violation.ts',
        "import '@app/api';\nexport const x = 1;\n",
      ),
    ).toBeGreaterThan(0);
  });

  it('cấm import @app/test-infra trong mã chạy thật nhưng cho phép trong file test', async () => {
    expect(
      await lintSnippet(
        'apps/api/src/violation.ts',
        "import '@app/test-infra';\nexport const x = 1;\n",
      ),
    ).toBeGreaterThan(0);
    expect(
      await lintSnippet(
        'apps/api/src/ok.test.ts',
        "import '@app/test-infra';\nexport const x = 1;\n",
      ),
    ).toBe(0);
  });

  it('cấm module trong apps/api/src/modules/* import trực tiếp module anh em', async () => {
    const errors = await lintSnippet(
      'apps/api/src/modules/chat/chat.service.ts',
      "import '../orchestrator/orchestrator.service';\nexport const x = 1;\n",
    );
    expect(errors).toBeGreaterThan(0);
  });

  it('cho phép import hợp lệ từ @app/shared-types', async () => {
    const errors = await lintSnippet(
      'packages/llm/src/valid.ts',
      "import type { LLMProvider } from '@app/shared-types';\nexport type P = LLMProvider;\n",
    );
    expect(errors).toBe(0);
  });
});
