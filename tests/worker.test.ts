// Worker entry tests: routing, origin checks, room validation, status cache and security headers.
import { describe, expect, test } from 'bun:test';
import worker from '../src/server/worker';

interface Call {
  url: string;
  method: string;
}

function makeEnv(opts: { ok?: boolean; status?: number } = {}) {
  const calls: Call[] = [];
  const env: any = {
    ASSETS: { fetch: async () => new Response('<html>asset</html>', { status: 200, headers: { 'content-type': 'text/html' } }) },
    ARENA: {
      idFromName: (name: string) => name,
      get: (id: string) => ({
        fetch: async (req: Request | string) => {
          const r = typeof req === 'string' ? new Request(req) : req;
          calls.push({ url: r.url, method: r.method });
          const u = new URL(r.url);
          if (u.pathname === '/status') {
            return Response.json({ ok: opts.ok ?? true, degraded: !(opts.ok ?? true), room: id.replace(/^room:/, ''), online: 3 }, { status: opts.status ?? 200 });
          }
          return new Response(null, { status: 200, headers: { 'x-do': 'ws' } });
        },
      }),
    },
  };
  return { env, calls };
}

const ctx: any = { waitUntil() {} };

describe('worker entry', () => {
  test('routes /ws and /api/status, validates rooms, and serves assets', async () => {
    const { env, calls } = makeEnv();
    const status = await worker.fetch(new Request('https://foes.example/api/status?room=Custom'), env, ctx);
    expect(status.status).toBe(200);
    expect(status.headers.get('cache-control')).toBe('public, max-age=60');
    expect(status.headers.get('x-content-type-options')).toBe('nosniff');
    expect(status.headers.get('x-frame-options')).toBe('DENY');
    expect(((await status.json()) as { room: string }).room).toBe('custom');
    expect(calls[0].url).toBe('https://do/status?room=custom');

    // /api/health is gone (404 JSON) and unknown API paths do not reach the DO.
    const health = await worker.fetch(new Request('https://foes.example/api/health?room=evil'), env, ctx);
    expect(health.status).toBe(404);
    expect(health.headers.get('x-content-type-options')).toBe('nosniff');
    expect(calls.length).toBe(1);

    // Static page goes to ASSETS.
    const page = await worker.fetch(new Request('https://foes.example/'), env, ctx);
    expect(await page.text()).toContain('asset');

    // Any valid room gets its own DO; invalid names fold into arena.
    const { env: other, calls: otherCalls } = makeEnv();
    await worker.fetch(new Request('https://foes.example/api/status?room=other'), other, ctx);
    expect(otherCalls[0].url).toBe('https://do/status?room=other');
    const { env: invalid, calls: invalidCalls } = makeEnv();
    await worker.fetch(new Request('https://foes.example/api/status?room=bad%20name'), invalid, ctx);
    expect(invalidCalls[0].url).toBe('https://do/status?room=arena');
  });

  test('rejects cross-origin WebSocket upgrades and cross-site status GETs', async () => {
    const { env, calls } = makeEnv();
    const wsBad = await worker.fetch(new Request('https://foes.example/ws?room=arena', {
      headers: { Upgrade: 'websocket', Origin: 'https://evil.example' },
    }), env, ctx);
    expect(wsBad.status).toBe(403);
    expect(calls.length).toBe(0);

    const wsGood = await worker.fetch(new Request('https://foes.example/ws?room=arena', {
      headers: { Upgrade: 'websocket', Origin: 'https://foes.example' },
    }), env, ctx);
    expect(wsGood.status).toBe(200);
    expect(calls.length).toBe(1);

    const crossSite = await worker.fetch(new Request('https://foes.example/api/status?room=arena', {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    }), env, ctx);
    expect(crossSite.status).toBe(403);
    const evilOrigin = await worker.fetch(new Request('https://foes.example/api/status?room=arena', {
      headers: { Origin: 'https://evil.example' },
    }), env, ctx);
    expect(evilOrigin.status).toBe(403);
    const sameSite = await worker.fetch(new Request('https://foes.example/api/status?room=arena', {
      headers: { 'Sec-Fetch-Site': 'same-origin', Origin: 'https://foes.example' },
    }), env, ctx);
    expect(sameSite.status).toBe(200);
  });

  test('caches /api/status at the edge and passes DO status through', async () => {
    const store = new Map<string, Response>();
    const origCaches = (globalThis as any).caches;
    (globalThis as any).caches = {
      default: {
        match: async (req: Request) => store.get(req.url)?.clone(),
        put: async (req: Request, res: Response) => { store.set(req.url, res); },
      },
    };
    try {
      const { env, calls } = makeEnv();
      const pending: Promise<unknown>[] = [];
      const localCtx: any = { waitUntil: (p: Promise<unknown>) => { pending.push(p); } };
      const first = await worker.fetch(new Request('https://foes.example/api/status?room=arena'), env, localCtx);
      expect(first.status).toBe(200);
      await Promise.all(pending);
      const second = await worker.fetch(new Request('https://foes.example/api/status?room=arena'), env, localCtx);
      expect(second.status).toBe(200);
      expect(calls.length).toBe(1); // second request served from the cache
      expect(second.headers.get('cache-control')).toBe('public, max-age=60');
    } finally {
      (globalThis as any).caches = origCaches;
    }
  });
});
