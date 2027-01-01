import { expect, it } from 'vitest';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';

it('keys in a tool server’s or a company’s settings are kept apart: in no log and on no page, and there when something connects', async () => {
  const p = new Platform({ dataDir: null });
  const app = await createApp(p, { webDir: '/nonexistent' });
  const KEY = 'ghp_SUPERSECRET123';
  p.catalog.createMcpServer({ name: 'github', transport: 'stdio', command: 'npx', args: ['gh-mcp'], env: { GITHUB_TOKEN: KEY } });
  p.catalog.createMcpServer({ name: 'remote', transport: 'http', url: 'https://mcp.example/mcp', headers: { Authorization: `Bearer ${KEY}` } });
  p.catalog.addProvider({ preset: 'custom', id: 'corp', baseUrl: 'https://llm.corp/v1', apiKey: KEY, headers: { 'X-Api-Key': KEY } });

  expect(JSON.stringify(p.store.readAll(0))).not.toContain(KEY);
  for (const url of ['/api/toolbox/library', '/api/providers/presets', '/v1/models']) expect((await app.inject(url)).body, url).not.toContain(KEY);
  expect(p.catalog.revealMcpServer(p.catalog.must('McpServer', 'github')).env).toEqual({ GITHUB_TOKEN: KEY });
  expect(p.catalog.revealMcpServer(p.catalog.must('McpServer', 'remote')).headers).toEqual({ Authorization: `Bearer ${KEY}` });
  expect(p.catalog.resolveModel('corp/x')).toMatchObject({ apiKey: KEY, config: { headers: { 'X-Api-Key': KEY } } });
  await app.close();
});
