// Direct simulation tests for the Arena Durable Object using a fake DurableObjectState and
// in-memory SQL/WebSocket doubles — no workerd needed. Drives runTick() deterministically.

import { Arena } from '../src/server/arena';
import {
  PROTOCOL_VERSION, applyVehicleOps, createPlayerViewState, decodeTickFrame, encodeCmd, isSnapshotFrame,
  type LootRec, type SnapshotData, type VehicleRec,
} from '../src/shared/protocol';
import { DROP_MS, TICK_MS } from '../src/shared/config';

interface CareerRow {
  id: string;
  name: string;
  kills: number;
  deaths: number;
  wins: number;
  matches: number;
  updated_at: number;
}

/** Just enough SQLite for Arena's schema_meta + career queries (no PRAGMAs: DO SQLite rejects them). */
export class FakeSql {
  rows = new Map<string, CareerRow>();
  schemaVersion = 0;
  queries: string[] = [];
  checkpoint: string | null = null;
  failWrites = false;

  exec(query: string, ...args: unknown[]): { toArray(): Record<string, unknown>[] } {
    const q = query.replace(/\s+/g, ' ').trim();
    this.queries.push(q);
    const out = (rows: unknown[]) => ({ toArray: () => rows as Record<string, unknown>[] });
    const up = q.toUpperCase();
    if (this.failWrites && (up.startsWith('INSERT INTO CAREER') || up.startsWith('UPDATE ') || up.startsWith('INSERT INTO MATCH'))) {
      throw new Error('SQLITE_BUSY');
    }
    if (up.startsWith('PRAGMA')) {
      throw new Error('PRAGMA is rejected by Durable Object SQLite (SQLITE_AUTH) - the fake rejects it too');
    }
    if (up.startsWith('CREATE TABLE') || up.startsWith('CREATE INDEX')) return out([]);
    if (up === "SELECT VALUE FROM SCHEMA_META WHERE KEY = 'VERSION'") {
      return out(this.schemaVersion > 0 ? [{ value: this.schemaVersion }] : []);
    }
    if (up.startsWith("INSERT INTO SCHEMA_META (KEY, VALUE) VALUES ('VERSION', 1)")) {
      this.schemaVersion = 1;
      return out([]);
    }
    if (up.startsWith("INSERT INTO SCHEMA_META (KEY, VALUE) VALUES ('VERSION', 2)")) {
      this.schemaVersion = 2;
      return out([]);
    }
    if (up.startsWith('SELECT DATA FROM MATCH_CHECKPOINT WHERE ID = 1')) {
      return out(this.checkpoint !== null ? [{ data: this.checkpoint }] : []);
    }
    if (up.startsWith('INSERT INTO MATCH_CHECKPOINT')) {
      this.checkpoint = String(args[0]);
      return out([]);
    }
    if (up.startsWith('DELETE FROM MATCH_CHECKPOINT')) {
      this.checkpoint = null;
      return out([]);
    }
    if (up.startsWith('SELECT NAME, KILLS, DEATHS, WINS, MATCHES FROM CAREER WHERE ID = ?')) {
      const row = this.rows.get(String(args[0]));
      return out(row ? [row] : []);
    }
    if (up.startsWith('SELECT NAME, KILLS, WINS FROM CAREER WHERE')) {
      const top = [...this.rows.values()].filter((r) => r.wins > 0 || r.kills > 0)
        .toSorted((a, b) => b.wins - a.wins || b.kills - a.kills)[0];
      return out(top ? [top] : []);
    }
    if (up.startsWith('INSERT INTO CAREER (ID, NAME, UPDATED_AT) VALUES')) {
      const id = String(args[0]);
      const prev = this.rows.get(id);
      this.rows.set(id, {
        id, name: String(args[1]), kills: prev?.kills ?? 0, deaths: prev?.deaths ?? 0,
        wins: prev?.wins ?? 0, matches: prev?.matches ?? 0, updated_at: Number(args[2]),
      });
      return out([]);
    }
    if (up.startsWith('INSERT INTO CAREER (ID, NAME, KILLS, DEATHS, WINS, MATCHES, UPDATED_AT) VALUES')) {
      const [id, name, kills, deaths, wins, matches, updatedAt] = args;
      const prev = this.rows.get(String(id));
      this.rows.set(String(id), {
        id: String(id), name: String(name),
        kills: (prev?.kills ?? 0) + Number(kills),
        deaths: (prev?.deaths ?? 0) + Number(deaths),
        wins: (prev?.wins ?? 0) + Number(wins),
        matches: (prev?.matches ?? 0) + Number(matches),
        updated_at: Number(updatedAt),
      });
      return out([]);
    }
    throw new Error(`FakeSql: unhandled query: ${q}`);
  }
}

export class FakeSocket {
  sent: (string | Uint8Array)[] = [];
  attachment: unknown = null;
  closed: { code: number; reason: string } | null = null;
  private accLoot = new Map<number, LootRec>();
  private accVehicles = new Map<number, VehicleRec>();
  private playerView = createPlayerViewState();
  private lastSnapData: SnapshotData | null = null;
  send(data: string | ArrayBuffer | ArrayBufferView): void {
    let frame: Uint8Array | null = null;
    if (typeof data === 'string') this.sent.push(data);
    else if (data instanceof Uint8Array) { frame = data; this.sent.push(data); }
    else if (ArrayBuffer.isView(data)) {
      frame = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      this.sent.push(frame);
    } else {
      frame = new Uint8Array(data);
      this.sent.push(frame);
    }
    if (frame && isSnapshotFrame(frame)) {
      const tick = decodeTickFrame(frame, this.lastSnapData?.own ?? null, this.playerView);
      if (tick) {
        const snap = tick.snap;
        const reset = snap.resetEntities === true;
        if (reset) this.accLoot.clear();
        for (const op of snap.loot) {
          if (op.kind === 0) this.accLoot.delete(op.id);
          else this.accLoot.set(op.id, op);
        }
        const vehicles = applyVehicleOps(this.accVehicles, snap.vehicles, reset);
        this.lastSnapData = {
          own: snap.own,
          players: snap.players,
          loot: [...this.accLoot.values()],
          vehicles,
          playerOps: snap.playerOps ?? [],
          ownMask: snap.ownMask ?? 0,
          resetEntities: reset,
        };
      }
    }
  }
  close(code = 1000, reason = ''): void {
    this.closed = { code, reason };
  }
  serializeAttachment(a: unknown): void {
    this.attachment = a === null || a === undefined ? null : JSON.parse(JSON.stringify(a));
  }
  deserializeAttachment(): unknown {
    return this.attachment;
  }
  events(): Record<string, unknown>[] {
    const out: Record<string, unknown>[] = [];
    for (const entry of this.sent) {
      if (typeof entry === 'string') {
        out.push(JSON.parse(entry) as Record<string, unknown>);
      } else if (isSnapshotFrame(entry)) {
        const tick = decodeTickFrame(entry);
        if (tick) for (const ev of tick.events) out.push(ev as unknown as Record<string, unknown>);
      }
    }
    return out;
  }
  snapshots(): SnapshotData[] {
    return this.lastSnapData ? [this.lastSnapData] : [];
  }
  lastSnap(): SnapshotData {
    if (!this.lastSnapData) throw new Error('no snapshot received yet');
    return this.lastSnapData;
  }
}

export const ADMIN_TEST_KEY = 'test-admin-secret';

export function makeArena(opts: { room?: string; sql?: FakeSql; adminKey?: string } = {}) {
  const sql = opts.sql ?? new FakeSql();
  const sockets: FakeSocket[] = [];
  const ctx = {
    id: { name: `room:${opts.room ?? 'test'}` },
    storage: { sql },
    acceptWebSocket: (ws: FakeSocket) => { sockets.push(ws); },
    getWebSockets: () => sockets,
  };
  // Arena only touches these members of the DurableObjectState for our synchronous test paths.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const env = { ADMIN_PASSWORD: opts.adminKey ?? ADMIN_TEST_KEY };
  const arena = new Arena(ctx as any, env) as any;
  return { arena, sql, sockets };
}

export function join(
  arena: any, name: string, token = `token_${name}_12345678`, extra: Record<string, unknown> = {},
): FakeSocket {
  const ws = new FakeSocket();
  arena.ctx.acceptWebSocket(ws);
  arena.webSocketMessage(ws, JSON.stringify({ t: 'hello', name, token, v: PROTOCOL_VERSION, ...extra }));
  arena.stopLoop(); // tests drive runTick() manually
  return ws;
}

export function ticks(arena: any, n: number): void {
  for (let i = 0; i < n; i++) arena.runTick();
}

export function freezeBots(arena: any): void {
  // Park bot AI (keep them as bots, not humans): no thinking, no firing, no walking.
  for (const a of arena.actors.values()) {
    const b = a.brain;
    if (!b) continue;
    b.thinkAt = 1e15; b.wantMoveX = 0; b.wantMoveY = 0; b.wantFire = false; b.sprint = false; b.mode = 0; b.enemyId = 0; b.path = [];
  }
}

export function activeHuman() {
  const { arena } = makeArena();
  const ws = join(arena, 'Hero', 'hero_token_123456');
  startMatchNow(arena);
  const me = arena.actorFor(ws);
  me.x = 1500; me.y = 3000; // open ground on the horizontal road, outside the city
  // Freeze the bots (keep them alive so the match does not end) for deterministic gear tests.
  for (const a of arena.actors.values()) if (a.ws === null) a.brain = null;
  arena.loot.clear();
  return { arena, ws, me };
}

/** Advance to a live match with all current humans/bots on the ground. */
export function startMatchNow(arena: any): void {
  arena.phaseEndsAt = arena.time;
  arena.runTick(); // LOBBY -> startMatch()
  ticks(arena, Math.ceil(DROP_MS / TICK_MS) + 2);
}

export function command(ws: FakeSocket, arena: any, cmd: Partial<{
  seq: number; mx: number; my: number; aim: number; buttons: number; slot: number; arg: number;
}>): void {
  const actor = arena.actorFor(ws);
  const seq = cmd.seq ?? (actor.lastSeq + 1);
  const buf = encodeCmd({
    seq, mx: cmd.mx ?? 0, my: cmd.my ?? 0, aim: cmd.aim ?? 0,
    buttons: cmd.buttons ?? 0, slot: cmd.slot ?? 0, arg: cmd.arg ?? 0,
  });
  arena.webSocketMessage(ws, buf.buffer);
}


// Re-export shared test imports so split suites stay small.
export { Arena } from '../src/server/arena';
export {
  BTN_ATTACK, BTN_DROP, BTN_HEAL, BTN_INTERACT, BTN_RELOAD, BTN_SPRINT, BTN_VEHICLE, CLOSE_VERSION_MISMATCH,
  MAX_CMD_FRAME_BYTES, MSG_CMD, MSG_PING, MSG_PONG, PROTOCOL_VERSION, decodeCmd, decodeCmdBatch, decodeSnapshot,
  encodeCmd, encodeCmdBatch, isSnapshotFrame, qAng, type SnapshotData,
} from '../src/shared/protocol';
export {
  AMMO_CAP, AOI_DROP_EXTRA, AOI_HALF_H, AOI_HALF_W, DROP_MS, DROP_WINDOW_MS, GUNS, HEAL_CAST_MS, HIT_R, LOBBY_MS, LOOT, MAX_ARMOR, MAX_HP, MAX_TEAM_SIZE, WORLD_H, WORLD_W,
  MEDKIT_CAP, MEDKIT_HEAL, MP_ENDED, MP_LOBBY, MP_PLAYING, PLAYER_R, RECONNECT_GRACE_MS, REGEN_CAP, REGEN_HEAL, ST_ACTIVE,
  ST_CHOOSING, ST_DEAD, ST_DROPPING, ST_QUEUED, STAMINA_RECOVER, STIM_CAP, STIM_HEAL, TICK_MS, VEHICLE_WEAPON, ZONE_PHASES,
  ZONE_WEAPON, applyArmorDamage, zoneShrinkDurationMs,
} from '../src/shared/config';
export { circleBlocked } from '../src/shared/physics';
export { DEFAULT_SKIN } from '../src/shared/skin';
