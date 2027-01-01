import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/api/server.js';
import { Platform } from '../src/core/platform.js';

let app: Awaited<ReturnType<typeof createApp>>;
let platform: Platform;

beforeAll(async () => {
  platform = new Platform({ dataDir: null });
  app = await createApp(platform, { webDir: '/nonexistent' });
});
afterAll(() => app.close());
afterEach(() => {
  delete process.env.T_CAP_TOKEN;
  delete process.env.T_CAP_ALLOWED_HOSTS;
});

const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, headers });

describe('token protection (T_CAP_TOKEN set)', () => {
  it('cannot be bypassed by percent-encoding the path', async () => {
    process.env.T_CAP_TOKEN = 'secret';
    expect((await get('/api/memory')).statusCode).toBe(401);
    expect((await get('/%61pi/memory')).statusCode).toBe(401);
    expect((await get('/%61pi/toolbox')).statusCode).toBe(401);
    expect((await get('/%76%31/models')).statusCode).toBe(401);
    expect((await get('/api/memory', { authorization: 'Bearer secret' })).statusCode).toBe(200);
  });

  it('keeps /api/health public and takes a token only in a header, on the live stream too', async () => {
    process.env.T_CAP_TOKEN = 'secret';
    expect((await get('/api/health')).statusCode).toBe(200);
    // Tokens in addresses end up in logs and history.
    expect((await get('/api/memory?token=secret')).statusCode).toBe(401);
    const p = new Platform({ dataDir: null });
    const app = await createApp(p, { webDir: '/nonexistent' });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const ctrl = new AbortController();
      expect((await fetch(`${url}/api/events/stream?token=secret`)).status).toBe(401);
      const res = await fetch(`${url}/api/events/stream`, { signal: ctrl.signal, headers: { authorization: 'Bearer secret' } });
      expect(res.status).toBe(200);
      ctrl.abort();
      expect((await fetch(`${url}/api/events/stream`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
    } finally {
      await app.close();
    }
  });

  it('gateway accepts the main token or the gateway token, nothing else', async () => {
    process.env.T_CAP_TOKEN = 'secret';
    expect((await get('/v1/models')).statusCode).toBe(401);
    expect((await get('/v1/models', { authorization: 'Bearer wrong' })).statusCode).toBe(401);
    expect((await get('/v1/models', { authorization: 'Bearer secret' })).statusCode).toBe(200);
    expect((await get('/v1/models', { authorization: `Bearer ${platform.gatewayToken()}` })).statusCode).toBe(200);
    expect((await get('/anthropic/v1/models', { 'x-api-key': platform.gatewayToken() })).statusCode).toBe(200);
    // the gateway token is for /v1 and /anthropic only, not the management API
    expect((await get('/api/memory', { authorization: `Bearer ${platform.gatewayToken()}` })).statusCode).toBe(401);
  });
});

describe('browser protections (no token, the default)', () => {
  it('refuses requests from other websites', async () => {
    const r = await app.inject({ method: 'POST', url: '/api/memory', headers: { origin: 'https://evil.example' }, payload: { title: 'x' } });
    expect(r.statusCode).toBe(403);
    expect((await get('/api/memory', { 'sec-fetch-site': 'cross-site' })).statusCode).toBe(403);
    expect((await get('/api/memory', { origin: 'null' })).statusCode).toBe(403);
    expect(platform.catalog.list('Memory')).toHaveLength(0);
  });

  it('does not grant CORS to arbitrary origins, only the dev server', async () => {
    const evil = await app.inject({ method: 'OPTIONS', url: '/api/memory', headers: { origin: 'https://evil.example', 'access-control-request-method': 'POST' } });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const dev = await app.inject({ method: 'OPTIONS', url: '/api/memory', headers: { origin: 'http://localhost:5173', 'access-control-request-method': 'POST' } });
    expect(dev.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });

  it('allows same-origin browser requests and plain clients', async () => {
    expect((await get('/api/memory', { host: 'localhost:4317', origin: 'http://localhost:4317', 'sec-fetch-site': 'same-origin' })).statusCode).toBe(200);
    expect((await get('/api/memory', { host: '127.0.0.1:4317' })).statusCode).toBe(200);
  });

  it('blocks DNS rebinding: unknown Host headers are refused without a token', async () => {
    expect((await get('/api/toolbox', { host: 'attacker.example:4317' })).statusCode).toBe(403);
    expect((await get('/v1/models', { host: 'attacker.example:4317' })).statusCode).toBe(403);
    process.env.T_CAP_ALLOWED_HOSTS = 'tcap.lan';
    expect((await get('/api/memory', { host: 'tcap.lan:4317' })).statusCode).toBe(200);
  });

  it('isn’t open to everyone when a proxy or a tunnel in front calls it localhost', async () => {
    const from = (ip: string, host = 'localhost:4317') => get('/api/memory', { host, 'x-forwarded-for': ip });
    for (const ip of ['198.51.100.7', '127.0.0.1, 10.1.2.3', '10.1.2.3, 127.0.0.1', '2001:db8::1', 'unknown', '127x']) {
      const res = await from(ip);
      expect(res.statusCode, ip).toBe(403);
      expect(res.json().error).toContain('Set T_CAP_TOKEN');
    }
    expect((await get('/api/memory', { host: 'localhost', 'x-real-ip': '198.51.100.7' })).statusCode).toBe(403);
    for (const ip of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect((await from(ip)).statusCode, ip).toBe(200); // a proxy for yourself
    process.env.T_CAP_ALLOWED_HOSTS = 'my-box.lan'; // you said that this name may
    expect((await from('192.168.0.7', 'my-box.lan')).statusCode).toBe(200);
    process.env.T_CAP_TOKEN = 'secret';
    expect((await get('/api/memory', { host: 'localhost', 'x-forwarded-for': '198.51.100.7', authorization: 'Bearer secret' })).statusCode).toBe(200);
  });

  it('with a token set, any Host is fine (the token protects it)', async () => {
    process.env.T_CAP_TOKEN = 'secret';
    expect((await get('/api/memory', { host: '192.168.1.20:4317', authorization: 'Bearer secret' })).statusCode).toBe(200);
  });
});
