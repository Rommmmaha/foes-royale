// Production probe: checks the room status, the static shell + hashed JS bundle, and a real
// WebSocket upgrade (without hello, so no seat or player state is touched).
// Usage: BASE=https://your.domain bun run tests/probe.ts (defaults to http://127.0.0.1:8787)

export {};

const base = (process.env.BASE ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const wsBase = base.replace(/^http/, 'ws');

async function checkStatus(): Promise<string> {
  const res = await fetch(`${base}/api/status?room=arena`);
  if (!res.ok) throw new Error(`status HTTP ${res.status}`);
  const d = (await res.json()) as Record<string, unknown>;
  if (d.ok !== true) throw new Error(`status not ok: ${JSON.stringify(d)}`);
  if (typeof d.online !== 'number') throw new Error('status missing online count');
  if (typeof d.tickHz !== 'number') throw new Error('status missing tickHz');
  return `${d.online} online, ${d.tickHz} Hz, tickResets ${String(d.tickResets)}`;
}

async function checkAssets(): Promise<string> {
  const home = await fetch(`${base}/`);
  if (!home.ok) throw new Error(`/ HTTP ${home.status}`);
  const html = await home.text();
  if (!html.includes('<title>Foes Royale')) throw new Error('/ is not the game shell');
  const m = html.match(/<script[^>]+src="(\/assets\/[^"]+\.js)"/);
  if (!m) throw new Error('/ has no hashed /assets JS bundle');
  const asset = await fetch(`${base}${m[1]}`);
  if (!asset.ok) throw new Error(`asset ${m[1]} HTTP ${asset.status}`);
  const js = await asset.text();
  if (js.length < 50_000 || js.trimStart().startsWith('<!')) throw new Error('asset bundle looks wrong');
  return `${m[1]} (${Math.round(js.length / 1024)} KB)`;
}

async function checkWebSocket(): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws?room=arena`);
    const timer = setTimeout(() => { try { ws.close(); } catch { /* ignore */ } reject(new Error('ws upgrade timeout')); }, 6000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      try { ws.close(1000); } catch { /* ignore */ }
      resolve('upgrade ok');
    });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('ws upgrade failed')); });
    ws.addEventListener('close', (ev) => {
      clearTimeout(timer);
      if (ev.code === 4001) resolve('room full (close 4001)');
      else if (ev.code === 1006) reject(new Error('ws upgrade failed (1006)'));
    });
  });
}

try {
  const status = await checkStatus();
  const asset = await checkAssets();
  const ws = await checkWebSocket();
  console.log(`ok: ${status}; ${asset}; ${ws}`);
} catch (err) {
  console.error(`probe failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
