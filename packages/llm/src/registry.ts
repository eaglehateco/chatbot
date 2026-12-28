import type { LLMProvider } from '@app/shared-types';
import { LlmConfigError } from './config';

export interface ProviderCreateOptions {
  model: string;
  perCallTimeoutMs: number;
}

export type LlmProviderFactory = (opts: ProviderCreateOptions) => LLMProvider;

/**
 * Registry ánh xạ tên nhà cung cấp (gemini, openai, fake, ...) tới factory tạo LLMProvider.
 */
export class LlmRegistry {
  private readonly factories = new Map<string, LlmProviderFactory>();

  register(name: string, factory: LlmProviderFactory): this {
    const key = name.trim().toLowerCase();
    if (key.length === 0) {
      throw new LlmConfigError('Tên nhà cung cấp LLM không được để trống');
    }
    this.factories.set(key, factory);
    return this;
  }

  has(name: string): boolean {
    return this.factories.has(name.trim().toLowerCase());
  }

  listProviders(): string[] {
    return [...this.factories.keys()];
  }

  create(name: string, opts: ProviderCreateOptions): LLMProvider {
    const key = name.trim().toLowerCase();
    const factory = this.factories.get(key);
    if (!factory) {
      throw new LlmConfigError(
        `Nhà cung cấp LLM "${name}" chưa được đăng ký trong LlmRegistry (đã đăng ký: ${this.listProviders().join(', ') || 'trống'})`,
      );
    }
    return factory(opts);
  }
}
