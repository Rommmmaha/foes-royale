// Snapshot + event senders (AOI culling, binary tick framing, change-driven idle skip, JSON events).

import {
  AOI_DROP_EXTRA, FAR_ACTOR_DIST, MAX_ARMOR, MAX_HP, MP_PLAYING, ST_ACTIVE, ST_DROPPING, TICK_HZ, inViewAoi,
} from '../shared/config';
import {
  PLAYER_ST_ACTIVE, PLAYER_ST_DROPPING, diffOwnMask, encodeSnapshot, samePlayerWire, sameVehicleWire,
  type LeadRow, type LootRec, type OwnState, type PlayerRec, type ServerEvent, type VehicleRec,
} from '../shared/protocol';
import type { Actor, Loot, Vehicle, ZoneView } from './types';

/** While playing, unchanged viewers still get one full keepalive snapshot per second. */
const IDLE_KEEPALIVE_TICKS = TICK_HZ;

export interface WireStats {
  bytes: number;
  frames: number;
  snapBytes: number;
  snapFrames: number;
  maxSnapBytes: number;
}

export function createWireStats(): WireStats {
  return { bytes: 0, frames: 0, snapBytes: 0, snapFrames: 0, maxSnapBytes: 0 };
}

export interface SnapshotContext {
  actors: Map<number, Actor>;
  loot: Map<number, Loot>;
  vehicles: Map<number, Vehicle>;
  matchPhase: number;
  phaseEndsAt: number;
  matchActors: number;
  time: number;
  tickCount: number;
  zoneView: ZoneView;
  areTeammates(a: Actor, b: Actor): boolean;
  countAlive(): number;
  /** Stable 6-bit wire slot for an actor id. */
  slotOf(id: number): number;
  /** Binary hot-event records queued for each actor's tick frame this tick. */
  pendingEvents?: Map<number, Uint8Array[]>;
  stats?: WireStats;
  /** Force one snapshot for every viewer (join/text state change, phase edits, park). */
  forceAll?: boolean;
  /** Force one snapshot for viewers that sent a non-idle command this tick. */
  forceSnapIds?: Set<number>;
}

interface SentLoot { kind: number; x: number; y: number; qty: number; ang: number }
interface ViewerWireState {
  loot: Map<number, SentLoot>;
  // Baseline maps mutated in place by encodeSnapshot; keys are exactly what the client knows.
  vehicles: Map<number, VehicleRec>;
  players: Map<number, PlayerRec>;
  playerUpdateTick: Map<number, number>;
  lastOwn?: OwnState;
  reset: boolean;
  lastSentTick: number;
}

// Per-socket baselines. A missing entry (new socket, DO eviction/restore) is a fresh baseline:
// the snapshot carries resetEntities so the client clears its maps before applying the adds.
const viewerStates = new WeakMap<WebSocket, ViewerWireState>();

function viewerState(ws: WebSocket): ViewerWireState {
  let s = viewerStates.get(ws);
  if (!s) {
    s = {
      loot: new Map(), vehicles: new Map(), players: new Map(), playerUpdateTick: new Map(),
      reset: true, lastSentTick: -999,
    };
    viewerStates.set(ws, s);
  }
  return s;
}

const encoder = new TextEncoder();
function rawBytes(raw: string): number {
  return encoder.encode(raw).byteLength;
}

function noteText(stats: WireStats | undefined, bytes: number): void {
  if (!stats) return;
  stats.bytes += bytes;
  stats.frames++;
}

function noteSnapshot(stats: WireStats | undefined, bytes: number): void {
  if (!stats) return;
  stats.bytes += bytes;
  stats.frames++;
  stats.snapBytes += bytes;
  stats.snapFrames++;
  if (bytes > stats.maxSnapBytes) stats.maxSnapBytes = bytes;
}

function buildOwnSnapshot(c: SnapshotContext, a: Actor): OwnState {
  const zv = c.zoneView;
  const inWorld = a.state === ST_DROPPING || a.state === ST_ACTIVE;
  // Wire `healType` 3 reports the non-blocking regen drip while no stim/medkit cast is active;
  // an active cast takes priority so the HUD cast bar shows it first.
  const snapHealType = !inWorld ? 0 : a.healType !== 0 ? a.healType : a.regenUntil > c.time ? 3 : 0;
  const snapHealMs = snapHealType === 0
    ? 0
    : Math.max(0, Math.round((snapHealType === 3 ? a.regenUntil : a.healUntil) - c.time));
  const alive = c.countAlive();
  return {
    tick: c.tickCount, ackSeq: a.ackSeq & 0xffff, x: a.x, y: a.y,
    hp: Math.max(0, Math.round(a.hp)), armor: Math.max(0, Math.round(a.armor)),
    state: a.state, dropMs: a.state === ST_DROPPING ? Math.max(0, a.dropUntil - c.time) : 0,
    slot: a.slot, w1: a.guns[0], w2: a.guns[1], w3: a.guns[2], w4: a.guns[3],
    mag1: a.mags[0], mag2: a.mags[1], mag3: a.mags[2], mag4: a.mags[3],
    hasBag: a.hasBag, stamina: a.stamina, exhausted: a.exhausted,
    reserveLight: a.reserveLight, reserveHeavy: a.reserveHeavy, reserveShells: a.reserveShells,
    stim: a.stim, medkits: a.medkits, regen: a.regen, kills: a.kills,
    aliveCount: alive, actors: Math.max(c.matchActors, alive),
    matchPhase: c.matchPhase,
    matchMs: c.matchPhase === MP_PLAYING ? 0 : Math.max(0, Math.round(c.phaseEndsAt - c.time)),
    zoneMsLeft: Math.round(zv.msLeft), zonePhase: zv.phase, zoneShrink: zv.shrinking,
    zoneCx: zv.cx, zoneCy: zv.cy, zoneCr: zv.cr, zoneTx: zv.tx, zoneTy: zv.ty, zoneTr: zv.tr,
    reloadMs: inWorld && a.reloadUntil > c.time ? Math.round(a.reloadUntil - c.time) : 0,
    healType: snapHealType,
    healMs: snapHealMs,
    vehId: a.vehicleId,
    slowMs: inWorld ? Math.max(0, Math.round(a.slowUntil - c.time)) : 0,
  };
}

export function sendAllSnapshots(c: SnapshotContext): void {
  const rawPlayers: PlayerRec[] = [];
  const farIds = new Set<number>();
  const farCarryIds = new Set<number>();
  const lootOps: LootRec[] = [];
  const rawVehicles: VehicleRec[] = [];
  for (const a of c.actors.values()) {
    if (!a.ws) continue;
    const ws = a.ws;
    const state = viewerState(ws);
    rawPlayers.length = 0;
    farIds.clear();
    farCarryIds.clear();
    lootOps.length = 0;
    rawVehicles.length = 0;
    const own = buildOwnSnapshot(c, a);
    const extra = c.pendingEvents?.get(a.id);
    const hasEvents = !!(extra && extra.length > 0);

    if (c.matchPhase !== MP_PLAYING) {
      // Lobby/ended: Arena throttles these calls to ~1 Hz; every call is a phase/keepalive frame.
      for (const id of state.loot.keys()) lootOps.push({ id, kind: 0, x: 0, y: 0, qty: 0, ang: 0 });
      const resetEntities = state.reset;
      sendSnapshot(
        c, ws, own, rawPlayers, lootOps, rawVehicles, resetEntities, extra,
        resetEntities ? null : state.lastOwn,
        { players: state.players, vehicles: state.vehicles }, farCarryIds,
      );
      for (const op of lootOps) if (op.kind === 0) state.loot.delete(op.id);
      state.playerUpdateTick.clear();
      state.lastSentTick = -999;
      state.lastOwn = own;
      state.reset = false;
      if (c.pendingEvents) c.pendingEvents.delete(a.id);
      if (c.forceSnapIds) c.forceSnapIds.delete(a.id);
      continue;
    }

    // Build the viewer's current raw state without mutating baselines yet: if nothing changed
    // and no keepalive/force is due, we skip the socket send and keep the old baselines.
    const full = a.admin;
    const far2 = FAR_ACTOR_DIST * FAR_ACTOR_DIST;
    for (const q of c.actors.values()) {
      if (q.id === a.id) continue;
      if (q.state !== ST_ACTIVE && q.state !== ST_DROPPING) continue;
      const dx = q.x - a.x;
      const dy = q.y - a.y;
      // Teammates are always sent (even outside the AOI) so their dot shows on the minimap.
      // Dropping actors get extra room below the view because their descent renders upward.
      const dropExtra = q.state === ST_DROPPING ? AOI_DROP_EXTRA : 0;
      if (!full && !c.areTeammates(a, q) && !inViewAoi(dx, dy, dropExtra)) continue;
      const far = !full && q.state === ST_ACTIVE && dx * dx + dy * dy > far2;
      if (far) farIds.add(q.id);
      const gunId = q.slot > 0 ? q.guns[q.slot - 1] : 0;
      rawPlayers.push({
        id: q.id, slot: c.slotOf(q.id), x: q.x, y: q.y, ang: q.dir,
        hpFrac: q.hp > 0 ? Math.min(1, q.hp / MAX_HP) : 0,
        armorFrac: Math.min(1, q.armor / MAX_ARMOR),
        state: q.state === ST_DROPPING ? PLAYER_ST_DROPPING : PLAYER_ST_ACTIVE,
        weapon: gunId,
        slowed: c.time < q.slowUntil,
      });
    }

    const visibleLoot = new Set<number>();
    for (const l of c.loot.values()) {
      if (!full && !inViewAoi(l.x - a.x, l.y - a.y)) continue;
      visibleLoot.add(l.id);
      const prev = state.loot.get(l.id);
      if (prev && prev.kind === l.kind && prev.x === l.x && prev.y === l.y && prev.qty === l.qty && prev.ang === l.ang) continue;
      lootOps.push({ id: l.id, kind: l.kind, x: l.x, y: l.y, qty: l.qty, ang: l.ang });
    }
    for (const id of state.loot.keys()) {
      if (!visibleLoot.has(id)) lootOps.push({ id, kind: 0, x: 0, y: 0, qty: 0, ang: 0 });
    }

    for (const v of c.vehicles.values()) {
      if (!full && !inViewAoi(v.x - a.x, v.y - a.y)) continue;
      rawVehicles.push({ id: v.id, type: v.type, x: v.x, y: v.y, ang: v.ang, speed: v.speed, driverId: v.driverId });
    }

    let playersDirty = state.players.size !== rawPlayers.length;
    const changedIds = new Set<number>();
    for (const p of rawPlayers) {
      const known = state.players.get(p.id);
      if (!known || !samePlayerWire(known, p)) {
        playersDirty = true;
        changedIds.add(p.id);
      }
    }
    if (playersDirty) {
      for (const p of rawPlayers) {
        const known = state.players.get(p.id);
        if (!known || samePlayerWire(known, p)) continue;
        // Moving far actor on the alternate tick: 1-byte extrapolated carry; baseline stays put
        // so the next full delta covers both ticks. Requires a fresh velocity from last tick.
        if (!full && farIds.has(p.id) && (c.tickCount & 1) === 1
          && state.lastSentTick === c.tickCount - 1
          && state.playerUpdateTick.get(p.id) === c.tickCount - 1) {
          farCarryIds.add(p.id);
        }
      }
    }
    let vehiclesDirty = state.vehicles.size !== rawVehicles.length;
    if (!vehiclesDirty) {
      for (const v of rawVehicles) {
        const known = state.vehicles.get(v.id);
        if (!known || !sameVehicleWire(known, v)) { vehiclesDirty = true; break; }
      }
    }

    const ownMask = diffOwnMask(own, state.reset ? null : state.lastOwn);
    const keepaliveDue = c.tickCount - state.lastSentTick >= IDLE_KEEPALIVE_TICKS;
    const force = state.reset || c.forceAll === true || c.forceSnapIds?.has(a.id) === true || hasEvents
      || ownMask !== 0 || playersDirty || vehiclesDirty || lootOps.length > 0 || keepaliveDue;
    if (!force) continue; // no send, no baseline mutation: a later change produces the same ops

    const resetEntities = state.reset;
    sendSnapshot(
      c, ws, own, rawPlayers, lootOps, rawVehicles, resetEntities, extra,
      resetEntities ? null : state.lastOwn,
      { players: state.players, vehicles: state.vehicles }, farCarryIds,
    );

    // Commit baselines only after the snapshot was actually handed to the socket.
    for (const op of lootOps) {
      if (op.kind === 0) state.loot.delete(op.id);
      else state.loot.set(op.id, { kind: op.kind, x: op.x, y: op.y, qty: op.qty, ang: op.ang });
    }
    // Track which actors were sent as full/update this tick (for far-carry velocity freshness).
    if (resetEntities) {
      state.playerUpdateTick.clear();
      for (const p of rawPlayers) state.playerUpdateTick.set(p.id, c.tickCount);
    } else {
      const curIds = new Set<number>();
      for (const p of rawPlayers) {
        curIds.add(p.id);
        if (changedIds.has(p.id) && !farCarryIds.has(p.id)) {
          state.playerUpdateTick.set(p.id, c.tickCount);
        }
      }
      for (const id of [...state.playerUpdateTick.keys()]) {
        if (!curIds.has(id)) state.playerUpdateTick.delete(id);
      }
    }
    state.lastOwn = own;
    state.lastSentTick = c.tickCount;
    state.reset = false;
    if (c.forceSnapIds) c.forceSnapIds.delete(a.id);
    if (c.pendingEvents) c.pendingEvents.delete(a.id);
  }
}

function sendSnapshot(
  c: SnapshotContext, ws: WebSocket, own: OwnState, players: PlayerRec[], lootOps: LootRec[],
  vehicles: VehicleRec[], resetEntities: boolean, extra: Uint8Array[] | undefined, prevOwn: OwnState | null | undefined,
  baselines: { players: Map<number, PlayerRec>; vehicles: Map<number, VehicleRec> },
  farCarryIds: ReadonlySet<number>,
): void {
  const out = encodeSnapshot({
    own, players, loot: lootOps, vehicles, resetEntities,
    ...(extra && extra.length > 0 ? { events: extra } : {}),
    farCarryIds,
  }, prevOwn, baselines);
  try {
    ws.send(out);
    noteSnapshot(c.stats, out.length);
  } catch { /* socket closing; close handler cleans up */ }
}

export function broadcastTo(actors: Map<number, Actor>, ev: ServerEvent, exceptId = 0, stats?: WireStats): void {
  const raw = JSON.stringify(ev);
  const bytes = rawBytes(raw);
  for (const a of actors.values()) {
    if (!a.ws || a.id === exceptId) continue;
    try {
      a.ws.send(raw);
      noteText(stats, bytes);
    } catch { /* ignore */ }
  }
}

const lbCache = new WeakMap<Map<number, Actor>, string>();

function leaderboardRaw(actors: Map<number, Actor>, matchPhase: number): string | null {
  if (matchPhase !== MP_PLAYING) return null;
  const rows: LeadRow[] = [...actors.values()]
    .filter((a) => a.state === ST_ACTIVE || a.state === ST_DROPPING)
    .toSorted((x, y) => y.kills - x.kills || x.id - y.id)
    .slice(0, 5)
    .map((a) => ({ i: a.id, k: a.kills, a: a.state === ST_ACTIVE }));
  return JSON.stringify({ t: 'lb', rows } satisfies ServerEvent);
}

export function broadcastLeaderboardTo(actors: Map<number, Actor>, matchPhase: number, stats?: WireStats): void {
  if (matchPhase !== MP_PLAYING) { lbCache.delete(actors); return; }
  const raw = leaderboardRaw(actors, matchPhase);
  if (!raw) return;
  if (lbCache.get(actors) === raw) return;
  lbCache.set(actors, raw);
  const bytes = rawBytes(raw);
  for (const a of actors.values()) {
    if (!a.ws) continue;
    try {
      a.ws.send(raw);
      noteText(stats, bytes);
    } catch { /* ignore */ }
  }
}

/** Force the current leaderboard to one actor (new joiner / reconnect) without disturbing the cache. */
export function sendLeaderboardTo(
  a: Actor, actors: Map<number, Actor>, matchPhase: number, stats?: WireStats,
): void {
  if (!a.ws || matchPhase !== MP_PLAYING) return;
  const raw = leaderboardRaw(actors, matchPhase);
  if (!raw) return;
  try {
    a.ws.send(raw);
    noteText(stats, rawBytes(raw));
  } catch { /* ignore */ }
}

export function sendEvent(a: Actor, ev: ServerEvent, stats?: WireStats): void {
  if (!a.ws) return;
  const raw = JSON.stringify(ev);
  try {
    a.ws.send(raw);
    noteText(stats, rawBytes(raw));
  } catch { /* ignore */ }
}

export function sendToastTo(a: Actor, m: string, stats?: WireStats): void {
  if (!m) return;
  sendEvent(a, { t: 'toast', m }, stats);
}
