// Headless client logic tests: DOM/canvas/localStorage stubs let Game run in Bun without a browser.
import { describe, expect, test } from 'bun:test';
import {
  BTN_DROP, PROTOCOL_VERSION, MSG_CMD, decodeCmdFrame, encodeSnapshot, uqAng,
  type CmdFields, type Command, type OwnState, type PlayerRec, type SnapshotData,
} from '../src/shared/protocol';
import { formatTime, buildDropModel, buildEndModel } from '../src/client/model';
import { compactSlots, maxGunSlots, pickupTargetSlot, prevGunSlotAfterDrop } from '../src/shared/inventory';
import { ADMIN_ZOOM_STEP, CMD_MS, MP_LOBBY, MP_PLAYING, ST_ACTIVE, ST_QUEUED, TICK_MS } from '../src/shared/config';

const noop = () => {};
const ctx2d = new Proxy({}, {
  get: (_t, k) => {
    if (k === 'canvas') return { width: 100, height: 100 };
    if (k === 'createRadialGradient' || k === 'createLinearGradient') return () => ({ addColorStop: noop });
    if (k === 'measureText') return () => ({ width: 10 });
    if (k === 'getImageData') return () => ({ data: new Uint8ClampedArray(4) });
    return noop;
  },
  set: () => true,
});

function makeEl(tag = 'div', id = '') {
  const listeners = new Map<string, ((...a: unknown[]) => void)[]>();
  const cls = new Set<string>();
  const attrs = new Map<string, string>();
  const el: any = {
    tagName: tag.toUpperCase(), id, textContent: '', innerHTML: '', value: '', checked: false, disabled: false, hidden: false,
    width: 100, height: 100, clientWidth: 140, offsetWidth: 100, offsetParent: {},
    style: {}, dataset: {}, children: [], type: tag === 'input' ? 'text' : '',
    classList: {
      add: (c: string) => cls.add(c),
      remove: (c: string) => cls.delete(c),
      toggle: (c: string, on?: boolean) => { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); },
      contains: (c: string) => cls.has(c),
    },
    addEventListener: (t: string, f: (...a: unknown[]) => void) => { const arr = listeners.get(t) ?? []; arr.push(f); listeners.set(t, arr); },
    removeEventListener: noop, dispatchEvent: noop, focus: noop, blur: noop, select: noop, click: noop,
    setAttribute: (k: string, v: unknown) => { attrs.set(k, String(v)); },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    removeAttribute: (k: string) => { attrs.delete(k); },
    append: (...c: any[]) => { for (const x of c) { x._parent = el; el.children.push(x); } },
    appendChild: (c: any) => { c._parent = el; el.children.push(c); return c; },
    remove: () => {
      const p = el._parent;
      const i = p?.children?.indexOf(el) ?? -1;
      if (i >= 0) p.children.splice(i, 1);
    },
    get firstElementChild() { return el.children[0] ?? null; },
    closest: () => null, contains: () => false,
    getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 }),
    querySelector: () => null, querySelectorAll: () => [],
    getContext: () => ctx2d, setPointerCapture: noop,
    parentElement: null as any,
  };
  el.parentElement = { classList: { contains: () => false, add: noop, remove: noop, toggle: noop }, contains: () => false, addEventListener: noop };
  return el;
}

const els = new Map<string, any>();
const getEl = (id: string) => {
  if (!els.has(id)) els.set(id, makeEl(id.includes('input') || id.includes('password') || id.includes('toggle') ? 'input' : 'div', id));
  return els.get(id);
};
const store = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
(globalThis as any).location = { protocol: 'http:', host: '127.0.0.1:8787', reload: noop, search: '' };
(globalThis as any).window = {
  addEventListener: noop, removeEventListener: noop, dispatchEvent: noop, innerWidth: 1440, innerHeight: 900,
  setTimeout: (fn: any, ms: number) => setTimeout(fn, ms), clearTimeout: (id: any) => clearTimeout(id),
  setInterval: (fn: any, ms: number) => setInterval(fn, ms), clearInterval: (id: any) => clearInterval(id),
  matchMedia: () => ({ matches: false }),
};
const genericEl = () => makeEl('div');
(globalThis as any).document = {
  getElementById: getEl, createElement: (tag: string) => makeEl(tag), querySelector: () => genericEl(), querySelectorAll: () => [],
  addEventListener: noop, removeEventListener: noop, activeElement: null, body: makeEl('body'), contains: () => false,
  fonts: { check: () => true },
};
(globalThis as any).HTMLCanvasElement = class {};
(globalThis as any).Image = class { set src(_v: string) {} };
(globalThis as any).requestAnimationFrame = noop;

const { Game } = await import('../src/client/game');
const { loadStore } = await import('../src/client/store');

function freshGame(): any {
  store.clear();
  const canvas = makeEl('canvas', 'game');
  const game: any = new Game('test', canvas);
  const sent: any[] = [];
  game.net.ws = { readyState: 1, send: (d: any) => sent.push(d), close: noop };
  return { game, sent };
}

function decodeFrames(list: Uint8Array[]): Command[][] {
  let seq = 0;
  let fields: CmdFields | null = null;
  return list.map((buf) => {
    const d = decodeCmdFrame(buf, seq, fields);
    if (!d) throw new Error('bad command frame');
    seq = d.nextSeq;
    fields = d.fields;
    return d.cmds;
  });
}

function ownState(over: Partial<OwnState> = {}): OwnState {
  return {
    tick: 10, ackSeq: 0, x: 3000, y: 3000, hp: 100, armor: 0, state: ST_ACTIVE, dropMs: 0, slot: 1,
    w1: 4, w2: 7, w3: 0, w4: 0, mag1: 30, mag2: 30, mag3: 0, mag4: 0,
    reserveLight: 60, reserveHeavy: 40, reserveShells: 0, stim: 1, medkits: 1, regen: 0, kills: 0,
    aliveCount: 2, actors: 2, matchPhase: MP_PLAYING, matchMs: 0, zoneMsLeft: 30000, zonePhase: 0, zoneShrink: false,
    zoneCx: 3000, zoneCy: 3000, zoneCr: 1500, zoneTx: 3000, zoneTy: 3000, zoneTr: 1500,
    reloadMs: 0, healType: 0, healMs: 0, vehId: 0, hasBag: false, stamina: 100, exhausted: false, slowMs: 0,
    ...over,
  };
}

function snapshot(own: OwnState, players: PlayerRec[] = []): SnapshotData {
  return { own, players, loot: [], vehicles: [] };
}

function joinGame(game: any): void {
  game.mode = 'playing';
  game.wantPlay = true;
  game.onNetText(JSON.stringify({
    t: 'welcome', v: PROTOCOL_VERSION, id: 1, room: 'test', capacity: 24, tickHz: 20,
    roster: [{ id: 1, name: 'Me', team: '', skin: [0, 0, 0, 0] }],
    career: { kills: 0, deaths: 0, wins: 0, matches: 0 }, admin: false,
  }));
  game.myName = 'Me';
  game.onNetBinary(encodeSnapshot(snapshot(ownState())));
}

describe('client pure helpers', () => {
  test('shared inventory slot rules: pick-up target, compaction and previous-slot fallback', () => {
    expect(maxGunSlots(false)).toBe(3);
    expect(maxGunSlots(true)).toBe(4);
    expect(pickupTargetSlot([0, 0, 0, 0], false, 0)).toBe(1);
    expect(pickupTargetSlot([4, 0, 2, 0], false, 1)).toBe(2);
    expect(pickupTargetSlot([4, 7, 2, 0], false, 2)).toBe(2);
    expect(pickupTargetSlot([4, 7, 2, 0], false, 0)).toBe(1);
    expect(pickupTargetSlot([4, 7, 2, 0], true, 4)).toBe(4); // slot 4 usable only with a Bag
    const guns = [4, 7, 2, 0], mags = [30, 10, 5, 0], cds = [1, 2, 3, 0];
    compactSlots([guns, mags, cds], 2);
    expect(guns).toEqual([4, 2, 0, 0]);
    expect(mags).toEqual([30, 5, 0, 0]);
    expect(cds).toEqual([1, 3, 0, 0]);
    // Dropping slot 2 selects slot 1 (the gun before it); dropping slot 1 selects fists.
    expect(prevGunSlotAfterDrop([4, 2, 0, 0], 2)).toBe(1);
    expect(prevGunSlotAfterDrop([2, 0, 0, 0], 1)).toBe(0);
    // Gaps are skipped like the server.
    expect(prevGunSlotAfterDrop([0, 2, 0, 0], 2)).toBe(0);
  });

  test('drop overlay model covers solo-wait, lobby lock-in and late-join states', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(61_001)).toBe('1:02');
    const waiting = buildDropModel({
      mode: 'lobby', now: 1000, dropSeenAt: 0, waitForPlayers: true, ownMatchMs: 0, marker: null, confirmed: false, netOpen: true,
    });
    expect(waiting.timerLabel).toBe('Waiting for players');
    expect(waiting.timerText).toBe('0:00');
    expect(waiting.urgent).toBe(false);
    expect(waiting.waitVisible).toBe(true);
    expect(waiting.confirmEnabled).toBe(false);
    const locked = buildDropModel({
      mode: 'lobby', now: 1000, dropSeenAt: 0, waitForPlayers: false, ownMatchMs: 9000,
      marker: { x: 1234.4, y: 4321.6 }, confirmed: true, netOpen: true,
    });
    expect(locked.timerLabel).toBe('Match starts in');
    expect(locked.confirmLabel).toBe('Locked in ✓');
    expect(locked.choiceText).toBe('Locked in at (1234, 4322)');
    expect(locked.confirmEnabled).toBe(false); // already locked in
    const choosing = buildDropModel({
      mode: 'choosing', now: 9000, dropSeenAt: 5000, waitForPlayers: true, ownMatchMs: 0,
      marker: { x: 4000, y: 1000 }, confirmed: false, netOpen: true,
    });
    expect(choosing.timerLabel).toBe('Auto-drop in');
    expect(choosing.timerText).toBe('0:04'); // 8 s auto-drop minus 4 s elapsed
    expect(choosing.choiceText).toBe('Drop spot: (4000, 1000) — confirm to jump');
    expect(choosing.confirmEnabled).toBe(true);
  });

  test('end card model formats victory, team wins, nobody, and spectator states', () => {
    const base = {
      win: true, winTeam: '', wid: 1, displayWinner: 'Me', kills: 3, played: true, placement: 1, actors: 13,
      yourKills: 3, dealt: 120, survivedMs: 95_000, matchMs: 7000, careerWins: 2, careerKills: 9,
    };
    const win = buildEndModel(base);
    expect(win.title).toBe('VICTORY');
    expect(win.sub).toBe('You finished 1st');
    expect(win.stats.find((s) => s.label === 'Placement')?.value).toBe('#1 of 13');
    expect(win.timerText).toBe('0:07');
    expect(win.progress).toBeCloseTo(0, 5);
    const team = buildEndModel({ ...base, winTeam: 'ALPHA', placement: 1 });
    expect(team.sub).toBe('Team ALPHA finished 1st');
    const lost = buildEndModel({ ...base, win: false, wid: 2, displayWinner: 'Mabel', kills: 2, placement: 0 });
    expect(lost.title).toBe('GAME OVER');
    expect(lost.sub).toBe('Mabel wins — 2 kills');
    expect(lost.stats.find((s) => s.label === 'Placement')?.value).toBe('—');
    const nobody = buildEndModel({ ...base, win: false, wid: 0, displayWinner: 'Nobody', kills: 0 });
    expect(nobody.sub).toBe('The storm took everyone');
    const spec = buildEndModel({ ...base, win: false, wid: 0, displayWinner: 'Nobody', kills: 0, played: false });
    expect(spec.sub).toBe('The storm took everyone · spectated');
    expect(spec.stats.map((s) => s.label)).toEqual(['Kills', 'Career wins', 'Career kills']);
  });
});

describe('Game headless logic', () => {
  test('welcome + snapshot drive prediction; steady commands pair while edges send immediately', () => {
    const { game, sent } = freshGame();
    joinGame(game);
    expect(game.joined).toBe(true);
    expect(game.own.x).toBeCloseTo(3000, 1);
    // Generate four steady commands and flush: seq 1 immediate, seq 2+3 paired, seq 4 held.
    game.cmdOutbox.length = 0;
    for (let i = 0; i < 4; i++) game.generateCommand(performance.now());
    expect(game.cmdOutbox.length).toBe(4);
    game.flushOutbox();
    const frames = sent.filter((d: unknown) => d instanceof ArrayBuffer || ArrayBuffer.isView(d));
    expect(frames.length).toBe(2);
    const toU8 = (f: any): Uint8Array => f instanceof ArrayBuffer
      ? new Uint8Array(f)
      : ArrayBuffer.isView(f) ? new Uint8Array(f.buffer, f.byteOffset, f.byteLength) : new Uint8Array(f);
    const bufs = frames.map(toU8);
    for (const buf of bufs) expect(buf[0]).toBe(MSG_CMD);
    const batches = decodeFrames(bufs).map((cmds) => cmds.map((c) => c.seq));
    expect(batches).toEqual([[1], [2, 3]]);
    expect(game.heldCmd?.seq).toBe(4);
    // An edge action flushes the held command with it immediately.
    game.pending.interact = true;
    game.generateCommand(performance.now());
    game.flushOutbox();
    const after = sent.filter((d: unknown) => d instanceof ArrayBuffer || ArrayBuffer.isView(d)).map(toU8);
    const last = decodeFrames(after).at(-1)!;
    expect(last.map((c) => c.seq)).toEqual([4, 5]);
    expect(last[1]!.buttons & 4).toBe(4);
  });

  test('client sends nothing while idle and sends immediately on input/release', () => {
    const { game, sent } = freshGame();
    joinGame(game);
    const frames = (): Uint8Array[] => sent
      .filter((d: unknown) => d instanceof ArrayBuffer || ArrayBuffer.isView(d))
      .map((d: any) => d instanceof ArrayBuffer ? new Uint8Array(d)
        : new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
    const lastCmd = (): Command => {
      const batches = decodeFrames(frames());
      return batches[batches.length - 1]![batches[batches.length - 1]!.length - 1]!;
    };
    let now = performance.now();
    game.input.moveQuantized = () => ({ mx: 0, my: 0 });
    for (let i = 0; i < 8; i++) { now += 16; game.update(now); }
    expect(frames().length).toBe(0);
    // Idle look rotates the held aim (throttled to 20 Hz) without movement.
    game.aim = 1.0;
    now += 60; game.update(now);
    expect(Math.abs(uqAng(lastCmd().aim) - 1.0)).toBeLessThan(0.001);
    const afterFirstAim = frames().length;
    game.aim = 2.0;
    now += 16; game.update(now); // inside the 50 ms aim-sync throttle window
    expect(frames().length).toBe(afterFirstAim);
    now += 50; game.update(now); // latest angle catches up
    expect(Math.abs(uqAng(lastCmd().aim) - 2.0)).toBeLessThan(0.001);
    // Changing the held weapon slot while idle syncs immediately too.
    game.selectSlot(1);
    now += 16; game.update(now);
    expect(lastCmd().slot).toBe(1);
    // Movement input: first frame sends immediately, then 30 Hz commands while held.
    const beforeMove = frames().length;
    game.input.moveQuantized = () => ({ mx: 127, my: 0 });
    now += 16; game.update(now);
    expect(frames().length).toBe(beforeMove + 1);
    expect(decodeFrames(frames())[beforeMove]![0]!.mx).toBe(127);
    for (let i = 0; i < 6; i++) { now += 16; game.update(now); }
    expect(frames().length).toBeGreaterThan(beforeMove + 1);
    // Release: one final neutral command, then silence again.
    game.input.moveQuantized = () => ({ mx: 0, my: 0 });
    now += 16; game.update(now);
    const batchesAfter = decodeFrames(frames());
    const lastBatch = batchesAfter[batchesAfter.length - 1]!;
    const neutral = lastBatch[lastBatch.length - 1]!;
    expect(neutral.mx).toBe(0);
    expect(neutral.my).toBe(0);
    expect(neutral.buttons).toBe(0);
    const count = frames().length;
    for (let i = 0; i < 8; i++) { now += 16; game.update(now); }
    expect(frames().length).toBe(count);
  });

  test('held attack commands pair like movement (no 30 Hz single-frame stream)', () => {
    const { game, sent } = freshGame();
    joinGame(game);
    game.input.moveQuantized = () => ({ mx: 0, my: 0 });
    game.input.attackHeld = true;
    game.cmdOutbox.length = 0;
    const t0 = performance.now();
    for (let i = 0; i < 4; i++) game.generateCommand(t0 + i * (1000 / 30));
    game.flushOutbox();
    const frames = sent
      .filter((d: unknown) => d instanceof ArrayBuffer || ArrayBuffer.isView(d))
      .map((d: any) => d instanceof ArrayBuffer ? new Uint8Array(d) : new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
    const batches = decodeFrames(frames);
    expect(batches.map((b) => b.map((c) => c.seq))).toEqual([[1], [2, 3]]);
    expect(batches.flat().every((c) => (c.buttons & 1) === 1)).toBe(true);
    expect(game.heldCmd?.seq).toBe(4);
  });

  test('own timers and zone geometry project smoothly without per-tick snapshots', () => {
    const { game } = freshGame();
    joinGame(game);
    game.onNetBinary(encodeSnapshot(snapshot(ownState({
      tick: 100, reloadMs: 1000, slowMs: 500, zoneShrink: true, zoneMsLeft: 5000,
      zoneCx: 3000, zoneCy: 3000, zoneCr: 1500, zoneTx: 3000, zoneTy: 3000, zoneTr: 950,
    }))));
    const now = performance.now();
    game.projectOwn(game.own, now + 500);
    expect(game.own.reloadMs).toBeCloseTo(500, 0);
    expect(game.own.slowMs).toBeCloseTo(0, 0);
    expect(game.own.zoneCr).toBeCloseTo(1445, 0);
    expect(game.own.zoneMsLeft).toBeCloseTo(4500, 0);
    game.projectOwn(game.own, now + 1000);
    expect(game.own.reloadMs).toBeCloseTo(0, 0);
    expect(game.own.zoneCr).toBeCloseTo(1390, 0);
  });

  test('delta player ops, removals and idle-gap hold keyframes drive the client view', () => {
    const { game } = freshGame();
    joinGame(game);
    const own = ownState({ tick: 100 });
    const enemy: PlayerRec = {
      id: 2, slot: 0, x: 3000, y: 3000, ang: 0, hpFrac: 1, armorFrac: 0, state: 2, weapon: 0, slowed: false,
    };
    const baseline = new Map<number, PlayerRec>();
    game.onNetBinary(encodeSnapshot(snapshot(own, [enemy]), null, { players: baseline }));
    expect(game.snaps[game.snaps.length - 1]!.players[0]!.x).toBeCloseTo(3000, 1);
    const own2 = ownState({ tick: 101, zoneMsLeft: own.zoneMsLeft - 50 });
    const moved = { ...enemy, x: 3030 };
    game.onNetBinary(encodeSnapshot(snapshot(own2, [moved]), own, { players: baseline }));
    expect(game.snaps[game.snaps.length - 1]!.players[0]!.x).toBeCloseTo(3030, 1);
    const own3 = ownState({ tick: 102, zoneMsLeft: own.zoneMsLeft - 100 });
    game.onNetBinary(encodeSnapshot(snapshot(own3, []), own2, { players: baseline }));
    expect(game.snaps[game.snaps.length - 1]!.players.length).toBe(0);

    // Idle gap: an actor changing after a long quiet period gets a synthetic hold at tick-1.
    const { game: g2 } = freshGame();
    joinGame(g2);
    g2.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 20 }), [enemy])));
    g2.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 30 }), [{ ...enemy, x: 3100 }])));
    const ticks = g2.snaps.map((s: any) => s.tick);
    expect(ticks).toContain(29);
    const hold = g2.snaps.find((s: any) => s.tick === 29);
    expect(hold.players[0].x).toBeCloseTo(3000, 1);
    expect(g2.snaps[g2.snaps.length - 1]!.players[0]!.x).toBeCloseTo(3100, 1);
  });

  test('vehicle enter/exit teleports snap own interpolation instead of sliding', () => {
    const { game } = freshGame();
    joinGame(game);
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 20, x: 3000, y: 3000, vehId: 0 }))));
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 21, x: 3100, y: 3000, vehId: 1 }))));
    const midEnter = game.serverOffset + 20.5 * TICK_MS + game.interpDelayMs;
    expect(game.ownVisual(midEnter).x).toBeCloseTo(3100, 0); // snap to vehicle, not midpoint
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 22, x: 3050, y: 3000, vehId: 0 }))));
    const midExit = game.serverOffset + 21.5 * TICK_MS + game.interpDelayMs;
    expect(game.ownVisual(midExit).x).toBeCloseTo(3050, 0); // snap to exit spot, not midpoint
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 23, x: 3055, y: 3000, vehId: 0 }))));
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 24, x: 3060, y: 3000, vehId: 0 }))));
    const smooth = game.serverOffset + 23.5 * TICK_MS + game.interpDelayMs;
    expect(game.ownVisual(smooth).x).toBeCloseTo(3057.5, 1); // normal interpolation resumes
  });

  test('movement input is routed as commands without locally moving the rendered player', () => {
    const { game } = freshGame();
    joinGame(game);
    game.input.moveQuantized = () => ({ mx: 127, my: 0 });
    game.cmdOutbox.length = 0;
    game.generateCommand(1000);
    expect(game.cmdOutbox.length).toBe(1);
    expect(game.cmdOutbox[0].mx).toBe(127);
    // Position stays on the authoritative snapshot until the server sends a new one.
    expect(game.ownVisual(1000).x).toBeCloseTo(3000, 1);
  });

  test('own visual interpolates between authoritative snapshots', () => {
    const { game } = freshGame();
    joinGame(game);
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 20, x: 3000, y: 3000 }))));
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 21, x: 3013.25, y: 3000 }))));
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 22, x: 3026.5, y: 3000 }))));
    const now = game.serverOffset + 21.5 * TICK_MS + game.interpDelayMs;
    expect(game.ownVisual(now).x).toBeCloseTo(3013.25 + 13.25 * 0.5, 1);
    expect(game.ownVisual(now).y).toBeCloseTo(3000, 1);
  });

  test('drop press compacts optimistic cooldowns and selects the previous gun slot', () => {
    const { game, sent } = freshGame();
    joinGame(game);
    game.own = ownState({ w1: 4, w2: 7, w3: 2, mag1: 30, mag2: 30, mag3: 5, slot: 2 });
    game.selectedSlot = 2;
    game.localNextGunAt = [0.5, 0.9, 0.7, 0];
    game.lastGunShotAt = [10, 20, 30, 0];
    game.pending.drop = true;
    game.generateCommand(performance.now());
    expect(game.selectedSlot).toBe(1);
    expect(game.localNextGunAt).toEqual([0.5, 0.7, 0, 0]);
    expect(game.lastGunShotAt).toEqual([10, 30, 0, 0]);
    const last = game.cmdOutbox[game.cmdOutbox.length - 1];
    expect(last.buttons & BTN_DROP).toBe(BTN_DROP);
    expect(sent.length).toBe(0); // flushed on the next flushOutbox
  });

  test('room-full and tab-takeover closes use the right reconnect policies', () => {
    const { game } = freshGame();
    joinGame(game);
    game.onNetClose({ code: 4001, reason: 'Room full' } as CloseEvent);
    expect(game.wasFull).toBe(true);
    expect(game.reconnectAt).toBeGreaterThan(performance.now());
    expect(game.joined).toBe(false);
    joinGame(game);
    game.onNetClose({ code: 4003, reason: 'Session replaced' } as CloseEvent);
    expect(game.wantPlay).toBe(false);
    expect(game.joined).toBe(false);
    expect(game.ui.connTitle.textContent).toBe('Playing in another tab');
  });

  test('parked solo-wait snapshots pause the watchdog and keepalives', () => {
    const { game } = freshGame();
    joinGame(game);
    const netState = { paused: null as boolean | null };
    game.net.setPaused = (p: boolean) => { netState.paused = p; };
    game.waitForPlayers = true;
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ matchPhase: MP_LOBBY, state: ST_QUEUED, matchMs: 0 }))));
    const now = performance.now();
    game.lastSnapAt = now - 60_000;
    const origForce = game.forceReconnect.bind(game);
    let forced = 0;
    game.forceReconnect = () => { forced++; return origForce(); };
    game.update(now);
    expect(netState.paused).toBe(true);
    expect(forced).toBe(0); // hostile hangover: watchdog did not fire while parked
    // Turning Wait off unpauses and gives the resumed server one fresh snapshot window.
    game.waitForPlayers = false;
    game.lastSnapAt = now - 60_000;
    game.update(now);
    expect(netState.paused).toBe(false);
    expect(forced).toBe(0);
  });

  test('text-entry detection ignores focused checkboxes; drop map moves with WASD/arrows', () => {
    const { game } = freshGame();
    joinGame(game);
    const checkbox = makeEl('input'); checkbox.type = 'checkbox';
    const text = makeEl('input'); text.type = 'text';
    const textarea = makeEl('textarea');
    (document as any).activeElement = checkbox;
    expect(game.input.isTyping()).toBe(false);
    (document as any).activeElement = text;
    expect(game.input.isTyping()).toBe(true);
    (document as any).activeElement = textarea;
    expect(game.input.isTyping()).toBe(true);
    (document as any).activeElement = null;

    game.dropUIMode = 'lobby';
    game.dropMarker = null;
    game.onKey('KeyD');
    expect(game.dropMarker).toEqual({ x: 3150, y: 3000 });
    game.onKey('ArrowUp');
    expect(game.dropMarker).toEqual({ x: 3150, y: 2850 });
    game.onKey('KeyA');
    expect(game.dropMarker).toEqual({ x: 3000, y: 2850 });
  });

  test('Escape requires a hold while alive in a live match and cancels on release', () => {
    const { game } = freshGame();
    joinGame(game);
    const origSet = (window as any).setTimeout;
    const origClear = (window as any).clearTimeout;
    const timers = new Map<number, () => void>();
    let nextId = 1;
    (window as any).setTimeout = (fn: () => void) => { const id = nextId++; timers.set(id, fn); return id; };
    (window as any).clearTimeout = (id: number) => { timers.delete(id); };
    try {
      game.onKey('Escape');
      expect(game.mode).toBe('playing');
      expect(game.escHoldTimer).not.toBeNull();
      game.onKeyRelease('Escape');
      expect(game.escHoldTimer).toBeNull();
      expect(game.mode).toBe('playing');
      game.onKey('Escape');
      expect(game.escHoldTimer).not.toBeNull();
      for (const fn of [...timers.values()]) fn();
      expect(game.mode).toBe('landing');
    } finally {
      (window as any).setTimeout = origSet;
      (window as any).clearTimeout = origClear;
    }
    // Not alive (queued/spectating) still leaves immediately.
    joinGame(game);
    game.own = ownState({ state: ST_QUEUED, matchPhase: MP_LOBBY });
    game.onKey('Escape');
    expect(game.mode).toBe('landing');
  });

  test('fist punches alternate hands and always start from the right hand', () => {
    const { game } = freshGame();
    joinGame(game);
    game.own = ownState({ slot: 0, w1: 0, w2: 0, w3: 0, w4: 0, mag1: 0, mag2: 0, mag3: 0, mag4: 0 });
    game.selectedSlot = 0;
    game.input.attackHeld = true;
    const punch = (): void => {
      game.localNextAttackAt = 0;
      game.generateCommand(performance.now());
    };
    punch();
    expect(game.lastPunchRight).toBe(true);
    expect(game.nextPunchRight).toBe(false);
    punch();
    expect(game.lastPunchRight).toBe(false);
    expect(game.nextPunchRight).toBe(true);
    punch();
    expect(game.lastPunchRight).toBe(true);
    // Remote actors alternate independently and also start from the right hand.
    const fx = game.fx;
    fx.onSwing(7, 1000);
    expect(fx.remoteSwingRight.get(7)).toBe(true);
    fx.onSwing(7, 1100);
    expect(fx.remoteSwingRight.get(7)).toBe(false);
    fx.onSwing(7, 1200);
    expect(fx.remoteSwingRight.get(7)).toBe(true);
    fx.onSwing(8, 1000);
    expect(fx.remoteSwingRight.get(8)).toBe(true);
    fx.resetPunchHands();
    fx.onSwing(7, 2000);
    expect(fx.remoteSwingRight.get(7)).toBe(true);
  });

  test('HUD healer buttons get accessible names and modals inert the background', () => {
    const { game } = freshGame();
    joinGame(game);
    game.updateHud(game.own, { x: 3000, y: 3000 });
    expect(game.ui.medStim.getAttribute('aria-label')).toBe('Stim: +20 HP, 1 left (Z)');
    expect(game.ui.medMedkit.getAttribute('aria-label')).toBe('Medkit: +40 HP, 1 left (X)');
    expect(game.ui.medRegen.getAttribute('aria-label')).toBe('Regen drip: +50 HP over 5 s, 0 left (C)');
    const hud = getEl('hud');
    const helpOverlay = getEl('help-overlay');
    game.ui.openHelp();
    expect(hud.getAttribute('inert')).toBe('');
    expect(helpOverlay.getAttribute('inert')).toBeNull();
    game.ui.closeHelp();
    expect(hud.getAttribute('inert')).toBeNull();
  });

  test('profiling button state toggles aria-pressed and recording class', () => {
    const { game } = freshGame();
    const btn = game.ui.btnProfile;
    game.ui.setProfiling(true);
    expect(btn.getAttribute('aria-pressed')).toBe('true');
    expect(btn.classList.contains('recording')).toBe(true);
    expect(btn.title).toContain('Recording');
    game.ui.setProfiling(false);
    expect(btn.getAttribute('aria-pressed')).toBe('false');
    expect(btn.classList.contains('recording')).toBe(false);
    expect(btn.title).toBe('Performance profiler');
  });

  test('server stall re-anchor keeps snapshot history across a late burst', () => {
    const { game } = freshGame();
    joinGame(game);
    const base = ownState();
    game.onNetBinary(encodeSnapshot(snapshot({ ...base, tick: 20 })));
    game.onNetBinary(encodeSnapshot(snapshot({ ...base, tick: 21 })));
    expect(game.snaps.length).toBe(3); // join snapshot + 20 + 21 (no entity ops -> no synthetic hold)
    const beforeOffset = game.serverOffset;
    // Simulate a late burst (arrival gap > TICK_MS*1.5 with a 2-tick jump) via direct timing gap.
    game.lastSnapAt = performance.now() - 500;
    game.onNetBinary(encodeSnapshot(snapshot({ ...base, tick: 23 })));
    expect(game.snaps.length).toBe(4); // no clear: late frame appended to the existing history
    expect(Math.abs(game.serverOffset - beforeOffset)).toBeLessThan(200);
  });

  test('optimistic heal bar shows immediately and clears when the server refuses', () => {
    const { game } = freshGame();
    joinGame(game);
    const own = ownState({ hp: 50, stim: 2 });
    game.own = own;
    game.pending.heal = 1;
    game.generateCommand(1000);
    expect(game.optHealType).toBe(1);
    expect(game.healDisplay(own, 1050)).toEqual({ type: 1, ms: 400 });
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 11, ackSeq: 1, hp: 50, stim: 2, healType: 0 }))));
    expect(game.optHealType).toBe(0);
    expect(game.localHealSeq).toBe(0);
  });

  test('optimistic auto-pickup floater is shown once and suppresses the snapshot duplicate', () => {
    const { game } = freshGame();
    joinGame(game);
    const own = ownState({ medkits: 0 });
    game.own = own;
    game.lootState.set(99, { id: 99, kind: 13, x: 3000, y: 3000, qty: 1, ang: 0 });
    game.tickOptimisticPickup(1000, own, { x: 3000, y: 3000 });
    expect(game.optPickup.medkits).toBe(1);
    expect(game.fx.floaters.some((f: any) => /Medkit/.test(f.text))).toBe(true);
    const countBefore = game.fx.floaters.length;
    const prev = ownState({ medkits: 0 });
    const confirmed = ownState({ tick: 13, medkits: 1 });
    game.own = confirmed;
    game.feedbackOwn(prev, confirmed, 1010);
    expect(game.optPickup.medkits).toBe(0);
    expect(game.fx.floaters.length).toBe(countBefore);
  });

  test('outgoing damage during recent local fire triggers the instant hitmarker', () => {
    const { game } = freshGame();
    joinGame(game);
    const enemy: PlayerRec = {
      id: 2, x: 3100, y: 3000, ang: 0, hpFrac: 0.8, armorFrac: 0,
      state: 2, weapon: 0, slowed: false,
    };
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 11 }), [enemy])));
    game.lastLocalAttackAt = performance.now();
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 12 }), [{ ...enemy, hpFrac: 0.5 }])));
    expect(game.hitmarkerAt).toBeGreaterThan(0);
  });

  test('admin invulnerability toggle sends the admin-only request and reflects the ack', () => {
    const { game, sent } = freshGame();
    joinGame(game);
    game.onNetText(JSON.stringify({ t: 'admin', on: true, ok: true, invuln: false }));
    expect(game.admin).toBe(true);
    expect(game.invulnerable).toBe(false);
    expect(game.ui.btnAdminInvuln.textContent).toBe('Invulnerable: off');
    sent.length = 0;
    game.toggleInvulnerable();
    expect(JSON.parse(sent[0] as string)).toEqual({ t: 'invuln', on: true });
    game.onNetText(JSON.stringify({ t: 'invuln', on: true, ok: true }));
    expect(game.invulnerable).toBe(true);
    expect(game.ui.btnAdminInvuln.textContent).toBe('Invulnerable: ON');
    expect(game.ui.btnAdminInvuln.getAttribute('aria-pressed')).toBe('true');
    game.onNetText(JSON.stringify({ t: 'admin', on: false, ok: true, invuln: false }));
    expect(game.invulnerable).toBe(false);
    expect(game.ui.btnAdminInvuln.textContent).toBe('Invulnerable: off');
  });

  test('admin panel zoom buttons adjust and reset the view without +/- key bindings', () => {
    const { game } = freshGame();
    joinGame(game);
    game.onNetText(JSON.stringify({ t: 'admin', on: true, ok: true, invuln: false }));
    expect(game.admin).toBe(true);
    expect(game.ui.adminZoomValue.textContent).toBe('100%');
    game.adjustAdminZoom(1);
    expect(game.adminZoom).toBeCloseTo(ADMIN_ZOOM_STEP, 5);
    expect(game.ui.adminZoomValue.textContent).toBe('125%');
    game.adjustAdminZoom(-1);
    expect(game.adminZoom).toBeCloseTo(1, 5);
    game.adjustAdminZoom(-1);
    expect(game.adminZoom).toBeCloseTo(1 / ADMIN_ZOOM_STEP, 5);
    game.resetAdminZoom();
    expect(game.adminZoom).toBe(1);
    expect(game.ui.adminZoomValue.textContent).toBe('100%');
    game.onKey('Equal');
    game.onKey('NumpadAdd');
    game.onKey('Minus');
    game.onKey('NumpadSubtract');
    expect(game.adminZoom).toBe(1);
  });

  test('admin tool buttons send admin-only requests and teleport waits for a map click', () => {
    const { game, sent } = freshGame();
    joinGame(game);
    sent.length = 0;
    game.sendAdminTool('kit'); // not admin yet
    expect(sent.length).toBe(0);
    game.onNetText(JSON.stringify({ t: 'admin', on: true, ok: true, invuln: false }));
    sent.length = 0;
    game.sendAdminTool('kit');
    game.sendAdminTool('refill');
    game.sendAdminTool('storm');
    expect(sent.map((m: unknown) => JSON.parse(m as string))).toEqual([
      { t: 'tool', act: 'kit' },
      { t: 'tool', act: 'refill' },
      { t: 'tool', act: 'storm' },
    ]);

    game.camX = 3000;
    game.camY = 3000;
    game.zoom = 1;
    game.input.pointerX = game.renderer.w / 2 + 120;
    game.input.pointerY = game.renderer.h / 2 - 80;
    game.armAdminTeleport();
    expect(game.adminTeleport).toBe(true);
    expect(game.ui.adminPanel.classList.contains('hidden')).toBe(true);
    sent.length = 0;
    game.input.onAttackStart();
    expect(game.adminTeleport).toBe(false);
    expect(game.input.attackHeld).toBe(false);
    expect(JSON.parse(sent[0] as string)).toEqual({ t: 'tool', act: 'tp', x: 3120, y: 2920 });
  });

  test('admin password persists locally, re-applies on every hello, and clears only on server rejection', () => {
    const { game, sent } = freshGame();
    game.net.ws = null; // landing before connecting
    game.submitAdminKey('secret');
    expect(localStorage.getItem('foes-admin-key')).toBe('secret');
    expect(game.adminKey).toBe('secret');
    expect(game.ui.adminPanel.classList.contains('hidden')).toBe(true);

    const reloaded: any = new Game('test', makeEl('canvas', 'game'));
    expect(reloaded.adminKey).toBe('secret');
    expect(reloaded.ui.adminPassword.value).toBe('secret');

    const welcome = (admin: boolean) => JSON.stringify({
      t: 'welcome', v: PROTOCOL_VERSION, id: 1, room: 'test', capacity: 24, tickHz: 20,
      roster: [{ id: 1, name: 'Me', team: '', skin: [0, 0, 0, 0] }],
      career: { kills: 0, deaths: 0, wins: 0, matches: 0 }, admin,
    });
    sent.length = 0;
    game.net.ws = { readyState: 1, send: (d: any) => sent.push(d), close: noop };
    game.onNetOpen();
    expect(JSON.parse(sent[0] as string)).toMatchObject({ t: 'hello', admin: 'secret' });
    game.onNetText(welcome(true));
    expect(game.admin).toBe(true);

    // Turning admin off keeps the stored password; the next hello applies it again.
    sent.length = 0;
    game.setAdmin(false);
    expect(game.admin).toBe(false);
    expect(JSON.parse(sent[0] as string)).toEqual({ t: 'admin', key: '' });
    expect(game.adminKey).toBe('secret');
    expect(localStorage.getItem('foes-admin-key')).toBe('secret');
    sent.length = 0;
    game.onNetOpen();
    expect(JSON.parse(sent[0] as string)).toMatchObject({ t: 'hello', admin: 'secret' });

    // Only a server rejection invalidates the stored key.
    game.onNetText(welcome(false));
    expect(game.admin).toBe(false);
    expect(game.adminKey).toBe('');
    expect(localStorage.getItem('foes-admin-key')).toBeNull();
    expect(game.ui.adminPassword.value).toBe('');
  });

  test('live admin password rejection invalidates the stored key', () => {
    const { game, sent } = freshGame();
    joinGame(game);
    sent.length = 0;
    game.ui.adminPassword.value = 'wrong';
    game.submitAdminKey('wrong');
    expect(JSON.parse(sent[0] as string)).toEqual({ t: 'admin', key: 'wrong' });
    expect(localStorage.getItem('foes-admin-key')).toBe('wrong');
    game.onNetText(JSON.stringify({ t: 'admin', on: false, ok: false, invuln: false }));
    expect(game.admin).toBe(false);
    expect(game.adminKey).toBe('');
    expect(localStorage.getItem('foes-admin-key')).toBeNull();
    // Accepted keys stay stored.
    game.ui.adminPassword.value = 'secret';
    game.submitAdminKey('secret');
    game.onNetText(JSON.stringify({ t: 'admin', on: true, ok: true, invuln: false }));
    expect(game.admin).toBe(true);
    expect(game.adminKey).toBe('secret');
    expect(localStorage.getItem('foes-admin-key')).toBe('secret');
  });

  test('turning admin back on after Turn off reuses the stored password without prompting', () => {
    const { game, sent } = freshGame();
    game.net.ws = null;
    game.submitAdminKey('secret');
    sent.length = 0;
    game.net.ws = { readyState: 1, send: (d: any) => sent.push(d), close: noop };
    game.onNetOpen();
    game.onNetText(JSON.stringify({
      t: 'welcome', v: PROTOCOL_VERSION, id: 1, room: 'test', capacity: 24, tickHz: 20,
      roster: [{ id: 1, name: 'Me', team: '', skin: [0, 0, 0, 0] }],
      career: { kills: 0, deaths: 0, wins: 0, matches: 0 }, admin: true,
    }));
    expect(game.admin).toBe(true);

    // Turn off keeps the key; pressing the shield re-enables admin without opening the form.
    game.setAdmin(false);
    game.onNetText(JSON.stringify({ t: 'admin', on: false, ok: true, invuln: false }));
    game.ui.showAdminPanel(false);
    sent.length = 0;
    game.onAdminButton();
    expect(game.ui.adminPanel.classList.contains('hidden')).toBe(true);
    expect(JSON.parse(sent[0] as string)).toEqual({ t: 'admin', key: 'secret' });
    game.onNetText(JSON.stringify({ t: 'admin', on: true, ok: true, invuln: false }));
    expect(game.admin).toBe(true);

    // If the server rejects that stored key again, invalidate it and show the form.
    game.setAdmin(false);
    game.onNetText(JSON.stringify({ t: 'admin', on: false, ok: true, invuln: false }));
    sent.length = 0;
    game.onAdminButton();
    game.onNetText(JSON.stringify({ t: 'admin', on: false, ok: false, invuln: false }));
    expect(game.admin).toBe(false);
    expect(localStorage.getItem('foes-admin-key')).toBeNull();
    expect(game.ui.adminPanel.classList.contains('hidden')).toBe(false);
    expect(game.ui.adminError.textContent).toBe('Wrong password');
  });

  test('idle timers and zone geometry project smoothly between snapshots', () => {
    const { game } = freshGame();
    joinGame(game);
    const base = ownState({
      tick: 100, reloadMs: 1000, slowMs: 500, zoneShrink: true, zoneMsLeft: 5000,
      zoneCx: 3000, zoneCy: 3000, zoneCr: 1500, zoneTx: 3000, zoneTy: 3000, zoneTr: 950,
    });
    game.onNetBinary(encodeSnapshot(snapshot(base)));
    const at = game.serverOffset + base.tick * TICK_MS + 500;
    game.projectOwn(game.own, at);
    expect(game.own.reloadMs).toBeCloseTo(500, 0);
    expect(game.own.slowMs).toBe(0);
    expect(game.own.zoneCr).toBeCloseTo(1445, 0);
    expect(game.own.zoneMsLeft).toBeCloseTo(4500, 0);
  });

  test('synthetic hold keyframe prevents actors sliding across idle snapshot gaps', () => {
    const { game } = freshGame();
    joinGame(game);
    const enemy: PlayerRec = {
      id: 2, slot: 0, x: 1000, y: 3000, ang: 0, hpFrac: 1, armorFrac: 0, state: 2, weapon: 0, slowed: false,
    };
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 11 }), [enemy])));
    game.onNetBinary(encodeSnapshot(snapshot(ownState({ tick: 30 }), [{ ...enemy, x: 1500 }])));
    const ticks = game.snaps.map((s: any) => s.tick);
    expect(ticks.slice(-3)).toEqual([11, 29, 30]);
    expect(game.snaps[game.snaps.length - 2].players[0].x).toBeCloseTo(1000, 0);
    expect(game.snaps[game.snaps.length - 1].players[0].x).toBeCloseTo(1500, 0);
  });

  test('delta player/vehicle ops update client state and removals clear it', () => {
    const { game } = freshGame();
    joinGame(game);
    const own = ownState({ tick: 100, zoneMsLeft: 12000 });
    const enemy: PlayerRec = {
      id: 2, slot: 0, x: 1000, y: 3000, ang: 0, hpFrac: 1, armorFrac: 0, state: 2, weapon: 0, slowed: false,
    };
    const vehicle: any = { id: 1, type: 0, x: 2000, y: 2000, ang: 0, speed: 0, driverId: 0 };
    const pBase = new Map<number, PlayerRec>();
    const vBase = new Map<number, any>();
    game.onNetBinary(encodeSnapshot(
      { own, players: [enemy], loot: [], vehicles: [vehicle] }, null, { players: pBase, vehicles: vBase },
    ));
    expect(game.snaps.at(-1).players.find((p: any) => p.id === 2).x).toBeCloseTo(1000, 1);
    expect(game.snaps.at(-1).vehicles.find((v: any) => v.id === 1).x).toBeCloseTo(2000, 1);
    const own2 = { ...own, tick: 101, zoneMsLeft: 11950 };
    const enemy2 = { ...enemy, x: 1030 };
    const vehicle2 = { ...vehicle, x: 2010, ang: 0.1, speed: 50 };
    game.onNetBinary(encodeSnapshot(
      { own: own2, players: [enemy2], loot: [], vehicles: [vehicle2] }, own, { players: pBase, vehicles: vBase },
    ));
    expect(game.snaps.at(-1).players.find((p: any) => p.id === 2).x).toBeCloseTo(1030, 1);
    expect(game.snaps.at(-1).vehicles.find((v: any) => v.id === 1).x).toBeCloseTo(2010, 1);
    expect(game.snaps.at(-1).vehicles.find((v: any) => v.id === 1).speed).toBe(50);
    const own3 = { ...own, tick: 102, zoneMsLeft: 11900 };
    game.onNetBinary(encodeSnapshot(
      { own: own3, players: [], loot: [], vehicles: [] }, own2, { players: pBase, vehicles: vBase },
    ));
    expect(game.snaps.at(-1).players.length).toBe(0);
    expect(game.snaps.at(-1).vehicles.length).toBe(0);
  });

  test('held auto-fire pairs steady commands instead of sending a frame per tick', () => {
    const { game, sent } = freshGame();
    joinGame(game);
    game.input.moveQuantized = () => ({ mx: 0, my: 0 });
    game.input.attackHeld = true;
    game.cmdOutbox.length = 0;
    game.lastMadeCmd = null;
    const t0 = performance.now();
    for (let i = 0; i < 4; i++) game.generateCommand(t0 + i * CMD_MS);
    game.flushOutbox();
    const frames = sent
      .filter((d: unknown) => d instanceof ArrayBuffer || ArrayBuffer.isView(d))
      .map((d: any) => d instanceof ArrayBuffer ? new Uint8Array(d)
        : new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
    expect(frames.length).toBe(2);
    const batches = decodeFrames(frames);
    expect(batches.map((b) => b.map((c) => c.seq))).toEqual([[1], [2, 3]]);
    expect(batches.flat().every((c) => (c.buttons & 1) === 1)).toBe(true);
  });

  test('store migrates legacy moo-* keys once', () => {
    store.clear();
    localStorage.setItem('moo-name', 'Legacy');
    expect(loadStore('foes-name')).toBe('Legacy');
    expect(localStorage.getItem('foes-name')).toBe('Legacy');
    expect(loadStore('foes-missing')).toBe(null);
  });
});
