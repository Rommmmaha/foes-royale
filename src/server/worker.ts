// Worker entry: routes /ws + /api/status to the Arena Durable Object and serves static assets from the edge.
// Runs first only for /ws and /api/* (see wrangler.jsonc); every other request is served from the
// static asset store directly at the edge.

import { Arena } from './arena';
import { resolveRoomName } from '../shared/config';

export { Arena };

/**
 * Browsers always send Origin on WebSocket handshakes. Only accept it when it matches the host
 * that served the page (blocks third-party sites from using the room as a free WebSocket backend).
 * Non-browser clients (no Origin) are still allowed; the game has no cookie auth to hijack.
 */
function originAllowed(request: Request, url: URL): boolean {
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return true;
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === url.host;
  } catch {
    return false;
  }
}

/** Cross-site GETs (img/fetch from other origins) must not be able to burn room status quota. */
function crossSiteRequest(request: Request, url: URL): boolean {
  const site = request.headers.get('Sec-Fetch-Site');
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = request.headers.get('Origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== url.host;
  } catch {
    return true;
  }
}

/** /api/status is identical for every visitor of a room; cache it for the landing poll interval. */
const STATUS_CACHE_SECONDS = 60;

const API_SECURITY_HEADERS: Record<string, string> = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
};

function json(body: string, status: number, extra: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...API_SECURITY_HEADERS,
      ...extra,
    },
  });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/') && url.pathname !== '/api/status') {
      return json(JSON.stringify({ error: 'not_found' }), 404);
    }
    if (url.pathname === '/ws' || url.pathname === '/api/status') {
      if (url.pathname === '/ws' && !originAllowed(request, url)) {
        return json(JSON.stringify({ error: 'forbidden', message: 'Cross-origin connections are not allowed.' }), 403);
      }
      if (url.pathname === '/api/status' && crossSiteRequest(request, url)) {
        return json(JSON.stringify({ error: 'forbidden', message: 'Cross-origin requests are not allowed.' }), 403);
      }
      // Any valid room name gets its own Durable Object; invalid names fold into "arena".
      const room = resolveRoomName(url.searchParams.get('room') ?? '');
      const stub = env.ARENA.get(env.ARENA.idFromName(`room:${room}`));

      if (url.pathname === '/api/status') {
        const cacheKey = new Request(`https://status-cache.invalid/room/${encodeURIComponent(room)}`, { method: 'GET' });
        const cache = typeof caches !== 'undefined'
          ? (caches as unknown as { default?: Cache }).default
          : undefined;
        if (cache) {
          const hit = await cache.match(cacheKey);
          if (hit) return hit;
        }
        const res = await stub.fetch(`https://do/status?room=${encodeURIComponent(room)}`);
        const body = await res.text();
        const out = json(body, res.status, { 'cache-control': `public, max-age=${STATUS_CACHE_SECONDS}` });
        if (cache && res.ok) ctx.waitUntil(cache.put(cacheKey, out.clone()));
        return out;
      }

      return stub.fetch(request);
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
