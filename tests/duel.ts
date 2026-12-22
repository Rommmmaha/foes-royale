// Two-client PvP verification against a live server (`bun run tests/duel.ts [url]`).
// A drops at a house, loots a gun, shoots B; B stays still. Verifies bullet damage, death, kill credit.

import { PROTOCOL_VERSION, createPlayerViewState, encodeCmd, encodePing, decodeTickFrame, qAng, type LootRec, type OwnState, type SnapshotData } from '../src/shared/protocol';
import { CMD_MS, GUNS, ST_ACTIVE, ST_DEAD } from '../src/shared/config';
import { getMap } from '../src/shared/mapgen';
import { WalkGrid } from '../src/server/path';

const base = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const room = `duel${Date.now().toString(36)}`;
const wsBase = base.replace(/^http/, 'ws');
const map = getMap();
const walk = new WalkGrid(map);

function log(...a: unknown[]): void { console.log('[duel]', ...a); }

const fillers: WebSocket[] = [];

/** Idle human sockets keep the 16-actor lobby bot-free (no bots at 16+ humans). */
function openDummy(name: string, token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws?room=${room}`);
    const timer = setTimeout(() => reject(new Error(`filler ${name} hello timeout`)), 8000);
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ t: 'hello', name, token, v: PROTOCOL_VERSION, wait: false }));
    });
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const m = JSON.parse(ev.data) as { t?: string };
        if (m.t === 'welcome') { clearTimeout(timer); resolve(ws); }
      } catch { /* ignore */ }
    });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`filler ${name} ws error`)); });
  });
}

class Client {
  name: string;
  ws: WebSocket;
  id = 0;
  own: SnapshotData['own'] | null = null;
  snap: SnapshotData | null = null;
  events: Record<string, unknown>[] = [];
  lootMap = new Map<number, LootRec>();
  prevOwn: OwnState | null = null;
  playerView = createPlayerViewState();
  seq = 0;
  moveX = 0;
  moveY = 0;
  aim = 0;
  attack = false;
  slot = 0;
  private edgeInteract = false;
  private edgeReload = false;
  private edgeHeal = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(name: string) {
    this.name = name;
    this.ws = new WebSocket(`${wsBase}/ws?room=${room}`);
    this.ws.binaryType = 'arraybuffer';
    this.ws.addEventListener('open', () => {
      this.ws.send(JSON.stringify({ t: 'hello', name, token: `duel_${name}_${room}`, v: PROTOCOL_VERSION, skin: [1, 2, 3, 4] }));
    });
    this.ws.addEventListener('message', (e) => {
      if (typeof e.data === 'string') {
        const ev = JSON.parse(e.data) as Record<string, unknown>;
        this.events.push(ev);
        if (ev.t === 'welcome') this.id = ev.id as number;
        return;
      }
      const tick = decodeTickFrame(new Uint8Array(e.data as ArrayBuffer), this.prevOwn, this.playerView);
      if (!tick) return;
      const snap = tick.snap;
      this.prevOwn = snap.own;
      if (snap.resetEntities) this.lootMap.clear();
      for (const op of snap.loot) {
        if (op.kind === 0) this.lootMap.delete(op.id);
        else this.lootMap.set(op.id, op);
      }
      snap.loot = [...this.lootMap.values()];
      snap.vehicles = [];
      for (const ev of tick.events) this.events.push(ev as unknown as Record<string, unknown>);
      this.snap = snap;
      this.own = snap.own;
    });
  }
  drop(x: number, y: number): void { this.ws.send(JSON.stringify({ t: 'drop', x, y })); }
  interact(): void { this.edgeInteract = true; }
  reload(): void { this.edgeReload = true; }
  heal(item: number): void { this.edgeHeal = item; }
  start(): void {
    this.timer = setInterval(() => {
      if (this.ws.readyState !== 1) return;
      this.seq++;
      let btn = 0;
      if (this.attack) btn |= 1;
      if (this.edgeInteract) { btn |= 4; this.edgeInteract = false; }
      if (this.edgeReload) { btn |= 8; this.edgeReload = false; }
      let arg = 0;
      if (this.edgeHeal) { btn |= 16; arg = this.edgeHeal; this.edgeHeal = 0; }
      this.ws.send(encodeCmd({ seq: this.seq, mx: Math.round(this.moveX), my: Math.round(this.moveY), aim: qAng(this.aim), buttons: btn, slot: this.slot, arg }));
    }, CMD_MS);
  }
  stop(): void { if (this.timer) clearInterval(this.timer); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn: () => boolean, timeoutMs: number, what: string): Promise<void> {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > timeoutMs) throw new Error(`timeout waiting for ${what}`);
    await sleep(40);
  }
}

function moveToward(c: Client, tx: number, ty: number, speed = 127): void {
  const o = c.own!;
  const dx = tx - o.x, dy = ty - o.y;
  const d = Math.hypot(dx, dy);
  if (d < 1) { c.moveX = 0; c.moveY = 0; return; }
  c.moveX = (dx / d) * speed;
  c.moveY = (dy / d) * speed;
}

async function steerTo(c: Client, tx: number, ty: number, stopDist: number, timeoutMs: number): Promise<boolean> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const o = c.own;
    if (!o || o.state !== ST_ACTIVE) return false;
    if (Math.hypot(o.x - tx, o.y - ty) < stopDist) { c.moveX = 0; c.moveY = 0; return true; }
    moveToward(c, tx, ty);
    await sleep(35);
  }
  c.moveX = 0; c.moveY = 0;
  return false;
}

async function followPath(c: Client, tx: number, ty: number, stopDist: number): Promise<boolean> {
  const o = c.own!;
  const path = walk.findPath(map, o.x, o.y, tx, ty) ?? [{ x: tx, y: ty }];
  for (let i = 0; i < path.length; i++) {
    const last = i === path.length - 1;
    const ok = await steerTo(c, path[i].x, path[i].y, last ? stopDist : 22, 5000);
    if (!ok && last) {
      const o2 = c.own!;
      if (Math.hypot(o2.x - tx, o2.y - ty) < stopDist + 20) return true;
    }
    if (c.own!.state !== ST_ACTIVE) return false;
  }
  return true;
}

let a: Client | null = null;
let b: Client | null = null;
let pinger: ReturnType<typeof setInterval> | null = null;
let failed = false;
try {
  log('room', room);
  const gunSpot = map.lootSpots.find((s) => s.pool === 'military' && s.g)!;

  // Fill the other 14 human seats far from the gun spot so no bots spawn to interfere.
  const spots: { x: number; y: number }[] = [];
  for (const gx of [350, 1800, 3000, 4200, 5650]) for (const gy of [350, 1800, 3000, 4200, 5650]) spots.push({ x: gx, y: gy });
  const farSpots = spots.toSorted((p, q) => Math.hypot(q.x - gunSpot.x, q.y - gunSpot.y) - Math.hypot(p.x - gunSpot.x, p.y - gunSpot.y));
  for (let i = 0; i < 14; i++) fillers.push(await openDummy(`Filler${i}`, `duel_fill_${i}_${room}`));
  a = new Client('DuelistA');
  b = new Client('DuelistB');
  await waitFor(() => a!.id > 0 && b!.id > 0, 5000, 'welcome');
  a.start(); b.start();
  pinger = setInterval(() => {
    const ping = encodePing(Date.now() & 0xffffffff);
    for (const ws of fillers) if (ws.readyState === 1) ws.send(ping);
  }, 8000);
  // Every human must be in the lobby before any drop locks in, or the match starts with bots.
  for (let i = 0; i < 14; i++) fillers[i]!.send(JSON.stringify({ t: 'drop', x: farSpots[i]!.x, y: farSpots[i]!.y }));
  // Both drop on the military base's guaranteed Tier 3 gun spot; landing jitter separates them
  // slightly. (Other buildings only hold a gun when selected by the per-match loot quota.)
  a.drop(gunSpot.x, gunSpot.y);
  b.drop(gunSpot.x + 30, gunSpot.y + 30);
  await waitFor(() => a!.own?.state === ST_ACTIVE && b!.own?.state === ST_ACTIVE, 25000, 'both players active');
  log('landed A at', a.own!.x.toFixed(0), a.own!.y.toFixed(0), '| B at', b.own!.x.toFixed(0), b.own!.y.toFixed(0), '| alive', a.own!.aliveCount);

  // A loots the nearest gun.
  let gunId = 0;
  for (let attempt = 0; attempt < 5 && !gunId; attempt++) {
    if (a.own!.state !== ST_ACTIVE) throw new Error('A died while looting');
    const loot = a.snap!.loot.filter((l) => l.kind >= 1 && l.kind <= 8)
      .map((l) => ({ ...l, d: Math.hypot(l.x - a!.own!.x, l.y - a!.own!.y) }))
      .toSorted((x, y) => x.d - y.d)[0];
    if (!loot) { await sleep(200); continue; }
    log(`looting gun kind=${loot.kind} at dist ${loot.d.toFixed(0)}`);
    await followPath(a, loot.x, loot.y, 50);
    for (let k = 0; k < 4 && !(a.own!.w1 || a.own!.w2); k++) {
      a.interact();
      await sleep(180);
    }
    gunId = a.own!.w1 || a.own!.w2;
  }
  if (!gunId) throw new Error('A failed to pick up a gun');
  const gun = GUNS[gunId]!;
  a.slot = a.own!.w1 ? 1 : 2;
  log('A armed with', gun.name, 'mag', a.own!.w1 ? a.own!.mag1 : a.own!.mag2);
  await sleep(300);

  // Move into a comfortable firing position with line of sight to B.
  await followPath(a, b!.own!.x, b!.own!.y, 260);
  log('A at', a.own!.x.toFixed(0), a.own!.y.toFixed(0), '| B at', b!.own!.x.toFixed(0), b!.own!.y.toFixed(0));

  // Aim at B and hold fire.
  const hpBefore = b.own!.hp;
  const t0 = Date.now();
  let sawHpDrop = false;
  while (Date.now() - t0 < 8000) {
    const ao = a.own!;
    const bo = b.own!;
    if (bo.state === ST_DEAD) break;
    if (ao.state !== ST_ACTIVE) throw new Error('A died while shooting (bot interference?)');
    if (bo.hp < hpBefore) sawHpDrop = true;
    // Keep a good distance: close in if too far for the gun.
    const dx = bo.x - ao.x, dy = bo.y - ao.y;
    const dist = Math.hypot(dx, dy);
    a.aim = Math.atan2(dy, dx);
    if (dist > gun.range * 0.85) moveToward(a, bo.x, bo.y); else { a.moveX = 0; a.moveY = 0; }
    a.attack = dist <= gun.range * 0.95;
    await sleep(30);
  }
  a.attack = false; a.moveX = 0; a.moveY = 0;
  await sleep(400);

  const kills = a.events.filter((e) => e.t === 'kill');
  const killEv = kills.find((e) => e.kid === a!.id && e.vid === b!.id) as { w?: number } | undefined;
  const shEv = a.events.filter((e) => e.t === 'sh' && e.o === a!.id);
  log('events: sh(for A)=', shEv.length, 'kills=', JSON.stringify(kills.map((k) => `${k.kn ?? k.kid}|${k.vn ?? k.vid}|w${k.w}`)));
  log('B state=', b.own!.state, 'hp=', b.own!.hp, '| A kills=', a.own!.kills, '| hp dropped before death=', sawHpDrop);
  if (!killEv) throw new Error('no kill event crediting A for B');
  if (killEv.w !== gunId) throw new Error(`kill weapon id ${killEv.w} != ${gunId}`);
  if (b.own!.state !== ST_DEAD) throw new Error('B is not dead');
  if (a.own!.kills < 1) throw new Error('A kill counter did not increment'); // bots may add extra kills
  if (shEv.length === 0) throw new Error('no shoot events from A');
  if (!sawHpDrop) log('note: B dropped from full hp to dead between samples (fine)');
  log('PASS: bullets damaged and killed B; kill credit, weapon id and counters are correct.');
} catch (err) {
  failed = true;
  console.error('[duel] FAIL:', err instanceof Error ? err.message : err);
  try {
    if (a?.own) log('A:', JSON.stringify({ state: a.own.state, hp: a.own.hp, x: a.own.x, y: a.own.y, w1: a.own.w1, w2: a.own.w2, kills: a.own.kills, alive: a.own.aliveCount }));
    if (b?.own) log('B:', JSON.stringify({ state: b.own.state, hp: b.own.hp, x: b.own.x, y: b.own.y }));
  } catch { /* ignore */ }
} finally {
  if (pinger) clearInterval(pinger);
  a?.stop(); b?.stop();
  try { a?.ws.close(); b?.ws.close(); } catch { /* ignore */ }
  for (const ws of fillers) { try { ws.close(); } catch { /* ignore */ } }
  await sleep(200);
  process.exit(failed ? 1 : 0);
}
