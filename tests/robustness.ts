// Live-server robustness checks (needs a running server: `bun run dev` or a deployment):
//  - /api/status exposes loop-health counters
//  - silent, never-hello'd sockets cannot lock real players out (oldest pending are evicted)
//  - cross-origin WebSocket upgrades are rejected
//  - oversized frames are closed with 1008
//  - a dropped player can reconnect inside the grace window and keep their character
// Usage: bun run tests/robustness.ts [http://127.0.0.1:8787]

import { createPlayerViewState, encodeCmd, decodeSnapshot, PROTOCOL_VERSION, type SnapshotData } from '../src/shared/protocol';
import { CMD_MS, DROP_MS, MP_PLAYING, ST_ACTIVE } from '../src/shared/config';

const base = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const wsBase = base.replace(/^http/, 'ws');
const room = `robust${Date.now().toString(36)}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (...a: unknown[]) => console.log('[robust]', ...a);
function fail(msg: string): never { console.error('[robust] FAIL:', msg); process.exit(1); }
async function waitFor(fn: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > timeoutMs) fail(`timeout waiting for ${what}`);
    await sleep(40);
  }
}

class Client {
  ws: WebSocket;
  id = 0;
  phase = -1;
  snap: SnapshotData | null = null;
  playerView = createPlayerViewState();
  closed: { code: number; reason: string } | null = null;
  opened = false;
  helloed = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private seq = 0;
  constructor(url: string, headers?: Record<string, string>) {
    this.ws = headers ? new WebSocket(url, { headers } as unknown as string[]) : new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';
    this.ws.addEventListener('open', () => { this.opened = true; });
    this.ws.addEventListener('close', (ev) => { this.closed = { code: ev.code, reason: ev.reason }; });
    this.ws.addEventListener('error', () => { /* close follows */ });
    this.ws.addEventListener('message', (e) => {
      if (typeof e.data === 'string') {
        try {
          const ev = JSON.parse(e.data) as Record<string, unknown>;
          if (ev.t === 'welcome') { this.id = ev.id as number; this.helloed = true; }
        } catch { /* ignore */ }
        return;
      }
      const u8 = new Uint8Array(e.data as ArrayBuffer);
      if (u8[0] === 0x82) return;
      const s = decodeSnapshot(u8, this.snap?.own ?? null, this.playerView);
      if (s) { this.snap = s; this.phase = s.own.matchPhase; }
    });
  }
  send(obj: unknown): void { this.ws.send(JSON.stringify(obj)); }
  startCommands(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.ws.readyState !== 1) return;
      this.seq++;
      this.ws.send(encodeCmd({ seq: this.seq, mx: 0, my: 0, aim: 0, buttons: 0, slot: 0, arg: 0 }));
    }, CMD_MS);
  }
  stop(): void { if (this.timer) { clearInterval(this.timer); this.timer = null; } try { this.ws.close(1000); } catch { /* ignore */ } }
}

// 1. /api/status carries loop health
{
  const res = await fetch(`${base}/api/status?room=${room}`);
  if (!res.ok) fail(`status returned HTTP ${res.status}`);
  const s = (await res.json()) as Record<string, unknown>;
  if (s.ok !== true || s.degraded !== false) fail(`status not healthy: ${JSON.stringify(s)}`);
  if (s.tickErrors !== 0 || typeof s.botErrors !== 'number' || typeof s.badFrames !== 'number') fail('status missing error counters');
  // Valid room names route to their own room.
  if (s.room !== room) fail(`room mismatch in status: ${String(s.room)}`);
  log('status health fields ok:', JSON.stringify({ ok: s.ok, tickErrors: s.tickErrors, botErrors: s.botErrors, uptimeMs: s.uptimeMs }));
}

// 2. Silent sockets cannot lock the room
{
  const silent: Client[] = [];
  for (let i = 0; i < 14; i++) silent.push(new Client(`${wsBase}/ws?room=${room}`));
  await sleep(700);
  const hero = new Client(`${wsBase}/ws?room=${room}`);
  await waitFor(() => hero.opened, 5000, 'hero socket open');
  hero.send({ t: 'hello', name: 'Hero', token: `hero_${room}_1234`, v: PROTOCOL_VERSION });
  await waitFor(() => hero.helloed, 5000, 'hero welcome despite 14 silent sockets');
  log('hero joined past 14 silent sockets; id =', hero.id);
  hero.stop();
  for (const s of silent) { try { s.ws.close(); } catch { /* ignore */ } }
  await sleep(300);
}

// 3. Cross-origin upgrades are rejected
{
  const evil = new Client(`${wsBase}/ws?room=${room}`, { Origin: 'https://evil.example' });
  await sleep(900);
  if (evil.helloed) fail('cross-origin WebSocket was accepted');
  evil.send({ t: 'hello', name: 'Evil', token: `evil_${room}_12345`, v: PROTOCOL_VERSION });
  await sleep(400);
  if (evil.helloed) fail('cross-origin hello succeeded');
  log('cross-origin WebSocket rejected (opened=' + String(evil.opened) + ', closed=' + JSON.stringify(evil.closed) + ')');
}

// 4. Oversized frames get the socket closed with 1008
{
  const c = new Client(`${wsBase}/ws?room=${room}`);
  await waitFor(() => c.opened, 5000, 'frame-test socket open');
  c.send({ t: 'hello', name: 'Framer', token: `framer_${room}_123`, v: PROTOCOL_VERSION });
  await waitFor(() => c.helloed, 5000, 'frame-test welcome');
  c.ws.send(new Uint8Array(256));
  await waitFor(() => c.closed !== null, 4000, 'socket closed after oversized frame');
  if (c.closed!.code !== 1008) fail(`expected close code 1008, got ${c.closed!.code}`);
  log('oversized frame closed with 1008');
}

// 5. Reconnect inside the grace window rebinds to the same character
{
  const token = `recon_${room}_12345`;
  const a = new Client(`${wsBase}/ws?room=${room}`);
  await waitFor(() => a.opened, 5000, 'player socket open');
  a.send({ t: 'hello', name: 'Reconnector', token, v: PROTOCOL_VERSION });
  a.startCommands();
  await waitFor(() => a.helloed, 5000, 'welcome');
  // Open field far from every bot drop hotspot, so bots cannot shove or attack during the grace window.
  a.send({ t: 'drop', x: 4500, y: 1500 });
  await waitFor(() => a.snap?.own.state === ST_ACTIVE && a.phase === MP_PLAYING, 45000, 'landing');
  await sleep(DROP_MS > 0 ? 300 : 0);
  const before = a.snap!.own;
  const idBefore = a.id;
  log(`landed id=${idBefore} at (${before.x.toFixed(0)}, ${before.y.toFixed(0)}) phase=${a.phase}`);
  a.stop(); // hard drop

  await sleep(1200); // inside the 12 s grace window
  const b = new Client(`${wsBase}/ws?room=${room}`);
  await waitFor(() => b.opened, 5000, 'reconnect socket open');
  b.send({ t: 'hello', name: 'SomethingElse', token, v: PROTOCOL_VERSION });
  b.startCommands();
  await waitFor(() => b.helloed && b.snap !== null, 5000, 'reconnect welcome + snapshot');
  if (b.id !== idBefore) fail(`reconnect created a new actor: ${idBefore} -> ${b.id}`);
  const after = b.snap!.own;
  if (after.state !== ST_ACTIVE) fail(`reconnected character is not active (state ${after.state})`);
  if (Math.hypot(after.x - before.x, after.y - before.y) > 25) fail('reconnected character position changed unexpectedly');
  log(`reconnected to the same character id=${b.id} state=${after.state} pos=(${after.x.toFixed(0)}, ${after.y.toFixed(0)})`);
  b.stop();
}

log('PASS: health counters, pending-socket eviction, origin check, frame limits and reconnect grace all work.');
process.exit(0);
