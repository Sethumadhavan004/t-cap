import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { candidatesFor, connectWithKey, mergeModels } from '../src/core/quick-connect.js';
import { Platform } from '../src/core/platform.js';

/** Every address a key was sent to, with a provider that says yes to `good`. */
function internet(good: string, models: unknown) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: { headers?: Record<string, string> }) => {
    asked.push(new URL(url).host);
    return Object.values(init?.headers ?? {}).some((v) => v.includes(good)) ? new Response(JSON.stringify(models), { status: 200 }) : new Response('{"error":{"message":"no"}}', { status: 401 });
  });
  return asked;
}
afterEach(() => vi.unstubAllGlobals());

const GEMINI = {
  models: [
    { name: 'models/gemini-9-new', displayName: 'Gemini 9 New', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.1-flash-tts', displayName: 'Speech', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.8-flash', displayName: 'Gemini 3.8 Flash', supportedGenerationMethods: ['generateContent'] },
  ],
};
// Made-up keys in each company's shape.
const NEW_GOOGLE = 'AQ.test-not-a-real-key-000';
const PLAIN = 'plainlookingkey0000000000';

describe('paste any key', () => {
  it('knows who issued a key from its shape', () => {
    expect(candidatesFor('sk-ant-api03-abc')).toEqual(['anthropic']);
    expect(candidatesFor('sk-or-v1-abc')).toEqual(['openrouter']);
    expect(candidatesFor('AIzaSyAbc')).toEqual(['gemini']);
    expect(candidatesFor('AQ.Ab8abc')).toEqual(['gemini']); // what Google AI Studio makes now
    expect(candidatesFor('gsk_abc')).toEqual(['groq']);
    expect(candidatesFor('xai-abc')).toEqual(['xai']);
    expect(candidatesFor('sk-proj-abc')).toEqual(['openai']);
    expect(candidatesFor('sk-0123456789abcdef')).toEqual(['deepseek', 'openai']); // DeepSeek keys look like old OpenAI ones
    expect(candidatesFor('Abc123plain')).toEqual(['mistral', 'together']);
  });

  it('turns away something that isn’t a key before calling anyone', async () => {
    const asked = internet('x', {});
    const p = new Platform({ dataDir: null });
    await expect(connectWithKey(p.catalog, 'hello world')).rejects.toThrow(/doesn’t look like an API key/);
    await expect(connectWithKey(p.catalog, 'short')).rejects.toThrow(/doesn’t look like an API key/);
    expect(p.catalog.list('Provider')).toEqual([]);
    expect(asked).toEqual([]);
  });

  it('asks whose key it is instead of trying it on several companies', async () => {
    const asked = internet(PLAIN, { data: [{ id: 'mistral-large-latest' }] });
    const p = new Platform({ dataDir: null });
    await expect(connectWithKey(p.catalog, PLAIN)).rejects.toMatchObject({ status: 400, ask: [{ preset: 'mistral' }, { preset: 'together' }] });
    expect(asked).toEqual([]);
    expect((await connectWithKey(p.catalog, PLAIN, 'mistral')).name).toBe('Mistral');
    expect(asked).toEqual(['api.mistral.ai']);
  });

  it('never sends a key to a company it plainly isn’t from', async () => {
    const asked = internet(NEW_GOOGLE, GEMINI);
    const p = new Platform({ dataDir: null });
    await expect(connectWithKey(p.catalog, NEW_GOOGLE, 'anthropic')).rejects.toMatchObject({ message: expect.stringMatching(/key for Google Gemini, not Anthropic/), ask: [{ preset: 'gemini' }] });
    expect(asked).toEqual([]);
    // One that says nothing goes to the company you chose, and only there.
    await expect(connectWithKey(p.catalog, PLAIN, 'anthropic')).rejects.toThrow(/Anthropic didn’t accept this key/);
    expect(asked).toEqual(['api.anthropic.com']);
  });

  it('blames the connection, not the key, when nobody answers or the company has trouble', async () => {
    const p = new Platform({ dataDir: null });
    const refused = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('no such name'), { code: 'ENOTFOUND' }) });
    for (const [preset, name] of [['anthropic', 'Anthropic'], ['mistral', 'Mistral'], ['gemini', 'Google Gemini']]) {
      const key = preset === 'gemini' ? NEW_GOOGLE : PLAIN;
      vi.stubGlobal('fetch', async () => Promise.reject(refused));
      await expect(connectWithKey(p.catalog, key, preset)).rejects.toMatchObject({ status: 502, message: `${name} didn’t answer. Check your connection, then try again.` });
      vi.stubGlobal('fetch', async () => new Response('{}', { status: 503, headers: { 'x-should-retry': 'false' } }));
      await expect(connectWithKey(p.catalog, key, preset)).rejects.toMatchObject({ status: 502, message: expect.stringContaining('can’t check the key right now') });
    }
    expect(p.catalog.list('Provider')).toEqual([]); // nothing was kept
  });

  it('lists the models we know first, then the provider’s others, and leaves out what can’t chat', () => {
    const known = [{ id: 'b', name: 'Bee', inputPrice: 1 }, { id: 'gone', name: 'Gone' }, { id: 'a', name: 'Ay' }];
    expect(mergeModels(known, [{ id: 'a', name: 'raw a' }, { id: 'new' }, { id: 'text-embedding-9' }, { id: 'b' }])).toEqual([{ id: 'b', name: 'Bee', inputPrice: 1 }, { id: 'a', name: 'Ay' }, { id: 'new' }]);
    expect(mergeModels(known, [])).toBe(known);
  });
});
