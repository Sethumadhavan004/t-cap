import crypto from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../lib/util.js';

/**
 * One guard for everything that isn't the static page.
 *
 * T-Cap runs on one person's computer, reads every chat on it and can open programs. So the question
 * is never "may this person do that", only "is this that person, and not a web page or another computer".
 *
 * Decisions are made on the *matched route* (`req.routeOptions.url`), never on the raw URL:
 * the router percent-decodes paths, so `/%61pi/tasks` is served by `/api/tasks` and a raw
 * `startsWith('/api/')` check would wave it through.
 *
 * Three layers, in order:
 *  1. Browser origin: a page on another site must not drive this API, even though browsers
 *     happily send requests to localhost. Foreign `Origin` headers and `Sec-Fetch-Site:
 *     cross-site` are refused. (curl and the tools send neither.)
 *  2. Host allowlist, when no token is configured: stops DNS rebinding, where an attacker's
 *     domain resolves to 127.0.0.1 so their page counts as same-origin.
 *  3. T_CAP_TOKEN, when set, is asked for everywhere except /api/health and the one-use tickets of
 *     a terminal. The models for Claude Code and OpenCode also take the token those tools were given.
 */
export interface SecurityOptions {
  publicUrl: string;
  gatewayToken: () => string;
}

/** Is it alive, and a terminal that shows its own one-use ticket (tasks/open-task.ts). */
const PUBLIC_ROUTES = new Set(['/api/health', '/api/tasks/ticket']);

/** Token comparison that takes the same time whether the first or the last character differs. */
export function sameToken(given: string, expected: string | undefined) {
  if (!given || !expected) return false;
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

const LOOPBACK = ['localhost', '127.0.0.1', '::1', '[::1]'];
const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

const list = (v?: string) =>
  (v ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

export function hostnameOf(host: string) {
  const h = host.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1); // [::1]:4317
  const i = h.lastIndexOf(':');
  return i > -1 && h.indexOf(':') === i ? h.slice(0, i) : h;
}

const part = (address: string, which: 'hostname' | 'origin') => {
  try {
    return new URL(address)[which].toLowerCase();
  } catch {
    return '';
  }
};

export function registerSecurity(app: FastifyInstance, opts: SecurityOptions) {
  const allowedHosts = () => new Set([...LOOPBACK, part(opts.publicUrl, 'hostname'), ...list(process.env.T_CAP_ALLOWED_HOSTS)].filter(Boolean));
  const allowedOrigins = () => new Set([...DEV_ORIGINS, part(opts.publicUrl, 'origin'), ...list(process.env.T_CAP_ALLOWED_ORIGINS)].filter(Boolean));

  const originAllowed = (req: FastifyRequest, origin: string) => {
    const o = origin.toLowerCase();
    if (allowedOrigins().has(o)) return true;
    // Same-origin requests carry Origin = scheme://Host of this very server.
    const host = String(req.headers.host ?? '').toLowerCase();
    return !!host && (o === `http://${host}` || o === `https://${host}`);
  };

  app.addHook('onRequest', async (req) => {
    const route = req.routeOptions?.url ?? '';
    // The MCP endpoint is the API by another door: same tokens, same rules.
    const isApi = route.startsWith('/api/') || route === '/mcp';
    const isGateway = route.startsWith('/v1/') || route.startsWith('/anthropic/');
    if (!isApi && !isGateway) return; // static UI files and the SPA fallback are public

    // 1. Browser origin
    const origin = req.headers.origin;
    if (origin === 'null') throw new HttpError(403, 'Requests from opaque origins are not allowed');
    if (origin && !originAllowed(req, origin)) throw new HttpError(403, `Origin ${origin} is not allowed. Add it to T_CAP_ALLOWED_ORIGINS if this is intended.`);
    if (!origin && req.headers['sec-fetch-site'] === 'cross-site') throw new HttpError(403, 'Cross-site requests are not allowed');

    // 2. Host allowlist (DNS rebinding) when nothing else protects the server.
    const token = process.env.T_CAP_TOKEN;
    if (!token) {
      const host = hostnameOf(String(req.headers.host ?? ''));
      if (!allowedHosts().has(host)) throw new HttpError(403, `Host "${host}" is not allowed. Set T_CAP_TOKEN to serve on a network address, or add the host to T_CAP_ALLOWED_HOSTS.`);
      // A proxy or a tunnel that calls us "localhost" says so with this header. Nobody meant to open T-Cap to everyone.
      const from = list(`${req.headers['x-forwarded-for'] ?? ''},${req.headers['x-real-ip'] ?? ''}`);
      if (LOOPBACK.includes(host) && from.some((ip) => !/^(127\.|\[?::1\]?$|::ffff:127\.)/.test(ip)))
        throw new HttpError(403, 'T-Cap is reached from another computer here, through a proxy, and nothing protects it yet. Set T_CAP_TOKEN, start T-Cap again, and sign in with it.');
      return;
    }

    // 3. The token. Only in a header: what stands in an address ends up in the logs of every proxy on the way.
    if (PUBLIC_ROUTES.has(route)) return;
    const given = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '') || String(req.headers['x-api-key'] ?? '');
    if (sameToken(given, token) || (isGateway && sameToken(given, opts.gatewayToken()))) return;
    throw new HttpError(401, isGateway ? 'Invalid gateway token' : 'Missing or invalid token (T_CAP_TOKEN)');
  });
}

/** CORS only for explicitly listed origins (the Vite dev server, T_CAP_PUBLIC_URL, T_CAP_ALLOWED_ORIGINS). */
export function corsOrigin(publicUrl: string) {
  return (origin: string | undefined, cb: (err: Error | null, allow: boolean) => void) => {
    if (!origin) return cb(null, false);
    const ok = new Set([...DEV_ORIGINS, part(publicUrl, 'origin'), ...list(process.env.T_CAP_ALLOWED_ORIGINS)]);
    cb(null, ok.has(origin.toLowerCase()));
  };
}
