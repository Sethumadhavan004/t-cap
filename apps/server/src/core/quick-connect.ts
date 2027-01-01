import type { ModelInfo, ProviderConfig, ProviderPreset } from '@t-cap/shared';
import { presetById } from '../providers/presets.js';
import { ADAPTERS } from '../providers/index.js';
import { Unreachable } from '../providers/types.js';
import { HttpError } from '../lib/util.js';
import type { Catalog } from './catalog.js';

/**
 * Another company's model in one of your tools: paste its key, and it is checked and kept.
 *
 * A key is a secret, so it only ever goes to the company that issued it. Most keys say who that
 * is (sk-ant-, AIza, AQ., gsk_…). When one doesn't, T-Cap asks you rather than trying it on
 * several companies. Either way it is checked before anything is saved, so a typo never leaves
 * a half-connected provider behind.
 */
const BY_PREFIX: [RegExp, string[]][] = [
  [/^sk-ant-/, ['anthropic']],
  [/^sk-or-/, ['openrouter']],
  [/^gsk_/, ['groq']],
  [/^xai-/, ['xai']],
  [/^(AIza|AQ\.)/, ['gemini']],
  [/^sk-(proj|svcacct|admin)-/, ['openai']],
  [/^sk-/, ['deepseek', 'openai']], // DeepSeek's look like OpenAI's older ones
];
const UNMARKED = ['mistral', 'together'];

/** Who could have issued this key. One name means the key says so itself. */
export function candidatesFor(key: string): string[] {
  for (const [re, ids] of BY_PREFIX) if (re.test(key)) return ids;
  return UNMARKED;
}

const within = <T>(ms: number, p: Promise<T>) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timed out')), ms))]);

function probeConfig(preset: ProviderPreset): ProviderConfig {
  const t = new Date().toISOString();
  return { id: `probe-${preset.preset}`, preset: preset.preset, name: preset.name, dialect: preset.dialect, baseUrl: preset.baseUrl, enabled: true, models: preset.models, color: preset.color, createdAt: t, updatedAt: t };
}

/** Lists the provider's models with this key, or throws. Nothing is stored. */
async function tryKey(preset: ProviderPreset, key: string, ms = 8000): Promise<ModelInfo[]> {
  return within(ms, ADAPTERS[preset.dialect].listModels({ config: probeConfig(preset), apiKey: key }));
}

/** Providers list everything they host. A tool needs a model it can talk to. */
const NOT_CHAT = /embed|whisper|(^|[-_/])tts|dall-e|moderation|imagen|-image|audio|realtime|transcribe|sora|veo-|rerank|-live-/i;

/** The ones we know, in our order and with their prices, then whatever else the provider has. */
export function mergeModels(known: ModelInfo[], live: ModelInfo[]): ModelInfo[] {
  live = live.filter((m) => !NOT_CHAT.test(m.id));
  if (!live.length) return known;
  const said = new Map(live.map((m) => [m.id, Object.fromEntries(Object.entries(m).filter(([, v]) => v !== undefined))]));
  const first = known.filter((m) => said.has(m.id)).map((m) => ({ ...m, ...said.get(m.id), name: m.name }) as ModelInfo);
  const ours = new Set(first.map((m) => m.id));
  return [...first, ...live.filter((m) => !ours.has(m.id)).map((m) => said.get(m.id) as unknown as ModelInfo)];
}

const add = (c: Catalog, preset: ProviderPreset, models: ModelInfo[], apiKey: string) => {
  const existing = c.list('Provider').find((p) => p.preset === preset.preset);
  const provider = existing ? c.updateProvider(existing.id, { apiKey, models, enabled: true }) : c.addProvider({ preset: preset.preset, apiKey, models });
  return { provider: c.providerView(provider), name: preset.name, models: models.length, replaced: !!existing };
};

/** `presetId` is the provider the person chose; without it the key has to say who issued it. */
export async function connectWithKey(c: Catalog, rawKey: string, presetId?: string) {
  const key = rawKey.trim();
  if (key.length < 16 || /\s/.test(key)) throw new HttpError(400, 'That doesn’t look like an API key. Paste the whole key, with no spaces.');
  const could = candidatesFor(key);
  if (!presetId && could.length > 1) throw Object.assign(new HttpError(400, 'This key doesn’t say who issued it. Whose is it?'), { ask: could.map((id) => ({ preset: id, name: presetById(id)!.name })) });
  const preset = presetById(presetId ?? could[0]);
  if (!preset) throw new HttpError(400, 'T-Cap doesn’t know that provider.');
  // It says it is someone else's: say so, and send it nowhere.
  if (could.length === 1 && could[0] !== preset.preset) {
    const whose = presetById(could[0])!;
    throw Object.assign(new HttpError(400, `This is a key for ${whose.name}, not ${preset.name}. It wasn’t sent anywhere.`), { ask: [{ preset: whose.preset, name: whose.name }] });
  }
  let live: ModelInfo[];
  try {
    live = await tryKey(preset, key);
  } catch (e) {
    // Only a "no" about the key is about the key.
    const status = (e as { status?: number }).status;
    if (status === 429 || (status ?? 0) >= 500) throw new HttpError(502, `${preset.name} can’t check the key right now (it said ${status}). Try again in a moment.`);
    if (e instanceof Unreachable || (e as Error).message === 'timed out') throw new HttpError(502, `${preset.name} didn’t answer. Check your connection, then try again.`);
    throw new HttpError(400, `${preset.name} didn’t accept this key. Check it was copied in full and is still active.`);
  }
  return add(c, preset, mergeModels(preset.models, live), key);
}
