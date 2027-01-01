import type { ProviderPreset } from '@t-cap/shared';

/**
 * The companies whose models can answer in Claude Code and OpenCode (tasks/tasks.ts).
 *
 * Notice how few dialects there are: most vendors copied OpenAI's Chat Completions API, so
 * one adapter (`openai`) covers OpenAI, Groq, Mistral, DeepSeek, xAI, Together, OpenRouter,
 * Ollama, LM Studio, vLLM… Anthropic and Gemini have their own wire formats.
 *
 * The first model of each is the one a place starts with. Connecting reads the provider's live list,
 * so new models appear anyway.
 */
export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    preset: 'anthropic',
    name: 'Anthropic',
    dialect: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    envKey: 'ANTHROPIC_API_KEY',
    needsKey: true,
    keyUrl: 'https://platform.claude.com/settings/keys',
    color: '#d97757',
    models: [
      { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', contextWindow: 1_000_000 },
      { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', contextWindow: 1_000_000 },
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', contextWindow: 1_000_000 },
      { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', contextWindow: 1_000_000 },
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', contextWindow: 1_000_000 },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', contextWindow: 1_000_000 },
      { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', contextWindow: 200_000 },
    ],
  },
  {
    preset: 'openai',
    name: 'OpenAI',
    dialect: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
    needsKey: true,
    keyUrl: 'https://platform.openai.com/api-keys',
    color: '#10a37f',
    models: [
      { id: 'gpt-5', name: 'GPT-5' },
      { id: 'gpt-5-mini', name: 'GPT-5 mini' },
      { id: 'gpt-4.1', name: 'GPT-4.1' },
      { id: 'gpt-4.1-mini', name: 'GPT-4.1 mini' },
      { id: 'gpt-4o-mini', name: 'GPT-4o mini' },
      { id: 'o4-mini', name: 'o4-mini' },
    ],
  },
  {
    preset: 'gemini',
    name: 'Google Gemini',
    dialect: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    envKey: 'GEMINI_API_KEY',
    needsKey: true,
    keyUrl: 'https://aistudio.google.com/apikey',
    color: '#4285f4',
    models: [
      // The first four have a free tier (rate-limited, and Google may use what you send to improve its products).
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', contextWindow: 1_000_000 },
      { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', contextWindow: 1_000_000 },
      { id: 'gemini-helium', name: 'Gemini Helium', contextWindow: 1_000_000 },
      { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', contextWindow: 1_000_000 },
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', contextWindow: 1_000_000 },
      { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', contextWindow: 1_000_000 },
    ],
  },
  {
    preset: 'openrouter',
    name: 'OpenRouter',
    dialect: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    envKey: 'OPENROUTER_API_KEY',
    needsKey: true,
    keyUrl: 'https://openrouter.ai/keys',
    color: '#6467f2',
    models: [
      { id: 'openai/gpt-4o-mini', name: 'GPT-4o mini' },
      { id: 'meta-llama/llama-3.3-70b-instruct', name: 'Llama 3.3 70B' },
      { id: 'deepseek/deepseek-chat', name: 'DeepSeek Chat' },
    ],
  },
  {
    preset: 'groq',
    name: 'Groq',
    dialect: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    envKey: 'GROQ_API_KEY',
    needsKey: true,
    keyUrl: 'https://console.groq.com/keys',
    color: '#f55036',
    models: [
      { id: 'llama-3.3-70b-versatile', name: 'Llama 3.3 70B' },
      { id: 'llama-3.1-8b-instant', name: 'Llama 3.1 8B' },
    ],
  },
  {
    preset: 'mistral',
    name: 'Mistral',
    dialect: 'openai',
    baseUrl: 'https://api.mistral.ai/v1',
    envKey: 'MISTRAL_API_KEY',
    needsKey: true,
    color: '#fa520f',
    models: [
      { id: 'mistral-large-latest', name: 'Mistral Large' },
      { id: 'mistral-small-latest', name: 'Mistral Small' },
      { id: 'codestral-latest', name: 'Codestral' },
    ],
  },
  {
    preset: 'deepseek',
    name: 'DeepSeek',
    dialect: 'openai',
    baseUrl: 'https://api.deepseek.com',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    // api-docs.deepseek.com/quick_start/agent_integrations/claude_code (24 December 2026)
    anthropicUrl: 'https://api.deepseek.com/anthropic',
    claudeCode: { long: ['deepseek-flash'], small: 'deepseek-flash', compactAt: 786_432 },
    envKey: 'DEEPSEEK_API_KEY',
    needsKey: true,
    color: '#4d6bfe',
    models: [
      { id: 'deepseek-flash', name: 'DeepSeek Flash', contextWindow: 1_000_000 },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', contextWindow: 1_000_000 },
    ],
  },
  {
    preset: 'xai',
    name: 'xAI',
    dialect: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    envKey: 'XAI_API_KEY',
    needsKey: true,
    color: '#111827',
    models: [{ id: 'grok-3-mini', name: 'Grok 3 mini' }],
  },
  {
    preset: 'together',
    name: 'Together AI',
    dialect: 'openai',
    baseUrl: 'https://api.together.xyz/v1',
    envKey: 'TOGETHER_API_KEY',
    needsKey: true,
    color: '#0f6fff',
    models: [{ id: 'meta-llama/Llama-3.3-70B-Instruct-Turbo', name: 'Llama 3.3 70B' }],
  },
  {
    preset: 'ollama',
    name: 'Ollama (local)',
    dialect: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    needsKey: false,
    color: '#000000',
    models: [
      { id: 'llama3.2', name: 'Llama 3.2' },
      { id: 'qwen2.5', name: 'Qwen 2.5' },
    ],
  },
  {
    preset: 'lmstudio',
    name: 'LM Studio (local)',
    dialect: 'openai',
    baseUrl: 'http://localhost:1234/v1',
    needsKey: false,
    color: '#7c3aed',
    models: [],
  },
  {
    preset: 'custom',
    name: 'Custom (OpenAI-compatible)',
    dialect: 'openai',
    baseUrl: 'http://localhost:8000/v1',
    needsKey: false,
    color: '#0ea5e9',
    models: [],
  },
];

export const presetById = (id: string) => PROVIDER_PRESETS.find((p) => p.preset === id);
