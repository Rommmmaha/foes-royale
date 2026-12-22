// Headless smoke test: plays the real game over WebSocket against `wrangler dev` (or a deployed URL).
// Usage: bun run tests/smoke.ts [http://127.0.0.1:8787] [room]

import {
  BTN_ATTACK, BTN_INTERACT, BTN_SPRINT, PROTOCOL_VERSION, createPlayerViewState, decodePing, decodeTickFrame, encodeCmd, encodePing, qAng,
  type LootRec, type OwnState, type SnapshotData,
} from '../src/shared/protocol';
import { CMD_MS, MP_PLAYING, ST_ACTIVE, ST_DROPPING } from '../src/shared/config';
import { getMap } from '../src/shared/mapgen';

const base = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const room = process.argv[3] ?? `smoke${Math.floor(Math.random() * 1e6)}`;
const wsUrl = `${base.replace(/^http/, 'ws')}/ws?room=${room}`;

const map = getMap();
// Drop on a guaranteed gun spawn (gun loot is leaner now): the looting stage always has a target.
const hotspot = map.lootSpots.find((sp) => sp.g && sp.pool === 'city') ?? map.lootSpots.find((sp) => sp.g) ?? map.hotspots[3];

function log(...args: unknown[]): void {
  console.log('[smoke]', ...args);
}

function fail(msg: string): never {
  console.error('[smoke] FAIL:', msg);
  process.exit(1);
}

const ws = new WebSocket(wsUrl);
ws.binaryType = 'arraybuffer';

type Phase = 'boot' | 'lobby' | 'dropping' | 'moving' | 'looting' | 'firing' | 'done';
let stage: Phase = 'boot';
let seq = 0;
let myId = 0;
let latest: SnapshotData | null = null;
let prevOwn: OwnState | null = null;
const playerView = createPlayerViewState();
const lootMap = new Map<number, LootRec>();
let events: Record<string, number> = {};
let shotEvents = 0;
let landX = 0;
let stageStart = 0;
let pongAt: number | null = null;
let pingSentAt = 0;
let finish: (() => void) | null = null;
const done = new Promise<void>((resolve) => { finish = resolve; });

function sendCmd(buttons: number, mx = 0, my = 0, aim = 0, slot = 0, arg = 0): void {
  seq++;
  ws.send(encodeCmd({ seq, mx, my, aim, buttons, slot, arg }));
}

function setStage(next: Phase, snap: SnapshotData): void {
  stage = next;
  stageStart = performance.now();
  if (next === 'moving') {
    landX = snap.own.x;
    log(`landed at (${snap.own.x.toFixed(0)}, ${snap.own.y.toFixed(0)}); alive=${snap.own.aliveCount}/${snap.own.actors} visiblePlayers=${snap.players.length} visibleLoot=${snap.loot.length}`);
  } else if (next === 'looting') {
    const moved = snap.own.x - landX;
    log(`movement ok: dx=${moved.toFixed(1)} in ${(performance.now() - stageStart).toFixed(0)}ms`);
    if (moved < 25) fail('player did not move right');
  } else if (next === 'firing') {
    log(`picked up gun: w1=${snap.own.w1} mag1=${snap.own.mag1} w2=${snap.own.w2} mag2=${snap.own.mag2}`);
    if (snap.own.w1 === 0 && snap.own.w2 === 0) fail('interact did not pick up a weapon');
  } else if (next === 'done') {
    log(`got ${shotEvents} own shot event(s) with q>0`);
  }
}

function onEvent(ev: Record<string, unknown>): void {
  const t = String(ev.t);
  events[t] = (events[t] ?? 0) + 1;
  if (t === 'welcome') {
    myId = ev.id as number;
    // Valid names echo as requested; invalid ones fall back to `arena`.
    if (ev.room !== room && ev.room !== 'arena') fail(`room mismatch: expected ${room}, got ${String(ev.room)}`);
    log('welcome id=', myId, 'room=', ev.room, 'roster=', (ev.roster as unknown[]).length, 'career=', JSON.stringify(ev.career));
    ws.send(JSON.stringify({ t: 'drop', x: hotspot.x, y: hotspot.y }));
  } else if (t === 'sh') {
    if (ev.o === myId && (ev.q as number) > 0) {
      shotEvents++;
    }
  } else if (t === 'end') {
    log('match ended:', ev.wname, 'kills', ev.kills);
  } else if (t === 'kill') {
    log('kill:', ev.kn ?? ev.kid, '->', ev.vn ?? ev.vid, 'w', ev.w);
  }
}

function nearestGun(snap: SnapshotData) {
  let best: SnapshotData['loot'][number] | null = null;
  let bestD = Infinity;
  for (const l of snap.loot) {
    if (l.kind < 1 || l.kind > 8) continue;
    const d = Math.hypot(l.x - snap.own.x, l.y - snap.own.y);
    if (d < bestD) { bestD = d; best = l; }
  }
  return best ? { loot: best, d: bestD } : null;
}

ws.addEventListener('open', () => {
  ws.send(JSON.stringify({ t: 'hello', name: 'SmokeTester', token: 'smoketester_' + room, v: PROTOCOL_VERSION, skin: [2, 1, 3, 4] }));
});
ws.addEventListener('close', () => {
  if (stage !== 'done') fail(`socket closed early in stage ${stage}`);
});
ws.addEventListener('message', (e) => {
  if (typeof e.data === 'string') {
    try { onEvent(JSON.parse(e.data) as Record<string, unknown>); } catch { /* ignore */ }
    return;
  }
  const u8 = new Uint8Array(e.data as ArrayBuffer);
  if (u8[0] === 0x82) {
    const t = decodePing(u8);
    if (t !== null) pongAt = t;
    return;
  }
  const tick = decodeTickFrame(u8, prevOwn, playerView);
  if (!tick) return;
  const snap = tick.snap;
  prevOwn = snap.own;
  if (snap.resetEntities) lootMap.clear();
  for (const op of snap.loot) {
    if (op.kind === 0) lootMap.delete(op.id);
    else lootMap.set(op.id, op);
  }
  snap.loot = [...lootMap.values()];
  snap.vehicles = [];
  for (const ev of tick.events) onEvent(ev as unknown as Record<string, unknown>);
  latest = snap;
  const own = snap.own;
  if (stage === 'boot' || stage === 'lobby') {
    if (own.state === ST_DROPPING) setStage('dropping', snap);
  }
  if (stage === 'dropping' && own.state === ST_ACTIVE) setStage('moving', snap);
});

// 30 Hz command loop, mimics the real client.
const tick = setInterval(() => {
  if (ws.readyState !== WebSocket.OPEN) return;
  const snap = latest;
  if (!snap) return;
  const own = snap.own;
  const elapsed = performance.now() - stageStart;
  if (stage !== 'moving' && stage !== 'looting' && stage !== 'firing') {
    sendCmd(0, 0, 0, 0, 0);
    return;
  }
  if (own.state !== ST_ACTIVE) {
    sendCmd(0, 0, 0, 0, 0);
    return;
  }
  if (stage === 'moving') {
    sendCmd(BTN_SPRINT, 127, 0, 0, 0);
    if (own.x - landX >= 30 || elapsed > 1800) setStage('looting', snap);
    return;
  }
  if (stage === 'looting') {
    const target = nearestGun(snap);
    const have = own.w1 > 0 || own.w2 > 0;
    if (have) { setStage('firing', snap); return; }
    if (!target || elapsed > 12000) {
      // No gun visible: wander toward a random direction.
      sendCmd(BTN_SPRINT, 90, 90, 0, 0);
      return;
    }
    const dx = target.loot.x - own.x;
    const dy = target.loot.y - own.y;
    const d = Math.max(1, Math.hypot(dx, dy));
    const aim = qAng(Math.atan2(dy, dx));
    if (d < 46) sendCmd(BTN_INTERACT, 0, 0, aim, 0);
    else sendCmd(BTN_SPRINT, Math.round((dx / d) * 127), Math.round((dy / d) * 127), aim, 0);
    return;
  }
  if (stage === 'firing') {
    const slot = own.w1 > 0 ? 1 : 2;
    sendCmd(BTN_ATTACK, 0, 0, 0, slot);
    if (shotEvents > 0 && elapsed > 350) setStage('done', snap);
  }
}, CMD_MS);

let lastLog = 0;
const watch = setInterval(() => {
  const snap = latest;
  if (!snap) return;
  const own = snap.own;
  if (performance.now() - lastLog > 4000) {
    lastLog = performance.now();
    log(`phase=${own.matchPhase} state=${own.state} hp=${own.hp} zonePhase=${own.zonePhase} zoneLeft=${own.zoneMsLeft} ` +
      `r=${own.zoneCr.toFixed(0)} alive=${own.aliveCount}/${own.actors} loot=${snap.loot.length} players=${snap.players.length} ` +
      `w1=${own.w1} mag1=${own.mag1} w2=${own.w2} mag2=${own.mag2} resL=${own.reserveLight}`);
  }
  if (stage === 'done') {
    if (own.matchPhase !== MP_PLAYING) return;
    if (pongAt === null) {
      if (pingSentAt === 0) {
        pingSentAt = performance.now();
        ws.send(encodePing(Math.floor(pingSentAt)));
      }
      return;
    }
    log(`ping pong ok (${(performance.now() - pingSentAt).toFixed(0)}ms), events=${JSON.stringify(events)}`);
    clearInterval(tick); clearInterval(watch);
    ws.close();
    finish?.();
  }
  // If we got killed mid-test, report it early instead of waiting for the timeout.
  if (stage !== 'done' && stage !== 'boot' && stage !== 'lobby' && own.state === 3) {
    fail(`died during stage ${stage} (killed in ${(performance.now() - stageStart).toFixed(0)}ms)`);
  }
}, 50);

setTimeout(() => {
  fail(`timed out in stage ${stage}. events=${JSON.stringify(events)}`);
}, 40000);

await done;
log('PASS: lobby, drop, movement, loot, shooting, events and ping all work.');
process.exit(0);
