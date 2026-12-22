// Headless match observer: connects as a passive player and logs the whole match lifecycle.
// Usage: bun run tests/spectate.ts [http://127.0.0.1:8787] [room] [maxSeconds]

import { createPlayerViewState, decodeSnapshot, encodeCmd, type SnapshotData } from '../src/shared/protocol';
import { CMD_MS, MP_ENDED, MP_LOBBY, MP_PLAYING } from '../src/shared/config';

const base = (process.argv[2] ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
const room = process.argv[3] ?? 'spectate';
const maxSeconds = Number(process.argv[4] ?? 260);
const wsUrl = `${base.replace(/^http/, 'ws')}/ws?room=${room}`;
const started = Date.now();
const t = (): string => ((Date.now() - started) / 1000).toFixed(1).padStart(5);

const ws = new WebSocket(wsUrl);
ws.binaryType = 'arraybuffer';
let seq = 0;
let latest: SnapshotData | null = null;
const playerView = createPlayerViewState();
let lastPhase = -1;
let lastZoneKey = '';
let lastAlive = -1;
let kills = 0;
let ended = false;
let endInfo = '';
let observedEndedPhase = false;

ws.addEventListener('open', () => ws.send(JSON.stringify({ t: 'hello', name: 'Observer', token: 'observer_' + room.replace(/[^a-z0-9]/g, '') })));
ws.addEventListener('message', (e) => {
  if (typeof e.data === 'string') {
    try {
      const ev = JSON.parse(e.data) as Record<string, unknown>;
      if (ev.t === 'welcome') {
        // Drop at a random-ish corner building.
        ws.send(JSON.stringify({ t: 'drop', x: 500, y: 500 }));
        console.log(`[${t()}] welcome id=${ev.id} roster=${(ev.roster as unknown[]).length}`);
      } else if (ev.t === 'kill') {
        kills++;
        console.log(`[${t()}] kill #${kills}: ${ev.kn ?? ev.kid} -> ${ev.vn ?? ev.vid} (w=${ev.w})`);
      } else if (ev.t === 'end') {
        ended = true;
        endInfo = `winner=${ev.wname} (id ${ev.wid}) with ${ev.kills} kills`;
        console.log(`[${t()}] END: ${endInfo}`);
      }
    } catch { /* ignore */ }
    return;
  }
  const snap = decodeSnapshot(new Uint8Array(e.data as ArrayBuffer), latest?.own ?? null, playerView);
  if (snap) latest = snap;
});

const tick = setInterval(() => {
  if (ws.readyState === 1) {
    seq++;
    ws.send(encodeCmd({ seq, mx: 0, my: 0, aim: 0, buttons: 0, slot: 0, arg: 0 }));
  }
}, CMD_MS);

const watch = setInterval(() => {
  const snap = latest;
  if (!snap) return;
  const o = snap.own;
  const zoneKey = `${o.zonePhase}:${o.zoneShrink ? 'S' : 'W'}:${Math.round(o.zoneCr / 100)}`;
  if (o.matchPhase !== lastPhase) {
    console.log(`[${t()}] phase ${lastPhase} -> ${o.matchPhase} (matchMs=${o.matchMs}, alive=${o.aliveCount}/${o.actors}, zone r=${o.zoneCr.toFixed(0)})`);
    if (o.matchPhase === MP_PLAYING) console.log(`[${t()}] match started`);
    if (o.matchPhase === MP_ENDED) observedEndedPhase = true;
    if (lastPhase === MP_ENDED && o.matchPhase === MP_LOBBY) {
      console.log(`[${t()}] returned to lobby`);
    }
    lastPhase = o.matchPhase;
  }
  if (o.matchPhase === MP_PLAYING) {
    if (o.aliveCount !== lastAlive) {
      console.log(`[${t()}] alive=${o.aliveCount}/${o.actors} zonePhase=${o.zonePhase} shrinking=${o.zoneShrink} r=${o.zoneCr.toFixed(0)} -> target r=${o.zoneTr.toFixed(0)}`);
      lastAlive = o.aliveCount;
    }
    if (zoneKey !== lastZoneKey) {
      console.log(`[${t()}] zone: phase=${o.zonePhase} shrinking=${o.zoneShrink} r=${o.zoneCr.toFixed(0)} target=${o.zoneTr.toFixed(0)} msLeft=${o.zoneMsLeft}`);
      lastZoneKey = zoneKey;
    }
  }
  // Exit once the match ended and the next lobby began (or after the ended phase when alone).
  if (ended && observedEndedPhase && (o.matchPhase === MP_LOBBY || Date.now() - started > (maxSeconds - 5) * 1000)) {
    console.log(`[${t()}] PASS: match ended in ${((Date.now() - started) / 1000).toFixed(1)}s; ${endInfo}; kills observed=${kills}`);
    clearInterval(tick); clearInterval(watch); ws.close();
    process.exit(0);
  }
}, 100);

setTimeout(() => {
  console.log(`[${t()}] FAIL: match did not end within ${maxSeconds}s; ended=${ended} endInfo=${endInfo} kills=${kills}`);
  clearInterval(tick); clearInterval(watch); ws.close();
  process.exit(1);
}, maxSeconds * 1000);
