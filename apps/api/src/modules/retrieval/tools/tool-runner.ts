import pino, { type Logger } from 'pino';
import { z } from 'zod';
import { maskPii } from '@app/core-utils';
import { AppError, type ToolDef } from '@app/shared-types';
import { BUILTIN_RETRIEVAL_TOOLS, formatToolError } from './builtin-tools';
import type { ExecutableTool, ToolExecutionContext, ToolRunResult } from './types';

const DEFAULT_LOGGER = pino({ level: 'silent' });

function formatZodIssues(err: z.ZodError): string {
  const details = err.issues.map((issue) => {
    const field = issue.path.length > 0 ? issue.path.join('.') : 'tham số';
    return `${field}: ${issue.message}`;
  });
  return `Tham số không hợp lệ (${details.join('; ')}). Vui lòng kiểm tra và thử lại.`;
}

/** Name, code and masked message only: driver errors may carry connection strings or parameters. */
function describeError(err: unknown): Record<string, unknown> {
  if (!(err instanceof Error)) return { errorName: typeof err };
  const code = (err as Error & { code?: unknown }).code;
  return {
    errorName: err.name,
    ...(typeof code === 'string' ? { errorCode: code } : {}),
    error: maskPii(err.message.replace(/\b\w+:\/\/\S+/g, '[URL]')).slice(0, 300),
  };
}

export class ToolRunner {
  private readonly tools = new Map<string, ExecutableTool>();
  private readonly logger: Logger;

  constructor(
    initialTools: readonly ExecutableTool[] = BUILTIN_RETRIEVAL_TOOLS,
    logger: Logger = DEFAULT_LOGGER,
  ) {
    this.logger = logger;
    for (const tool of initialTools) {
      this.register(tool);
    }
  }

  register(tool: ExecutableTool): void {
    this.tools.set(tool.def.name, tool);
  }

  getToolDefs(): ToolDef[] {
    return [...this.tools.values()].map((t) => t.def);
  }

  async run(name: string, rawArgs: unknown, ctx: ToolExecutionContext): Promise<ToolRunResult> {
    const tool = this.tools.get(name);
    if (!tool) {
      return {
        ok: false,
        error: `Công cụ "${name}" không tồn tại. Các công cụ hợp lệ: ${[...this.tools.keys()].join(', ')}.`,
      };
    }

    if (ctx.signal?.aborted) {
      return {
        ok: false,
        error: 'Yêu cầu tra cứu đã bị hủy do quá thời gian xử lý.',
      };
    }

    const normalizedRaw = rawArgs === undefined || rawArgs === null ? {} : rawArgs;
    if (typeof normalizedRaw !== 'object' || Array.isArray(normalizedRaw)) {
      return {
        ok: false,
        error: 'Tham số công cụ phải là một JSON object.',
      };
    }

    const parsed = tool.schema.safeParse(normalizedRaw);
    if (!parsed.success) {
      return {
        ok: false,
        error: formatZodIssues(parsed.error),
      };
    }

    try {
      return await tool.execute(parsed.data, ctx);
    } catch (err) {
      if (!(err instanceof AppError)) {
        this.logger.warn(
          { tool: name, ...describeError(err) },
          'Unexpected retrieval tool execution failure',
        );
      }
      return {
        ok: false,
        error: formatToolError(err),
      };
    }
  }
}
