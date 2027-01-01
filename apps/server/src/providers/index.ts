import type { ProviderDialect } from '@t-cap/shared';
import { anthropicAdapter } from './anthropic.js';
import { geminiAdapter } from './gemini.js';
import { openaiAdapter } from './openai.js';
import type { ProviderAdapter } from './types.js';

export const ADAPTERS: Record<ProviderDialect, ProviderAdapter> = {
  openai: openaiAdapter,
  anthropic: anthropicAdapter,
  gemini: geminiAdapter,
};
export * from './types.js';
