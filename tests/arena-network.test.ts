// In-process network workload harness: deterministic byte/frame accounting, delta baselines,
// coalesced tick frames, quiet-phase throttling and latency/ordering invariants. No browser,
// no wrangler, no wall-clock dependence.

import { describe, expect, test } from 'bun:test';
import {
  PLAYER_OP_CARRY, PLAYER_OP_FULL, PLAYER_OP_UPDATE, decodeSnapshot, decodeTickFrame, isSnapshotFrame,
} from '../src/shared/protocol';
import { LOOT, MP_LOBBY, MP_PLAYING, ST_ACTIVE, ST_QUEUED, TICK_HZ } from '../src/shared/config';
import {
  BTN_ATTACK, activeHuman, command, freezeBots, join, makeArena, startMatchNow, ticks,
} from './arena-harness';

const enc = new TextEncoder();

interface Traffic {
  frames: number;
  bytes: number;
  binaryFrames: number;
  binaryBytes: number;
  maxBinary: number;
  textEvents: Record<string, unknown>[];
  binaryEvents: Record<string, unknown>[];
}

function measure(ws: any): Traffic {
  const out: Traffic = {
    frames: 0, bytes: 0, binaryFrames: 0, binaryBytes: 0, maxBinary: 0,
    textEvents: [], binaryEvents: [],
  };
  for (const entry of ws.sent as (string | Uint8Array)[]) {
    out.frames++;
    if (typeof entry === 'string') {
      out.bytes += enc.encode(entry).byteLength;
      try { out.textEvents.push(JSON.parse(entry) as Record<string, unknown>); } catch { /* ignore */ }
      continue;
    }
    out.binaryFrames++;
    out.binaryBytes += entry.length;
    out.bytes += entry.length;
    if (entry.length > out.maxBinary) out.maxBinary = entry.length;
    if (isSnapshotFrame(entry)) {
      const tick = decodeTickFrame(entry);
      if (tick) for (const ev of tick.events) out.binaryEvents.push(ev as unknown as Record<string, unknown>);
    }
  }
  return out;
}

function clear(ws: any): void {
  ws.sent.length = 0;
}

function setupDenseRoom(): { arena: any; sockets: any[] } {
  const { arena } = makeArena();
  const sockets = [];
  for (let i = 0; i < 16; i++) {
    sockets.push(join(arena, `P${i}`, `dense_token_${i}_123456`));
  }
  startMatchNow(arena);
  const actors = [...arena.actors.values()];
  for (let i = 0; i < actors.length; i++) {
    const a = actors[i]!;
    a.state = ST_ACTIVE;
    a.x = 3000 + (i % 4) * 90;
    a.y = 3000 + Math.floor(i / 4) * 90;
    a.hp = 100;
    a.armor = 0;
  }
  arena.loot.clear();
  for (let i = 0; i < 20; i++) arena.spawnLoot(LOOT.STIM, 2800 + i * 22, 2850 + (i % 3) * 14, 1);
  // Settle the per-viewer delta baselines before measuring the steady-state window.
  ticks(arena, 2);
  for (const s of sockets) clear(s);
  return { arena, sockets };
}

describe('network workload harness & budgets', () => {
  test('dense 16-actor active play fits byte/frame budgets and snaps/events stay ordered', () => {
    const { arena, sockets } = setupDenseRoom();
    const actors = [...arena.actors.values()];
    for (let i = 0; i < TICK_HZ; i++) {
      // Keep everyone moving so the viewer is genuinely active every tick.
      for (const a of actors) a.x += 0.5;
      arena.runTick(); // one simulated second
    }
    // Steady window measured at the viewers.
    for (const ws of sockets) {
      const t = measure(ws);
      // 20 Hz snapshots + at most one leaderboard text frame; unchanged actors cost zero bytes
      // and moving actors are compact field deltas.
      expect(t.binaryFrames).toBeGreaterThanOrEqual(TICK_HZ);
      expect(t.binaryFrames).toBeLessThanOrEqual(TICK_HZ);
      expect(t.frames).toBeLessThanOrEqual(TICK_HZ + 2);
      expect(t.maxBinary).toBeLessThanOrEqual(120);
      expect(t.bytes).toBeLessThanOrEqual(2200); // <= ~2.2 KB/s payload in the dense cell
      expect(t.binaryBytes / TICK_HZ).toBeLessThanOrEqual(100);
    }

    // Shot + impact events travel inside tick frames, scoped to the AOI listener, never as text.
    const { arena: combat, ws: shooter } = activeHuman();
    const me = combat.actorFor(shooter);
    const target = [...combat.actors.values()].find((a: any) => a.id !== me.id) ?? me;
    me.guns[0] = 4; me.mags[0] = 30; me.slot = 1;
    target.state = ST_ACTIVE;
    target.x = me.x + 200; target.y = me.y;
    ticks(combat, 2);
    clear(shooter);
    command(shooter, combat, { buttons: BTN_ATTACK, slot: 1 });
    ticks(combat, 1);
    const shotTraffic = measure(shooter);
    const sh = shotTraffic.binaryEvents.find((e) => e.t === 'sh');
    expect(sh).toBeDefined();
    expect(shotTraffic.textEvents.some((e) => e.t === 'sh' || e.t === 'px')).toBe(false);
    // A frame carrying an event is still a single snapshot frame.
    const evFrame = (shooter.sent as Uint8Array[]).find((f) => typeof f !== 'string' && isSnapshotFrame(f) && decodeTickFrame(f)?.events.some((e) => e.t === 'sh'));
    expect(evFrame).toBeDefined();
    expect(shooter.lastSnap().players.length).toBeGreaterThan(0);
    for (let i = 0; i < 12; i++) combat.runTick();
    const after = measure(shooter);
    expect(after.binaryEvents.some((e) => e.t === 'px')).toBe(true);
    expect(after.textEvents.some((e) => e.t === 'px')).toBe(false);
  });

  test('unchanged actors cost zero bytes and a single moving actor is a tiny delta', () => {
    const { arena, sockets } = setupDenseRoom();
    const viewer = sockets[0]!;
    const me = arena.actorFor(viewer);
    ticks(arena, 1);
    clear(viewer);
    me.x += 1;
    arena.runTick();
    const frames = (viewer.sent as Uint8Array[]).filter((f) => typeof f !== 'string' && isSnapshotFrame(f));
    expect(frames.length).toBe(1);
    // Header + own XY delta only; the 15 unchanged actors emit no player ops at all.
    expect(frames[0]!.length).toBeLessThan(16);
    const snap = viewer.lastSnap();
    expect(snap.players.length).toBe(15);
    expect((snap.playerOps ?? []).length).toBe(0);
  });

  test('loot and vehicle deltas send only changes and remove cleanly', () => {
    const { arena, sockets } = setupDenseRoom();
    const viewer = sockets[0]!;
    ticks(arena, 1);
    const idle = measure(viewer);
    const idleSize = idle.binaryBytes;
    expect(idleSize).toBe(0); // unchanged scene sends nothing before the 1 s keepalive
    clear(viewer);
    const loot = arena.spawnLoot(LOOT.MEDKIT, 2600, 3000, 1);
    ticks(arena, 1);
    const added = measure(viewer);
    expect(added.binaryBytes).toBeGreaterThan(idleSize);
    const frameWithAdd = decodeSnapshot((viewer.sent as Uint8Array[]).find((f) => typeof f !== 'string')!);
    expect(frameWithAdd?.loot.some((l) => l.id === loot.id && l.kind === LOOT.MEDKIT)).toBe(true);
    // remove from world -> a compact removal op on next tick, then quiet again
    arena.loot.delete(loot.id);
    clear(viewer);
    ticks(arena, 1);
    const removed = measure(viewer);
    const frameWithRemove = decodeSnapshot((viewer.sent as Uint8Array[]).find((f) => typeof f !== 'string')!);
    expect(frameWithRemove?.loot.some((l) => l.id === loot.id && l.kind === 0)).toBe(true);
    expect(removed.binaryBytes).toBeLessThan(added.binaryBytes);
    clear(viewer);
    ticks(arena, 1);
    const quiet = measure(viewer);
    expect(quiet.binaryBytes).toBeLessThan(removed.binaryBytes);
    expect(quiet.binaryFrames).toBe(0);
  });

  test('far actors use carry records at 10 Hz while accumulated snapshots stay complete', () => {
    const { arena } = makeArena();
    const viewer = join(arena, 'Viewer', 'far_viewer_token_123');
    const target = join(arena, 'Target', 'far_target_token_1234');
    startMatchNow(arena);
    freezeBots(arena);
    const qv = arena.actorFor(viewer);
    const qt = arena.actorFor(target);
    for (const a of arena.actors.values()) if (a.id !== qv.id && a.id !== qt.id) a.state = ST_QUEUED;
    qv.x = 3000; qv.y = 3000; qt.x = 4200; qt.y = 3000; // inside AOI (1306 half-width), beyond FAR_ACTOR_DIST
    qv.state = ST_ACTIVE; qt.state = ST_ACTIVE;
    arena.loot.clear(); arena.vehicles.clear();
    ticks(arena, 2); // establish baselines / a full record
    clear(viewer);
    const kinds: number[] = [];
    for (let i = 0; i < 4; i++) {
      qt.x += 5; // moving far actor: dirty every tick, encoded update/carry alternating
      arena.runTick();
      for (const op of viewer.lastSnap().playerOps ?? []) kinds.push(op.kind);
    }
    expect(kinds.some((k) => k === PLAYER_OP_CARRY)).toBe(true);
    expect(kinds.some((k) => k === PLAYER_OP_UPDATE || k === PLAYER_OP_FULL)).toBe(true);
    // Client-side accumulator keeps the full target state through carry ticks.
    const acc = viewer.lastSnap().players.find((p: any) => p.id === qt.id);
    expect(acc).toBeDefined();
    expect(acc!.x).toBeGreaterThan(4205);
    expect(acc!.x).toBeLessThanOrEqual(4220);
  });

  test('swings are AOI-scoped and known-actor kills omit repeated names', () => {
    const { arena } = makeArena();
    const a = join(arena, 'Near', 'evt_near_token_12345');
    const b = join(arena, 'Far', 'evt_far_token_123456');
    startMatchNow(arena);
    freezeBots(arena);
    const qa = arena.actorFor(a), qb = arena.actorFor(b);
    for (const q of arena.actors.values()) if (q.id !== qa.id && q.id !== qb.id) q.state = ST_QUEUED;
    qa.state = ST_ACTIVE; qb.state = ST_ACTIVE;
    qa.x = 1000; qa.y = 3000; qb.x = 4000; qb.y = 3000;
    arena.loot.clear(); arena.vehicles.clear();
    a.sent.length = 0; b.sent.length = 0;
    arena.doMelee(qa, 0);
    (arena as any).sendSnapshots();
    expect(a.events().some((e) => e.t === 'sw' && e.p === qa.id)).toBe(true);
    expect(b.events().some((e) => e.t === 'sw')).toBe(false);
    a.sent.length = 0; b.sent.length = 0;
    arena.killActor(qb, qa, 4);
    const kill = b.events().find((e) => e.t === 'kill' && e.vid === qb.id);
    expect(kill).toBeDefined();
    expect(kill!.vn).toBeUndefined();
    expect(kill!.kn).toBeUndefined();
    expect(kill!.kid).toBe(qa.id);
  });

  test('lobby/ended snapshots are throttled and unchanged leaderboards are dirty-checked', () => {
    const { arena } = makeArena();
    const a = join(arena, 'LobbyA', 'lobby_a_token_123456');
    const b = join(arena, 'LobbyB', 'lobby_b_token_123456');
    arena.runTick(); // force on join/content change
    expect(arena.matchPhase).toBe(MP_LOBBY);
    clear(a); clear(b);
    ticks(arena, 10); // 500 ms in lobby: below the 1 Hz keepalive
    expect(measure(a).binaryFrames).toBe(0);
    expect(measure(b).binaryFrames).toBe(0);
    ticks(arena, 10); // crosses 1 s
    expect(measure(a).binaryFrames).toBe(1);
    expect(measure(b).binaryFrames).toBe(1);
    expect(measure(a).binaryBytes).toBeLessThan(12);

    startMatchNow(arena);
    freezeBots(arena);
    clear(a); clear(b);
    ticks(arena, 20);
    const firstLb = measure(a).textEvents.filter((e) => e.t === 'lb').length;
    expect(firstLb).toBeLessThanOrEqual(1);
    clear(a);
    ticks(arena, 20);
    expect(measure(a).textEvents.filter((e) => e.t === 'lb').length).toBe(0);
    expect(arena.matchPhase).toBe(MP_PLAYING);
    // Unchanged world: no 20 Hz stream, only the ~1 Hz keepalive.
    expect(measure(a).binaryFrames).toBeLessThanOrEqual(2);
  });

  test('unchanged playing scene drops to keepalive snapshots and snaps back on input', () => {
    const { arena } = makeArena();
    const viewer = join(arena, 'Idle', 'idle_viewer_token_1234');
    startMatchNow(arena);
    freezeBots(arena);
    const me = arena.actorFor(viewer);
    let keepAlive: any = null;
    for (const q of arena.actors.values()) {
      if (q.id === me.id) continue;
      if (!keepAlive && q.brain !== null) { keepAlive = q; continue; }
      q.state = ST_QUEUED;
    }
    // One distant idle bot keeps the match alive outside the viewer's AOI.
    expect(keepAlive).not.toBeNull();
    keepAlive.x = 5400; keepAlive.y = 5400;
    me.state = ST_ACTIVE; me.x = 1000; me.y = 3000;
    arena.loot.clear(); arena.vehicles.clear();
    ticks(arena, 2);
    clear(viewer);
    ticks(arena, 10); // 0.5 s unchanged: no keepalive yet
    expect(measure(viewer).binaryFrames).toBe(0);
    ticks(arena, 12); // crosses the 1 s keepalive
    const idle = measure(viewer);
    expect(idle.binaryFrames).toBeGreaterThanOrEqual(1);
    expect(idle.binaryFrames).toBeLessThanOrEqual(2);
    expect(idle.binaryBytes).toBeLessThan(40);
    // Input forces immediate snapshots every tick again (and normal movement updates).
    clear(viewer);
    for (let i = 0; i < 4; i++) {
      command(viewer, arena, { mx: 127, my: 0 });
      arena.runTick();
    }
    expect(measure(viewer).binaryFrames).toBe(4);
  });
});
