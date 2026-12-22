// Wire protocol shared by client and server.
// Binary frames carry latency-sensitive state; text frames carry JSON events.

import { GUNS, TICK_MS, WORLD_W } from './config';
import type { Skin } from './skin';

// Bump when the binary snapshot layout or command layout changes incompatibly. Clients include
// it in `hello`; the server rejects mismatches with close code 4002 and the client asks to reload.
export const PROTOCOL_VERSION = 10;
export const CLOSE_VERSION_MISMATCH = 4002;

export const MSG_CMD = 1;
export const MSG_PING = 2;
export const MSG_SNAP = 1; // low two bits of a snapshot frame's flag byte
export const MSG_PONG = 0x82;

// Binary records appended after a snapshot inside the same server tick frame.
export const EVT_SH = 1;
export const EVT_PX = 2;
export const EVT_SW = 3;

// Command buttons (held or edge-triggered per command)
export const BTN_ATTACK = 1; // held
export const BTN_SPRINT = 2; // held
export const BTN_INTERACT = 4; // edge: pick up weapon
export const BTN_RELOAD = 8; // edge: manual reload
export const BTN_HEAL = 16; // edge: start healing (arg = 1 stim, 2 medkit, 3 regen)
export const BTN_VEHICLE = 32; // edge: enter / exit the nearest vehicle
export const BTN_DROP = 64; // edge: drop the selected gun (magazine rounds go to ammo reserve)
export const BTN_MASK = 127;

// Bit-packed command frame: [MSG_CMD, bitstream]. The bitstream carries a frame-level
// explicit-base bit (+ u16 base seq), a 4-bit record count, then per-record field deltas against
// the previous command (6-bit change mask + only changed fields; aim is 13 bits). Steady frames
// reuse the previous sequence/fields so an unchanged command costs a handful of bits.
export const MAX_CMDS_PER_FRAME = 8;
export const MAX_CMD_FRAME_BYTES = 64;
export const PING_BYTES = 5;
export const AIM_BITS = 13;

// Snapshot frame flags (byte 0; low two bits must be 0b01 so pong 0x82 never collides).
export const SNAP_FLAG_ACK = 1 << 2;
export const SNAP_FLAG_ACK_LONG = 1 << 3;
export const SNAP_FLAG_PLAYERS = 1 << 4;
export const SNAP_FLAG_LOOT = 1 << 5;
export const SNAP_FLAG_VEHICLES = 1 << 6;
export const SNAP_FLAG_EVENTS = 1 << 7;
// Header: flags u8 + tick u16 + own mask u16 (+ optional ack u8/u16).
export const SNAP_HEADER = 5;

export function isSnapshotFrame(u8: Uint8Array): boolean {
  return u8.length >= SNAP_HEADER && (u8[0]! & 3) === MSG_SNAP;
}

// Own-state delta mask bits (payload field groups). Bit 15 marks a reset/full frame.
export const OWN_XY = 1 << 0; // 1-bit mode + 11+11 delta or 16+16 absolute
export const OWN_HP = 1 << 1; // 7+7 bits
export const OWN_FLAGS = 1 << 2; // 12 bits
export const OWN_DROP = 1 << 3; // 12 bits
export const OWN_GUNS = 1 << 4; // 4×4 bits
export const OWN_MAGS = 1 << 5; // 4-bit changed mask + 6 bits per changed mag
export const OWN_RESERVES = 1 << 6; // 3-bit changed mask + 9/8/6 bits per changed reserve
export const OWN_ITEMS_COUNTS = 1 << 7; // 22 bits
export const OWN_MATCHMS = 1 << 8; // 14 bits
export const OWN_ZONE = 1 << 9; // 98 bits (zone keyframe)
export const OWN_RELOAD = 1 << 10; // 12 bits
export const OWN_HEAL = 1 << 11; // 13 bits
export const OWN_VEHICLE = 1 << 12; // 5 bits
export const OWN_STAMINA = 1 << 13; // 7 bits
export const OWN_SLOW = 1 << 14; // 11 bits
export const OWN_ALL_FIELDS = 0x7fff;
export const OWN_RESET = 0x8000;

export const PLAYER_ST_DROPPING = 1;
export const PLAYER_ST_ACTIVE = 2;

// Player op kinds (2 bits on the wire).
export const PLAYER_OP_UPDATE = 0;
export const PLAYER_OP_FULL = 1;
export const PLAYER_OP_REMOVE = 2;
export const PLAYER_OP_CARRY = 3;
export const PLAYER_FIELD_POS = 1;
export const PLAYER_FIELD_ANG = 2;
export const PLAYER_FIELD_STATS = 4;
export const PLAYER_FIELD_META = 8;

// Vehicle op kinds / update masks.
export const VEHICLE_OP_UPDATE = 0;
export const VEHICLE_OP_FULL = 1;
export const VEHICLE_OP_REMOVE = 2;
export const VEHICLE_FIELD_POS = 1;
export const VEHICLE_FIELD_ANG = 2;
export const VEHICLE_FIELD_SPEED = 4;
export const VEHICLE_FIELD_DRIVER = 8;

const TAU = Math.PI * 2;

// World position [0, WORLD_W] -> uint16
export function qPos(v: number): number {
  const q = Math.round((v / WORLD_W) * 65535);
  return q < 0 ? 0 : q > 65535 ? 65535 : q;
}
export function uqPos(q: number): number {
  return (q / 65535) * WORLD_W;
}
export function qCoord13(v: number): number {
  const q = Math.round((v / WORLD_W) * 8191);
  return q < 0 ? 0 : q > 8191 ? 8191 : q;
}
export function uqCoord13(q: number): number {
  return (q / 8191) * WORLD_W;
}

// Angle (radians) -> uint16 full turn (used by shot events and legacy command helpers)
export function qAng(a: number): number {
  let t = a / TAU;
  t -= Math.floor(t);
  return Math.round(t * 65536) & 0xffff;
}
export function uqAng(q: number): number {
  return (q / 65536) * TAU;
}
export function qAim16(aim16: number): number {
  return Math.round((aim16 & 0xffff) / 8) & 8191;
}
export function uqAim16(q: number): number {
  return ((q & 8191) * 8) & 0xffff;
}
// 10-bit remote actor angle (0.35° resolution; sub-pixel at drawn body radius).
export function qAng10(a: number): number {
  let t = a / TAU;
  t -= Math.floor(t);
  return Math.round(t * 1024) & 1023;
}
export function uqAng10(q: number): number {
  return ((q & 1023) / 1024) * TAU;
}
export function qAng12(a: number): number {
  let t = a / TAU;
  t -= Math.floor(t);
  return Math.round(t * 4096) & 0xfff;
}
export function uqAng12(q: number): number {
  return ((q & 0xfff) / 4096) * TAU;
}
export function clampU16(v: number): number {
  return v < 0 ? 0 : v > 65535 ? 65535 : v;
}
function qPct(v: number): number {
  const n = Math.round(Math.min(1, Math.max(0, v)) * 100);
  return n < 0 ? 0 : n > 100 ? 100 : n;
}
function qStamina(v: number): number {
  const n = Math.round(v);
  return n < 0 ? 0 : n > 100 ? 100 : n;
}

class BitWriter {
  private buf = new Uint8Array(64);
  private bit = 0;
  private ensure(byte: number): void {
    if (byte < this.buf.length) return;
    let len = this.buf.length;
    while (len <= byte) len *= 2;
    const next = new Uint8Array(len);
    next.set(this.buf);
    this.buf = next;
  }
  write(value: number, bits: number): void {
    if (bits <= 0) return;
    this.ensure((this.bit + bits - 1) >>> 3);
    const v = value >>> 0;
    for (let i = 0; i < bits; i++) {
      if ((v >>> i) & 1) {
        const p = this.bit + i;
        this.buf[p >>> 3]! |= 1 << (p & 7);
      }
    }
    this.bit += bits;
  }
  align(): void {
    const rem = this.bit & 7;
    if (rem) this.bit += 8 - rem;
  }
  bytes(): Uint8Array {
    const n = (this.bit + 7) >>> 3;
    const out = this.buf.slice(0, n);
    return out;
  }
}

class BitReader {
  private bit = 0;
  ok = true;
  constructor(private readonly buf: Uint8Array) {}
  read(bits: number): number {
    if (this.bit + bits > this.buf.length * 8) { this.ok = false; this.bit += bits; return 0; }
    let v = 0;
    for (let i = 0; i < bits; i++) {
      const p = this.bit + i;
      if ((this.buf[p >>> 3]! >>> (p & 7)) & 1) v += 2 ** i;
    }
    this.bit += bits;
    return v;
  }
  readSigned(bits: number): number {
    const v = this.read(bits);
    const sign = 2 ** (bits - 1);
    return v >= sign ? v - 2 * sign : v;
  }
  align(): void {
    const rem = this.bit & 7;
    if (rem) this.read(8 - rem);
  }
  get bytePos(): number { return this.bit >>> 3; }
  get bitsRead(): number { return this.bit; }
}

// Wrap-aware comparison for 16-bit wire command sequence numbers (0 = no command yet).
export function seqAfter(a: number, b: number): boolean {
  const d = (a - b) & 0xffff;
  return d > 0 && d < 0x8000;
}

export interface Command {
  seq: number;
  mx: number; // -127..127
  my: number; // -127..127
  aim: number; // quantized angle 0..65535 (wire is 13-bit quantized)
  buttons: number;
  slot: number; // 0 = fists, 1..4 = gun slot (4 needs a Bag)
  arg: number; // heal item for BTN_HEAL: 1 stim, 2 medkit, 3 regen
}

export interface CmdFields {
  mx: number;
  my: number;
  aim: number;
  buttons: number;
  slot: number;
  arg: number;
}

const CMD_MX = 1;
const CMD_MY = 2;
const CMD_AIM = 4;
const CMD_BTN = 8;
const CMD_SLOT = 16;
const CMD_ARG = 32;

export interface CmdEncodeState {
  prevSeq: number;
  fields: CmdFields | null;
}

export function createCmdEncodeState(): CmdEncodeState {
  return { prevSeq: 0, fields: null };
}

export function resetCmdEncodeState(state: CmdEncodeState): void {
  state.fields = null;
}

function zeroFields(): CmdFields {
  return { mx: 0, my: 0, aim: 0, buttons: 0, slot: 0, arg: 0 };
}

function cmdMask(cur: CmdFields, prev: CmdFields): number {
  let m = 0;
  if (cur.mx !== prev.mx) m |= CMD_MX;
  if (cur.my !== prev.my) m |= CMD_MY;
  if (qAim16(cur.aim) !== qAim16(prev.aim)) m |= CMD_AIM;
  if (cur.buttons !== prev.buttons) m |= CMD_BTN;
  if (cur.slot !== prev.slot) m |= CMD_SLOT;
  if (cur.arg !== prev.arg) m |= CMD_ARG;
  return m;
}

/**
 * Encode one or more commands into a single binary frame. With a persistent state the frame
 * uses implicit sequence continuation and field deltas against the previous command; a fresh
 * state (or a sequence gap) writes an explicit base sequence and resets the delta baseline.
 */
export function encodeCmdFrame(cmds: readonly Command[], state?: CmdEncodeState): Uint8Array {
  const bw = new BitWriter();
  bw.write(MSG_CMD, 8);
  const first = cmds[0];
  if (!first) {
    // Empty batch is invalid; emit a minimal frame the server rejects.
    bw.write(1, 1);
    bw.write(0, 16);
    bw.write(0, 4);
    return bw.bytes();
  }
  const implicitSeq = state && state.fields !== null
    && first.seq === ((state.prevSeq + 1) & 0xffff);
  const explicitBase = !implicitSeq;
  let prev = state && !explicitBase ? { ...state.fields! } : zeroFields();
  bw.write(explicitBase ? 1 : 0, 1);
  if (explicitBase) bw.write(first.seq & 0xffff, 16);
  bw.write(cmds.length & 15, 4);
  let seq = explicitBase ? first.seq & 0xffff : ((state!.prevSeq + 1) & 0xffff);
  for (let i = 0; i < cmds.length; i++) {
    const cmd = cmds[i]!;
    if (i > 0) {
      const nextSeq = cmd.seq & 0xffff;
      if (nextSeq === ((seq + 1) & 0xffff)) {
        bw.write(0, 1);
        seq = nextSeq;
      } else {
        bw.write(1, 1);
        bw.write(nextSeq, 16);
        seq = nextSeq;
      }
    }
    const aimQ = qAim16(cmd.aim);
    // Store decoded 16-bit angle units in the baseline so it mirrors the server decoder.
    const cur: CmdFields = {
      mx: cmd.mx, my: cmd.my, aim: uqAim16(aimQ), buttons: cmd.buttons & BTN_MASK,
      slot: cmd.slot & 7, arg: cmd.arg & 3,
    };
    const mask = cmdMask(cur, prev);
    bw.write(mask, 6);
    if (mask & CMD_MX) bw.write(cmd.mx & 0xff, 8);
    if (mask & CMD_MY) bw.write(cmd.my & 0xff, 8);
    if (mask & CMD_AIM) bw.write(aimQ & 8191, AIM_BITS);
    if (mask & CMD_BTN) bw.write(cmd.buttons & BTN_MASK, 7);
    if (mask & CMD_SLOT) bw.write(cmd.slot & 7, 3);
    if (mask & CMD_ARG) bw.write(cmd.arg & 3, 2);
    prev = cur;
  }
  if (state) {
    state.prevSeq = seq;
    state.fields = prev;
  }
  return bw.bytes();
}

/** Encode one command as a standalone frame (explicit base seq; safe for stateless senders). */
export function encodeCmd(cmd: Command): Uint8Array {
  return encodeCmdFrame([cmd]);
}

/** Encode a batch as a standalone frame (explicit base seq; exact stateless roundtrip). */
export function encodeCmdBatch(cmds: readonly Command[]): Uint8Array {
  return encodeCmdFrame(cmds);
}

export interface DecodedCmdFrame {
  cmds: Command[];
  nextSeq: number;
  fields: CmdFields;
}

export function decodeCmdFrame(
  u8: Uint8Array, prevSeq = 0, prevFields: CmdFields | null = null,
): DecodedCmdFrame | null {
  if (u8.length < 2 || u8[0] !== MSG_CMD) return null;
  const br = new BitReader(u8);
  br.read(8); // frame type
  const explicitBase = br.read(1) === 1;
  let seq: number;
  if (explicitBase) seq = br.read(16);
  else seq = (prevSeq + 1) & 0xffff;
  const count = br.read(4);
  if (!br.ok || count < 1 || count > MAX_CMDS_PER_FRAME) return null;
  const fields: CmdFields = explicitBase || !prevFields ? zeroFields() : { ...prevFields };
  const cmds: Command[] = [];
  for (let i = 0; i < count; i++) {
    if (i > 0) {
      const gap = br.read(1);
      seq = gap ? br.read(16) : (seq + 1) & 0xffff;
    }
    const mask = br.read(6);
    if (mask & CMD_MX) fields.mx = br.readSigned(8);
    if (mask & CMD_MY) fields.my = br.readSigned(8);
    if (mask & CMD_AIM) fields.aim = uqAim16(br.read(AIM_BITS));
    if (mask & CMD_BTN) fields.buttons = br.read(7);
    if (mask & CMD_SLOT) fields.slot = br.read(3);
    if (mask & CMD_ARG) fields.arg = br.read(2);
    if (!br.ok) return null;
    cmds.push({ seq, mx: fields.mx, my: fields.my, aim: fields.aim, buttons: fields.buttons, slot: fields.slot, arg: fields.arg });
  }
  if (!br.ok) return null;
  if (u8.length * 8 - br.bitsRead >= 8) return null; // trailing garbage bytes
  return { cmds, nextSeq: seq, fields };
}

export function decodeCmdBatch(frame: Uint8Array): Command[] | null {
  return decodeCmdFrame(frame)?.cmds ?? null;
}

export function decodeCmd(frame: Uint8Array): Command | null {
  const decoded = decodeCmdFrame(frame);
  if (!decoded || decoded.cmds.length !== 1) return null;
  return decoded.cmds[0]!;
}

export function encodePing(timeMs: number): Uint8Array {
  const out = new Uint8Array(PING_BYTES);
  const dv = new DataView(out.buffer);
  dv.setUint8(0, MSG_PING);
  dv.setUint32(1, timeMs >>> 0, true);
  return out;
}

export function decodePing(u8: Uint8Array): number | null {
  if (u8.length < PING_BYTES || u8[0] !== MSG_PONG) return null;
  return new DataView(u8.buffer, u8.byteOffset, u8.byteLength).getUint32(1, true);
}

// ---------- Snapshot ----------

export interface OwnState {
  tick: number;
  ackSeq: number; // wire u16; client expands to its absolute sequence
  x: number;
  y: number;
  hp: number;
  armor: number;
  state: number;
  dropMs: number;
  slot: number;
  w1: number;
  w2: number;
  w3: number;
  w4: number;
  mag1: number;
  mag2: number;
  mag3: number;
  mag4: number;
  reserveLight: number;
  reserveHeavy: number;
  reserveShells: number;
  stim: number;
  medkits: number;
  regen: number;
  kills: number;
  aliveCount: number;
  actors: number;
  matchPhase: number;
  matchMs: number;
  zoneMsLeft: number;
  zonePhase: number;
  zoneShrink: boolean;
  zoneCx: number;
  zoneCy: number;
  zoneCr: number;
  zoneTx: number;
  zoneTy: number;
  zoneTr: number;
  reloadMs: number;
  healType: number;
  healMs: number;
  vehId: number; // 0 = on foot
  hasBag: boolean; // unlocks gun slot 4
  stamina: number; // 0..100, sprinting drains it
  exhausted: boolean; // true after stamina hits 0 until it recovers
  slowMs: number; // remaining punch slow debuff (ms)
}

export interface PlayerRec {
  id: number;
  slot?: number; // compact wire slot 0..63 (assigned by the server)
  x: number;
  y: number;
  ang: number; // radians
  hpFrac: number;
  armorFrac: number;
  state: number; // PLAYER_ST_DROPPING | PLAYER_ST_ACTIVE
  weapon: number; // 0 fists or gun id
  slowed: boolean; // punch slow debuff active
}

export interface PlayerOp {
  kind: number; // PLAYER_OP_UPDATE | FULL | REMOVE | CARRY
  slot: number;
  rec?: PlayerRec; // FULL: complete record; UPDATE: merged by applyPlayerOps
  mask?: number;
  x?: number;
  y?: number;
  ang?: number;
  hpFrac?: number;
  armorFrac?: number;
  state?: number;
  weapon?: number;
  slowed?: boolean;
}

export interface PlayerTrack {
  rec: PlayerRec;
  lastTick: number;
  vx: number;
  vy: number;
}

export interface PlayerViewState {
  players: Map<number, PlayerTrack>;
  slots: Map<number, number>;
}

export function createPlayerViewState(): PlayerViewState {
  return { players: new Map(), slots: new Map() };
}

/**
 * Apply player ops to a persistent view state and return the full visible player list for the
 * snapshot (unchanged actors are carried forward; carry ops extrapolate from derived velocity).
 */
export function applyPlayerOps(
  st: PlayerViewState, ops: readonly PlayerOp[], tick: number, reset: boolean,
): PlayerRec[] {
  if (reset) {
    st.players.clear();
    st.slots.clear();
  }
  const carried = new Map<number, PlayerRec>();
  for (const op of ops) {
    if (op.kind === PLAYER_OP_FULL) {
      const rec = op.rec;
      if (!rec) continue;
      const withSlot: PlayerRec = { ...rec, slot: op.slot };
      st.slots.set(op.slot, withSlot.id);
      st.players.set(withSlot.id, { rec: withSlot, lastTick: tick, vx: 0, vy: 0 });
    } else if (op.kind === PLAYER_OP_UPDATE) {
      const id = st.slots.get(op.slot);
      if (id === undefined) continue;
      const track = st.players.get(id);
      if (!track) continue;
      const old = track.rec;
      const mask = op.mask ?? 0;
      const next: PlayerRec = {
        ...old,
        slot: op.slot,
        x: mask & PLAYER_FIELD_POS ? op.x ?? old.x : old.x,
        y: mask & PLAYER_FIELD_POS ? op.y ?? old.y : old.y,
        ang: mask & PLAYER_FIELD_ANG ? op.ang ?? old.ang : old.ang,
        hpFrac: mask & PLAYER_FIELD_STATS ? op.hpFrac ?? old.hpFrac : old.hpFrac,
        armorFrac: mask & PLAYER_FIELD_STATS ? op.armorFrac ?? old.armorFrac : old.armorFrac,
        state: mask & PLAYER_FIELD_META ? op.state ?? old.state : old.state,
        weapon: mask & PLAYER_FIELD_META ? op.weapon ?? old.weapon : old.weapon,
        slowed: mask & PLAYER_FIELD_META ? op.slowed ?? old.slowed : old.slowed,
      };
      let vx = 0;
      let vy = 0;
      if (mask & PLAYER_FIELD_POS) {
        const dt = ((tick - track.lastTick) * TICK_MS) / 1000;
        if (dt > 0) {
          vx = (next.x - old.x) / dt;
          vy = (next.y - old.y) / dt;
          const sp = Math.hypot(vx, vy);
          if (sp > 800) { vx *= 800 / sp; vy *= 800 / sp; }
        }
      }
      track.rec = next;
      track.lastTick = tick;
      track.vx = vx;
      track.vy = vy;
    } else if (op.kind === PLAYER_OP_REMOVE) {
      const id = st.slots.get(op.slot);
      if (id !== undefined) {
        st.slots.delete(op.slot);
        st.players.delete(id);
      }
    } else if (op.kind === PLAYER_OP_CARRY) {
      const id = st.slots.get(op.slot);
      if (id === undefined) continue;
      const track = st.players.get(id);
      if (!track) continue;
      const ticks = Math.min(2, Math.max(0, tick - track.lastTick));
      const dt = (ticks * TICK_MS) / 1000;
      const x = track.rec.x + track.vx * dt;
      const y = track.rec.y + track.vy * dt;
      carried.set(id, {
        ...track.rec,
        x: x < 0 ? 0 : x > WORLD_W ? WORLD_W : x,
        y: y < 0 ? 0 : y > WORLD_W ? WORLD_W : y,
      });
    }
  }
  const out: PlayerRec[] = [];
  for (const [id, track] of st.players) out.push(carried.get(id) ?? track.rec);
  return out;
}

// Loot ops: kind === 0 is a removal (only id is meaningful); every other kind is an add/update.
export interface LootRec {
  id: number;
  kind: number;
  x: number;
  y: number;
  qty: number; // guns: rounds in the magazine; ammo/healers: stack size
  ang: number; // floor rotation (radians): random for spawned guns, aim direction for dropped guns
}

// Vehicle ops: remove=true is an AOI exit; partial is a field mask for delta updates.
export interface VehicleRec {
  id: number; // 1..31
  type: number;
  x: number;
  y: number;
  ang: number;
  speed: number; // px/s along ang (negative = reversing)
  driverId: number; // 0 = parked
  remove?: boolean;
  partial?: number;
}

export interface SnapshotData {
  own: OwnState;
  players: PlayerRec[];
  loot: LootRec[];
  vehicles: VehicleRec[];
  /** Client must clear its accumulated loot/vehicle/player maps before applying this frame's ops. */
  resetEntities?: boolean;
  /** Raw player delta ops (always present on decoded snapshots). */
  playerOps?: PlayerOp[];
  /** Own field groups present in this frame (decoded snapshots). */
  ownMask?: number;
}

export interface SnapshotBaselines {
  players?: Map<number, PlayerRec>;
  vehicles?: Map<number, VehicleRec>;
}

export interface SnapshotInput extends SnapshotData {
  events?: readonly Uint8Array[];
  /** Actor ids that should use a 1-byte extrapolate carry instead of a full delta this frame. */
  farCarryIds?: ReadonlySet<number>;
}

export function playerStatsBits(p: PlayerRec): number {
  return qPct(p.hpFrac) | (qPct(p.armorFrac) << 7)
    | ((p.state & 3) << 14) | ((p.slowed ? 1 : 0) << 16) | ((p.weapon & 15) << 17);
}

export function samePlayerWire(a: PlayerRec, b: PlayerRec): boolean {
  return a.id === b.id && (a.slot ?? 0) === (b.slot ?? 0)
    && qPos(a.x) === qPos(b.x) && qPos(a.y) === qPos(b.y)
    && qAng10(a.ang) === qAng10(b.ang) && playerStatsBits(a) === playerStatsBits(b);
}

export function sameVehicleWire(a: VehicleRec, b: VehicleRec): boolean {
  return a.id === b.id && a.type === b.type && qPos(a.x) === qPos(b.x) && qPos(a.y) === qPos(b.y)
    && qAng12(a.ang) === qAng12(b.ang)
    && Math.max(-1024, Math.min(1023, Math.round(a.speed))) === Math.max(-1024, Math.min(1023, Math.round(b.speed)))
    && a.driverId === b.driverId;
}

export function applyVehicleOps(
  state: Map<number, VehicleRec>, ops: readonly VehicleRec[], reset: boolean,
): VehicleRec[] {
  if (reset) state.clear();
  for (const op of ops) {
    if (op.remove) {
      state.delete(op.id);
      continue;
    }
    const cur = state.get(op.id);
    if (op.partial && cur) {
      const m = op.partial;
      const raw = op as VehicleRec & { qdx?: number; qdy?: number; qda?: number; qds?: number };
      let x = op.x, y = op.y, ang = op.ang, speed = op.speed;
      if (raw.qdx !== undefined && raw.qdy !== undefined) {
        const qx = qPos(cur.x) + raw.qdx;
        const qy = qPos(cur.y) + raw.qdy;
        x = uqPos(qx < 0 ? 0 : qx > 65535 ? 65535 : qx);
        y = uqPos(qy < 0 ? 0 : qy > 65535 ? 65535 : qy);
      }
      if (raw.qda !== undefined) ang = uqAng12((qAng12(cur.ang) + raw.qda) & 0xfff);
      if (raw.qds !== undefined) speed = Math.max(-1024, Math.min(1023, Math.round(cur.speed) + raw.qds));
      delete raw.qdx; delete raw.qdy; delete raw.qda; delete raw.qds;
      state.set(op.id, {
        ...cur,
        x: m & VEHICLE_FIELD_POS ? x : cur.x,
        y: m & VEHICLE_FIELD_POS ? y : cur.y,
        ang: m & VEHICLE_FIELD_ANG ? ang : cur.ang,
        speed: m & VEHICLE_FIELD_SPEED ? speed : cur.speed,
        driverId: m & VEHICLE_FIELD_DRIVER ? op.driverId : cur.driverId,
      });
    } else {
      const { partial: _partial, ...full } = op;
      state.set(op.id, full);
    }
  }
  return [...state.values()];
}

function ownFlagsBits(o: OwnState): number {
  return (o.state & 7)
    | ((o.exhausted ? 1 : 0) << 3)
    | ((o.hasBag ? 1 : 0) << 4)
    | ((o.healType & 3) << 5)
    | ((o.matchPhase & 3) << 7)
    | ((o.slot & 7) << 9);
}

function timerDeadline(v: number, tick: number): number {
  return tick * TICK_MS + Math.round(v);
}
function timerChanged(cur: number, prev: number, curTick: number, prevTick: number): boolean {
  const c = Math.round(cur), p = Math.round(prev);
  if ((c > 0) !== (p > 0)) return true;
  if (c <= 0 && p <= 0) return false;
  return Math.abs(timerDeadline(c, curTick) - timerDeadline(p, prevTick)) > 1;
}

function zoneChanged(cur: OwnState, prev: OwnState): boolean {
  if (cur.zonePhase !== prev.zonePhase || cur.zoneShrink !== prev.zoneShrink) return true;
  if (qCoord13(cur.zoneTx) !== qCoord13(prev.zoneTx)
    || qCoord13(cur.zoneTy) !== qCoord13(prev.zoneTy)
    || qCoord13(cur.zoneTr) !== qCoord13(prev.zoneTr)) return true;
  if (timerChanged(cur.zoneMsLeft, prev.zoneMsLeft, cur.tick, prev.tick)) return true;
  if (!cur.zoneShrink && !prev.zoneShrink) {
    if (qCoord13(cur.zoneCx) !== qCoord13(prev.zoneCx)
      || qCoord13(cur.zoneCy) !== qCoord13(prev.zoneCy)
      || qCoord13(cur.zoneCr) !== qCoord13(prev.zoneCr)) return true;
  }
  return false;
}

function staminaChanged(cur: OwnState, prev: OwnState): boolean {
  const c = qStamina(cur.stamina), p = qStamina(prev.stamina);
  if (c === p) return false;
  if (Math.abs(c - p) >= 3) return true;
  if ((c === 0) !== (p === 0)) return true;
  if ((c === 100) !== (p === 100)) return true;
  return false;
}

/** Field groups whose wire-quantised values/deadlines differ from `prev` (all groups when prev is null). */
export function diffOwnMask(cur: OwnState, prev: OwnState | null | undefined): number {
  if (!prev) return OWN_ALL_FIELDS;
  let m = 0;
  if (qPos(cur.x) !== qPos(prev.x) || qPos(cur.y) !== qPos(prev.y)) m |= OWN_XY;
  if (qPct(cur.hp / 100) !== qPct(prev.hp / 100) || qPct(cur.armor / 100) !== qPct(prev.armor / 100)) m |= OWN_HP;
  if (ownFlagsBits(cur) !== ownFlagsBits(prev)) m |= OWN_FLAGS;
  if (timerChanged(cur.dropMs, prev.dropMs, cur.tick, prev.tick)) m |= OWN_DROP;
  if ((cur.w1 & 15) !== (prev.w1 & 15) || (cur.w2 & 15) !== (prev.w2 & 15)
    || (cur.w3 & 15) !== (prev.w3 & 15) || (cur.w4 & 15) !== (prev.w4 & 15)) m |= OWN_GUNS;
  if ((cur.mag1 & 63) !== (prev.mag1 & 63) || (cur.mag2 & 63) !== (prev.mag2 & 63)
    || (cur.mag3 & 63) !== (prev.mag3 & 63) || (cur.mag4 & 63) !== (prev.mag4 & 63)) m |= OWN_MAGS;
  if ((clampU16(cur.reserveLight) & 0x1ff) !== (clampU16(prev.reserveLight) & 0x1ff)
    || (clampU16(cur.reserveHeavy) & 0xff) !== (clampU16(prev.reserveHeavy) & 0xff)
    || (clampU16(cur.reserveShells) & 0x3f) !== (clampU16(prev.reserveShells) & 0x3f)) m |= OWN_RESERVES;
  if ((cur.stim & 7) !== (prev.stim & 7) || (cur.medkits & 3) !== (prev.medkits & 3)
    || (cur.regen & 3) !== (prev.regen & 3) || (cur.kills & 31) !== (prev.kills & 31)
    || (cur.aliveCount & 31) !== (prev.aliveCount & 31) || (cur.actors & 31) !== (prev.actors & 31)) {
    m |= OWN_ITEMS_COUNTS;
  }
  if (timerChanged(cur.matchMs, prev.matchMs, cur.tick, prev.tick)) m |= OWN_MATCHMS;
  if (zoneChanged(cur, prev)) m |= OWN_ZONE;
  if (timerChanged(cur.reloadMs, prev.reloadMs, cur.tick, prev.tick)) m |= OWN_RELOAD;
  if (timerChanged(cur.healMs, prev.healMs, cur.tick, prev.tick)) m |= OWN_HEAL;
  if ((cur.vehId & 0x1f) !== (prev.vehId & 0x1f)) m |= OWN_VEHICLE;
  if (staminaChanged(cur, prev)) m |= OWN_STAMINA;
  if (timerChanged(cur.slowMs, prev.slowMs, cur.tick, prev.tick)) m |= OWN_SLOW;
  return m;
}

function blankOwn(): OwnState {
  return {
    tick: 0, ackSeq: 0, x: 0, y: 0, hp: 0, armor: 0, state: 0, dropMs: 0, slot: 0,
    w1: 0, w2: 0, w3: 0, w4: 0, mag1: 0, mag2: 0, mag3: 0, mag4: 0,
    reserveLight: 0, reserveHeavy: 0, reserveShells: 0, stim: 0, medkits: 0, regen: 0,
    kills: 0, aliveCount: 0, actors: 0, matchPhase: 0, matchMs: 0, zoneMsLeft: 0,
    zonePhase: 0, zoneShrink: false, zoneCx: 0, zoneCy: 0, zoneCr: 0, zoneTx: 0, zoneTy: 0, zoneTr: 0,
    reloadMs: 0, healType: 0, healMs: 0, vehId: 0, hasBag: false, stamina: 0, exhausted: false, slowMs: 0,
  };
}

function writePlayerFull(bw: BitWriter, slot: number, p: PlayerRec): void {
  bw.write(slot & 0x3f, 6);
  bw.write(PLAYER_OP_FULL, 2);
  bw.write(p.id & 0x3fff, 14);
  bw.write(qPos(p.x), 16);
  bw.write(qPos(p.y), 16);
  bw.write(qAng10(p.ang), 10);
  bw.write(qPct(p.hpFrac), 7);
  bw.write(qPct(p.armorFrac), 7);
  bw.write(p.state & 3, 2);
  bw.write(p.weapon & 15, 4);
  bw.write(p.slowed ? 1 : 0, 1);
}

function playerDiffMask(prev: PlayerRec, cur: PlayerRec): number {
  let m = 0;
  if (qPos(prev.x) !== qPos(cur.x) || qPos(prev.y) !== qPos(cur.y)) m |= PLAYER_FIELD_POS;
  if (qAng10(prev.ang) !== qAng10(cur.ang)) m |= PLAYER_FIELD_ANG;
  if (qPct(prev.hpFrac) !== qPct(cur.hpFrac) || qPct(prev.armorFrac) !== qPct(cur.armorFrac)) m |= PLAYER_FIELD_STATS;
  if ((prev.state & 3) !== (cur.state & 3) || (prev.weapon & 15) !== (cur.weapon & 15)
    || prev.slowed !== cur.slowed) m |= PLAYER_FIELD_META;
  return m;
}

function writePlayerUpdate(bw: BitWriter, slot: number, prev: PlayerRec, cur: PlayerRec, mask: number): void {
  bw.write(slot & 0x3f, 6);
  bw.write(PLAYER_OP_UPDATE, 2);
  bw.write(mask, 4);
  if (mask & PLAYER_FIELD_POS) {
    const qx = qPos(cur.x), qy = qPos(cur.y);
    const dx = qx - qPos(prev.x), dy = qy - qPos(prev.y);
    if (dx >= -1024 && dx <= 1023 && dy >= -1024 && dy <= 1023) {
      bw.write(0, 1);
      bw.write(dx + 1024, 11);
      bw.write(dy + 1024, 11);
    } else {
      bw.write(1, 1);
      bw.write(qx, 16);
      bw.write(qy, 16);
    }
  }
  if (mask & PLAYER_FIELD_ANG) bw.write(qAng10(cur.ang), 10);
  if (mask & PLAYER_FIELD_STATS) { bw.write(qPct(cur.hpFrac), 7); bw.write(qPct(cur.armorFrac), 7); }
  if (mask & PLAYER_FIELD_META) {
    bw.write(cur.state & 3, 2);
    bw.write(cur.weapon & 15, 4);
    bw.write(cur.slowed ? 1 : 0, 1);
  }
}

function writeVehicleFull(bw: BitWriter, v: VehicleRec): void {
  bw.write(v.id & 0x1f, 5);
  bw.write(VEHICLE_OP_FULL, 2);
  bw.write(v.type & 1, 1);
  bw.write(v.driverId & 0x7fff, 15);
  bw.write(qPos(v.x), 16);
  bw.write(qPos(v.y), 16);
  bw.write(qAng12(v.ang), 12);
  const speed = Math.max(-1024, Math.min(1023, Math.round(v.speed)));
  bw.write(speed + 1024, 11);
}

function vehicleDiffMask(prev: VehicleRec, cur: VehicleRec): number {
  let m = 0;
  if (qPos(prev.x) !== qPos(cur.x) || qPos(prev.y) !== qPos(cur.y)) m |= VEHICLE_FIELD_POS;
  if (qAng12(prev.ang) !== qAng12(cur.ang)) m |= VEHICLE_FIELD_ANG;
  const ps = Math.max(-1024, Math.min(1023, Math.round(prev.speed)));
  const cs = Math.max(-1024, Math.min(1023, Math.round(cur.speed)));
  if (ps !== cs) m |= VEHICLE_FIELD_SPEED;
  if ((prev.driverId & 0x7fff) !== (cur.driverId & 0x7fff)) m |= VEHICLE_FIELD_DRIVER;
  return m;
}

function writeVehicleUpdate(bw: BitWriter, prev: VehicleRec, cur: VehicleRec, mask: number): void {
  bw.write(cur.id & 0x1f, 5);
  bw.write(VEHICLE_OP_UPDATE, 2);
  bw.write(mask, 4);
  if (mask & VEHICLE_FIELD_POS) {
    const qx = qPos(cur.x), qy = qPos(cur.y);
    const dx = qx - qPos(prev.x), dy = qy - qPos(prev.y);
    if (dx >= -1024 && dx <= 1023 && dy >= -1024 && dy <= 1023) {
      bw.write(0, 1);
      bw.write(dx + 1024, 11);
      bw.write(dy + 1024, 11);
    } else {
      bw.write(1, 1);
      bw.write(qx, 16);
      bw.write(qy, 16);
    }
  }
  if (mask & VEHICLE_FIELD_ANG) {
    const qa = qAng12(cur.ang), pa = qAng12(prev.ang);
    let d = (qa - pa) & 0xfff;
    if (d >= 0x800) d -= 0x1000;
    if (d >= -256 && d <= 255) {
      bw.write(0, 1);
      bw.write(d + 256, 9);
    } else {
      bw.write(1, 1);
      bw.write(qa, 12);
    }
  }
  if (mask & VEHICLE_FIELD_SPEED) {
    const cs = Math.max(-1024, Math.min(1023, Math.round(cur.speed)));
    const ps = Math.max(-1024, Math.min(1023, Math.round(prev.speed)));
    const d = cs - ps;
    if (d >= -128 && d <= 127) {
      bw.write(0, 1);
      bw.write(d + 128, 8);
    } else {
      bw.write(1, 1);
      bw.write(cs + 1024, 11);
    }
  }
  if (mask & VEHICLE_FIELD_DRIVER) bw.write(cur.driverId & 0x7fff, 15);
}

export function encodeSnapshot(
  data: SnapshotInput,
  prevOwn?: OwnState | null,
  baselines?: SnapshotBaselines | null,
): Uint8Array {
  const { own, players, loot, vehicles } = data;
  const reset = data.resetEntities === true;
  const prev = reset ? null : (prevOwn ?? null);
  const fields = prev ? diffOwnMask(own, prev) : OWN_ALL_FIELDS;
  const mask = fields | (reset ? OWN_RESET : 0);
  const events = data.events ?? [];

  // Plan player ops (and mutate the baseline map in place for the next snapshot).
  interface PlannedPlayer { kind: number; slot: number; rec?: PlayerRec; prev?: PlayerRec; mask?: number }
  const playerOps: PlannedPlayer[] = [];
  const playerBase = baselines?.players;
  if (playerBase) {
    if (reset) playerBase.clear();
    const curIds = new Set<number>();
    for (const p of players) curIds.add(p.id);
    for (const [id, old] of [...playerBase]) {
      if (!curIds.has(id)) {
        playerOps.push({ kind: PLAYER_OP_REMOVE, slot: old.slot ?? 0 });
        playerBase.delete(id);
      }
    }
    for (let i = 0; i < players.length; i++) {
      const p = players[i]!;
      const slot = (p.slot ?? i) & 0x3f;
      const cur: PlayerRec = { ...p, slot };
      const old = playerBase.get(p.id);
      if (!old) {
        playerOps.push({ kind: PLAYER_OP_FULL, slot, rec: cur });
        playerBase.set(p.id, cur);
      } else if (!samePlayerWire(old, cur)) {
        if (data.farCarryIds?.has(p.id)) {
          playerOps.push({ kind: PLAYER_OP_CARRY, slot });
        } else {
          playerOps.push({ kind: PLAYER_OP_UPDATE, slot, rec: cur, prev: old, mask: playerDiffMask(old, cur) });
          playerBase.set(p.id, cur);
        }
      }
    }
  } else {
    for (let i = 0; i < players.length; i++) {
      const p = players[i]!;
      const slot = (p.slot ?? i) & 0x3f;
      playerOps.push({ kind: PLAYER_OP_FULL, slot, rec: { ...p, slot } });
    }
  }

  // Plan vehicle ops.
  interface PlannedVehicle { kind: number; rec: VehicleRec; prev?: VehicleRec; mask?: number }
  const vehicleOps: PlannedVehicle[] = [];
  const vehicleBase = baselines?.vehicles;
  if (vehicleBase) {
    if (reset) vehicleBase.clear();
    const curIds = new Set<number>();
    for (const v of vehicles) if (!v.remove) curIds.add(v.id);
    for (const [id, old] of [...vehicleBase]) {
      if (!curIds.has(id)) {
        vehicleOps.push({ kind: VEHICLE_OP_REMOVE, rec: { ...old, remove: true } });
        vehicleBase.delete(id);
      }
    }
    for (const v of vehicles) {
      if (v.remove) continue;
      const { partial: _partial, remove: _remove, ...rest } = v;
      const cur: VehicleRec = { ...rest };
      const old = vehicleBase.get(v.id);
      if (!old || old.type !== cur.type) {
        vehicleOps.push({ kind: VEHICLE_OP_FULL, rec: cur });
        vehicleBase.set(v.id, cur);
      } else if (!sameVehicleWire(old, cur)) {
        vehicleOps.push({ kind: VEHICLE_OP_UPDATE, rec: cur, prev: old, mask: vehicleDiffMask(old, cur) });
        vehicleBase.set(v.id, cur);
      }
    }
  } else {
    for (const v of vehicles) {
      if (v.remove) vehicleOps.push({ kind: VEHICLE_OP_REMOVE, rec: v });
      else vehicleOps.push({ kind: VEHICLE_OP_FULL, rec: v });
    }
  }

  // Header flags + ack encoding.
  const ackWire = own.ackSeq & 0xffff;
  let ackMode = 0; // 0 = omitted, 1 = short delta, 2 = long raw
  let ackDelta = 0;
  if (prev) {
    const prevAck = prev.ackSeq & 0xffff;
    if (prevAck !== ackWire) {
      let d = (ackWire - prevAck) & 0xffff;
      if (d >= 0x8000) d -= 0x10000;
      if (d >= -128 && d <= 127) { ackMode = 1; ackDelta = d; } else ackMode = 2;
    }
  } else {
    ackMode = 2;
  }
  let flags = MSG_SNAP;
  if (ackMode === 1) flags |= SNAP_FLAG_ACK;
  else if (ackMode === 2) flags |= SNAP_FLAG_ACK | SNAP_FLAG_ACK_LONG;
  if (playerOps.length > 0) flags |= SNAP_FLAG_PLAYERS;
  if (loot.length > 0) flags |= SNAP_FLAG_LOOT;
  if (vehicleOps.length > 0) flags |= SNAP_FLAG_VEHICLES;
  if (events.length > 0) flags |= SNAP_FLAG_EVENTS;

  const bw = new BitWriter();
  bw.write(flags, 8);
  bw.write(own.tick & 0xffff, 16);
  bw.write(mask, 16);
  if (ackMode === 1) bw.write(ackDelta & 0xff, 8);
  else if (ackMode === 2) bw.write(ackWire, 16);

  if (mask & OWN_XY) {
    if (prev) {
      const qx = qPos(own.x), qy = qPos(own.y);
      const dx = qx - qPos(prev.x), dy = qy - qPos(prev.y);
      if (dx >= -1024 && dx <= 1023 && dy >= -1024 && dy <= 1023) {
        bw.write(0, 1);
        bw.write(dx + 1024, 11);
        bw.write(dy + 1024, 11);
      } else {
        bw.write(1, 1);
        bw.write(qx, 16);
        bw.write(qy, 16);
      }
    } else {
      bw.write(1, 1);
      bw.write(qPos(own.x), 16);
      bw.write(qPos(own.y), 16);
    }
  }
  if (mask & OWN_HP) {
    bw.write(qPct(own.hp / 100), 7);
    bw.write(qPct(own.armor / 100), 7);
  }
  if (mask & OWN_FLAGS) bw.write(ownFlagsBits(own), 12);
  if (mask & OWN_DROP) bw.write(Math.min(4095, Math.max(0, Math.round(own.dropMs))), 12);
  if (mask & OWN_GUNS) {
    bw.write(own.w1 & 15, 4); bw.write(own.w2 & 15, 4); bw.write(own.w3 & 15, 4); bw.write(own.w4 & 15, 4);
  }
  if (mask & OWN_MAGS) {
    const cur = [own.mag1 & 63, own.mag2 & 63, own.mag3 & 63, own.mag4 & 63];
    const old = prev ? [prev.mag1 & 63, prev.mag2 & 63, prev.mag3 & 63, prev.mag4 & 63] : null;
    let mm = 0;
    for (let i = 0; i < 4; i++) if (!old || old[i] !== cur[i]) mm |= 1 << i;
    bw.write(mm, 4);
    for (let i = 0; i < 4; i++) if (mm & (1 << i)) bw.write(cur[i]!, 6);
  }
  if (mask & OWN_RESERVES) {
    const cur = [clampU16(own.reserveLight) & 0x1ff, clampU16(own.reserveHeavy) & 0xff, clampU16(own.reserveShells) & 0x3f];
    const bits = [9, 8, 6];
    const old = prev ? [clampU16(prev.reserveLight) & 0x1ff, clampU16(prev.reserveHeavy) & 0xff, clampU16(prev.reserveShells) & 0x3f] : null;
    let rm = 0;
    for (let i = 0; i < 3; i++) if (!old || old[i] !== cur[i]) rm |= 1 << i;
    bw.write(rm, 3);
    for (let i = 0; i < 3; i++) if (rm & (1 << i)) bw.write(cur[i]!, bits[i]!);
  }
  if (mask & OWN_ITEMS_COUNTS) {
    bw.write(own.stim & 7, 3); bw.write(own.medkits & 3, 2); bw.write(own.regen & 3, 2);
    bw.write(own.kills & 31, 5); bw.write(own.aliveCount & 31, 5); bw.write(own.actors & 31, 5);
  }
  if (mask & OWN_MATCHMS) bw.write(Math.min(16383, Math.max(0, Math.round(own.matchMs))), 14);
  if (mask & OWN_ZONE) {
    bw.write(own.zonePhase & 7, 3);
    bw.write(own.zoneShrink ? 1 : 0, 1);
    bw.write(clampU16(Math.round(own.zoneMsLeft)), 16);
    bw.write(qCoord13(own.zoneTx), 13); bw.write(qCoord13(own.zoneTy), 13); bw.write(qCoord13(own.zoneTr), 13);
    bw.write(qCoord13(own.zoneCx), 13); bw.write(qCoord13(own.zoneCy), 13); bw.write(qCoord13(own.zoneCr), 13);
  }
  if (mask & OWN_RELOAD) bw.write(Math.min(4095, Math.max(0, Math.round(own.reloadMs))), 12);
  if (mask & OWN_HEAL) bw.write(Math.min(8191, Math.max(0, Math.round(own.healMs))), 13);
  if (mask & OWN_VEHICLE) bw.write(own.vehId & 0x1f, 5);
  if (mask & OWN_STAMINA) bw.write(qStamina(own.stamina), 7);
  if (mask & OWN_SLOW) bw.write(Math.min(2047, Math.max(0, Math.round(own.slowMs))), 11);

  if (playerOps.length > 0) {
    bw.write(playerOps.length, 8);
    for (const op of playerOps) {
      if (op.kind === PLAYER_OP_FULL) writePlayerFull(bw, op.slot, op.rec!);
      else if (op.kind === PLAYER_OP_UPDATE) writePlayerUpdate(bw, op.slot, op.prev!, op.rec!, op.mask ?? 0);
      else {
        bw.write(op.slot & 0x3f, 6);
        bw.write(op.kind, 2);
      }
    }
  }

  if (loot.length > 0) {
    bw.write(loot.length, 9);
    for (const l of loot) {
      bw.write(l.id & 0xffff, 16);
      bw.write(l.kind & 0x1f, 5);
      if (l.kind === 0) continue;
      bw.write(qPos(l.x), 16);
      bw.write(qPos(l.y), 16);
      bw.write(l.qty & 0xff, 8);
      let t = (l.ang ?? 0) / TAU;
      t -= Math.floor(t);
      bw.write(Math.round(t * 256) & 0xff, 8);
    }
  }

  if (vehicleOps.length > 0) {
    bw.write(vehicleOps.length, 6);
    for (const op of vehicleOps) {
      if (op.kind === VEHICLE_OP_FULL) writeVehicleFull(bw, op.rec);
      else if (op.kind === VEHICLE_OP_UPDATE) writeVehicleUpdate(bw, op.prev!, op.rec, op.mask ?? 0);
      else {
        bw.write(op.rec.id & 0x1f, 5);
        bw.write(VEHICLE_OP_REMOVE, 2);
      }
    }
  }

  if (events.length > 0) {
    bw.align();
    for (const ev of events) for (let i = 0; i < ev.length; i++) bw.write(ev[i]!, 8);
  }
  return bw.bytes();
}

function decodePlayerOps(br: BitReader, count: number): PlayerOp[] | null {
  const ops: PlayerOp[] = [];
  for (let i = 0; i < count; i++) {
    const slot = br.read(6);
    const kind = br.read(2);
    if (!br.ok) return null;
    if (kind === PLAYER_OP_REMOVE) {
      ops.push({ kind, slot });
    } else if (kind === PLAYER_OP_CARRY) {
      ops.push({ kind, slot });
    } else if (kind === PLAYER_OP_FULL) {
      const id = br.read(14);
      const x = uqPos(br.read(16));
      const y = uqPos(br.read(16));
      const ang = uqAng10(br.read(10));
      const hpFrac = br.read(7) / 100;
      const armorFrac = br.read(7) / 100;
      const state = br.read(2);
      const weapon = br.read(4);
      const slowed = br.read(1) !== 0;
      if (!br.ok) return null;
      ops.push({ kind, slot, rec: { id, slot, x, y, ang, hpFrac, armorFrac, state, weapon, slowed } });
    } else {
      const mask = br.read(4);
      const op: PlayerOp = { kind, slot, mask };
      if (mask & PLAYER_FIELD_POS) {
        const abs = br.read(1) !== 0;
        if (abs) {
          op.x = uqPos(br.read(16));
          op.y = uqPos(br.read(16));
        } else {
          const dx = br.read(11) - 1024;
          const dy = br.read(11) - 1024;
          // Delta values are resolved against the baseline in applyPlayerOps; store raw quanta
          // offset in px by encoding the delta through qPos units? We instead resolve here via
          // an explicit relative representation: store quantized delta in a hidden field.
          (op as PlayerOp & { qdx?: number; qdy?: number }).qdx = dx;
          (op as PlayerOp & { qdx?: number; qdy?: number }).qdy = dy;
        }
      }
      if (mask & PLAYER_FIELD_ANG) op.ang = uqAng10(br.read(10));
      if (mask & PLAYER_FIELD_STATS) {
        op.hpFrac = br.read(7) / 100;
        op.armorFrac = br.read(7) / 100;
      }
      if (mask & PLAYER_FIELD_META) {
        op.state = br.read(2);
        op.weapon = br.read(4);
        op.slowed = br.read(1) !== 0;
      }
      if (!br.ok) return null;
      ops.push(op);
    }
  }
  return ops;
}

function applyPlayerOpDeltas(st: PlayerViewState, ops: PlayerOp[]): void {
  // Resolve quantized position deltas against each actor's current base record before applying.
  for (const op of ops) {
    const raw = op as PlayerOp & { qdx?: number; qdy?: number };
    if (raw.qdx === undefined || raw.qdy === undefined) continue;
    const id = st.slots.get(op.slot);
    const track = id === undefined ? undefined : st.players.get(id);
    if (track) {
      const qx = qPos(track.rec.x) + raw.qdx;
      const qy = qPos(track.rec.y) + raw.qdy;
      op.x = uqPos(qx < 0 ? 0 : qx > 65535 ? 65535 : qx);
      op.y = uqPos(qy < 0 ? 0 : qy > 65535 ? 65535 : qy);
    }
    delete raw.qdx;
    delete raw.qdy;
  }
}

function decodeSnapshotAt(
  u8: Uint8Array, withEvents: boolean, prevOwn?: OwnState | null, playerView?: PlayerViewState,
): { snap: SnapshotData; events: BinaryEvent[] } | null {
  if (u8.length < SNAP_HEADER || (u8[0]! & 3) !== MSG_SNAP) return null;
  const br = new BitReader(u8);
  const flags = br.read(8);
  const tickRaw = br.read(16);
  const mask = br.read(16);
  if (mask & ~(OWN_ALL_FIELDS | OWN_RESET)) return null;
  const resetEntities = (mask & OWN_RESET) !== 0;
  const ownMask = mask & OWN_ALL_FIELDS;
  let tick = tickRaw;
  if (prevOwn && !resetEntities) {
    const base = prevOwn.tick & ~0xffff;
    tick = base + tickRaw;
    const d = tick - prevOwn.tick;
    if (d < -32768) tick += 65536;
    else if (d > 32767) tick -= 65536;
  }
  const prevForOwn = resetEntities ? null : (prevOwn ?? null);
  let ackSeq = prevForOwn ? prevForOwn.ackSeq : 0;
  if (flags & SNAP_FLAG_ACK) {
    if (flags & SNAP_FLAG_ACK_LONG) {
      ackSeq = br.read(16);
    } else {
      const prevAck = prevForOwn ? (prevForOwn.ackSeq & 0xffff) : 0;
      const d = br.readSigned(8);
      ackSeq = (prevAck + d) & 0xffff;
    }
  }
  if (!br.ok) return null;

  const own: OwnState = prevForOwn ? { ...prevForOwn } : blankOwn();
  own.tick = tick;
  own.ackSeq = ackSeq;
  const elapsed = prevForOwn ? Math.max(0, (tick - prevForOwn.tick) * TICK_MS) : 0;
  if (ownMask & OWN_XY) {
    const abs = br.read(1) !== 0;
    if (abs) {
      own.x = uqPos(br.read(16));
      own.y = uqPos(br.read(16));
    } else if (prevForOwn) {
      const qx = qPos(prevForOwn.x) + (br.read(11) - 1024);
      const qy = qPos(prevForOwn.y) + (br.read(11) - 1024);
      own.x = uqPos(qx < 0 ? 0 : qx > 65535 ? 65535 : qx);
      own.y = uqPos(qy < 0 ? 0 : qy > 65535 ? 65535 : qy);
    } else {
      br.read(11);
      br.read(11);
    }
  }
  if (ownMask & OWN_HP) {
    own.hp = br.read(7);
    own.armor = br.read(7);
  }
  if (ownMask & OWN_FLAGS) {
    const f = br.read(12);
    own.state = f & 7;
    own.exhausted = ((f >>> 3) & 1) !== 0;
    own.hasBag = ((f >>> 4) & 1) !== 0;
    own.healType = (f >>> 5) & 3;
    own.matchPhase = (f >>> 7) & 3;
    own.slot = (f >>> 9) & 7;
  }
  if (ownMask & OWN_DROP) own.dropMs = br.read(12);
  else if (prevForOwn) own.dropMs = Math.max(0, prevForOwn.dropMs - elapsed);
  if (ownMask & OWN_GUNS) {
    own.w1 = br.read(4); own.w2 = br.read(4); own.w3 = br.read(4); own.w4 = br.read(4);
  }
  if (ownMask & OWN_MAGS) {
    const mm = br.read(4);
    const cur = [prevForOwn ? prevForOwn.mag1 : 0, prevForOwn ? prevForOwn.mag2 : 0,
      prevForOwn ? prevForOwn.mag3 : 0, prevForOwn ? prevForOwn.mag4 : 0];
    for (let i = 0; i < 4; i++) if (mm & (1 << i)) cur[i] = br.read(6);
    own.mag1 = cur[0]!; own.mag2 = cur[1]!; own.mag3 = cur[2]!; own.mag4 = cur[3]!;
  }
  if (ownMask & OWN_RESERVES) {
    const rm = br.read(3);
    const cur = [prevForOwn ? prevForOwn.reserveLight : 0, prevForOwn ? prevForOwn.reserveHeavy : 0,
      prevForOwn ? prevForOwn.reserveShells : 0];
    if (rm & 1) cur[0] = br.read(9);
    if (rm & 2) cur[1] = br.read(8);
    if (rm & 4) cur[2] = br.read(6);
    own.reserveLight = cur[0]!; own.reserveHeavy = cur[1]!; own.reserveShells = cur[2]!;
  }
  if (ownMask & OWN_ITEMS_COUNTS) {
    own.stim = br.read(3); own.medkits = br.read(2); own.regen = br.read(2);
    own.kills = br.read(5); own.aliveCount = br.read(5); own.actors = br.read(5);
  }
  if (ownMask & OWN_MATCHMS) own.matchMs = br.read(14);
  else if (prevForOwn) own.matchMs = Math.max(0, prevForOwn.matchMs - elapsed);
  if (ownMask & OWN_ZONE) {
    own.zonePhase = br.read(3);
    own.zoneShrink = br.read(1) !== 0;
    own.zoneMsLeft = br.read(16);
    own.zoneTx = uqCoord13(br.read(13)); own.zoneTy = uqCoord13(br.read(13)); own.zoneTr = uqCoord13(br.read(13));
    own.zoneCx = uqCoord13(br.read(13)); own.zoneCy = uqCoord13(br.read(13)); own.zoneCr = uqCoord13(br.read(13));
  } else if (prevForOwn) {
    own.zoneMsLeft = Math.max(0, prevForOwn.zoneMsLeft - elapsed);
    if (prevForOwn.zoneShrink && prevForOwn.zoneMsLeft > 0 && elapsed > 0) {
      const p = Math.min(1, elapsed / prevForOwn.zoneMsLeft);
      own.zoneCx = prevForOwn.zoneCx + (prevForOwn.zoneTx - prevForOwn.zoneCx) * p;
      own.zoneCy = prevForOwn.zoneCy + (prevForOwn.zoneTy - prevForOwn.zoneCy) * p;
      own.zoneCr = prevForOwn.zoneCr + (prevForOwn.zoneTr - prevForOwn.zoneCr) * p;
    }
  }
  if (ownMask & OWN_RELOAD) own.reloadMs = br.read(12);
  else if (prevForOwn) own.reloadMs = Math.max(0, prevForOwn.reloadMs - elapsed);
  if (ownMask & OWN_HEAL) own.healMs = br.read(13);
  else if (prevForOwn) own.healMs = Math.max(0, prevForOwn.healMs - elapsed);
  if (ownMask & OWN_VEHICLE) own.vehId = br.read(5);
  if (ownMask & OWN_STAMINA) own.stamina = br.read(7);
  if (ownMask & OWN_SLOW) own.slowMs = br.read(11);
  else if (prevForOwn) own.slowMs = Math.max(0, prevForOwn.slowMs - elapsed);
  if (!br.ok) return null;

  let playerOps: PlayerOp[] = [];
  if (flags & SNAP_FLAG_PLAYERS) {
    const n = br.read(8);
    if (!br.ok) return null;
    const parsed = decodePlayerOps(br, n);
    if (!parsed) return null;
    playerOps = parsed;
  }

  const loot: LootRec[] = [];
  if (flags & SNAP_FLAG_LOOT) {
    const nLoot = br.read(9);
    if (!br.ok) return null;
    for (let i = 0; i < nLoot; i++) {
      const id = br.read(16);
      const kind = br.read(5);
      if (!br.ok) return null;
      if (kind === 0) { loot.push({ id, kind: 0, x: 0, y: 0, qty: 0, ang: 0 }); continue; }
      const lx = br.read(16);
      const ly = br.read(16);
      const qty = br.read(8);
      const ang = (br.read(8) / 256) * TAU;
      if (!br.ok) return null;
      loot.push({ id, kind, x: uqPos(lx), y: uqPos(ly), qty, ang });
    }
  }

  const vehicles: VehicleRec[] = [];
  if (flags & SNAP_FLAG_VEHICLES) {
    const nVeh = br.read(6);
    if (!br.ok) return null;
    for (let i = 0; i < nVeh; i++) {
      const id = br.read(5);
      const kind = br.read(2);
      if (!br.ok) return null;
      if (kind === VEHICLE_OP_REMOVE) {
        vehicles.push({ id, type: 0, x: 0, y: 0, ang: 0, speed: 0, driverId: 0, remove: true });
      } else if (kind === VEHICLE_OP_FULL) {
        const type = br.read(1);
        const driverId = br.read(15);
        const x = uqPos(br.read(16));
        const y = uqPos(br.read(16));
        const ang = uqAng12(br.read(12));
        const speed = br.read(11) - 1024;
        if (!br.ok) return null;
        vehicles.push({ id, type, x, y, ang, speed, driverId });
      } else {
        const vmask = br.read(4);
        const op: VehicleRec = { id, type: 0, x: 0, y: 0, ang: 0, speed: 0, driverId: 0, partial: vmask };
        if (vmask & VEHICLE_FIELD_POS) {
          const abs = br.read(1) !== 0;
          if (abs) {
            op.x = uqPos(br.read(16));
            op.y = uqPos(br.read(16));
          } else {
            const dx = br.read(11) - 1024;
            const dy = br.read(11) - 1024;
            (op as VehicleRec & { qdx?: number; qdy?: number }).qdx = dx;
            (op as VehicleRec & { qdx?: number; qdy?: number }).qdy = dy;
          }
        }
        if (vmask & VEHICLE_FIELD_ANG) {
          const abs = br.read(1) !== 0;
          if (abs) op.ang = uqAng12(br.read(12));
          else (op as VehicleRec & { qda?: number }).qda = br.read(9) - 256;
        }
        if (vmask & VEHICLE_FIELD_SPEED) {
          const abs = br.read(1) !== 0;
          if (abs) op.speed = br.read(11) - 1024;
          else (op as VehicleRec & { qds?: number }).qds = br.read(8) - 128;
        }
        if (vmask & VEHICLE_FIELD_DRIVER) op.driverId = br.read(15);
        if (!br.ok) return null;
        vehicles.push(op);
      }
    }
  }

  // Resolve player position deltas against the persistent view before applying ops.
  if (playerOps.length > 0) {
    if (playerView) applyPlayerOpDeltas(playerView, playerOps);
    else {
      // Without a baseline, resolve deltas against a throwaway empty state (yields 0,0) so
      // standalone decodes never produce NaN; full snapshots do not use delta updates.
      const tmp = createPlayerViewState();
      applyPlayerOpDeltas(tmp, playerOps);
    }
  }
  const players = playerView
    ? applyPlayerOps(playerView, playerOps, tick, resetEntities)
    : applyPlayerOps(createPlayerViewState(), playerOps, tick, resetEntities);

  let events: BinaryEvent[] = [];
  if (withEvents) {
    if (flags & SNAP_FLAG_EVENTS) {
      br.align();
      const off = br.bytePos;
      if (off > u8.length) return null;
      events = decodeEvents(u8, off, tick);
    }
  }
  if (!br.ok) return null;
  return {
    snap: { own, players, loot, vehicles, resetEntities, playerOps, ownMask },
    events,
  };
}

export function decodeSnapshot(
  u8: Uint8Array, prevOwn?: OwnState | null, playerView?: PlayerViewState,
): SnapshotData | null {
  return decodeSnapshotAt(u8, false, prevOwn, playerView)?.snap ?? null;
}

export function decodeTickFrame(
  u8: Uint8Array, prevOwn?: OwnState | null, playerView?: PlayerViewState,
): { snap: SnapshotData; events: BinaryEvent[] } | null {
  return decodeSnapshotAt(u8, true, prevOwn, playerView);
}

// ---------- Binary events appended to a snapshot tick frame ----------

export type BinaryEvent =
  | { t: 'sh'; i: number; o: number; w: number; x: number; y: number; a: number[]; q: number; tick: number }
  | { t: 'px'; i: number; x: number; y: number; tick: number }
  | { t: 'sw'; p: number; w: number; tick: number };

export function encodeShotEvent(
  firstId: number, ownerId: number, gunId: number, x: number, y: number, angles: readonly number[], seq: number,
): Uint8Array {
  const out = new Uint8Array(12 + angles.length * 2);
  const dv = new DataView(out.buffer);
  out[0] = EVT_SH;
  dv.setUint16(1, firstId & 0xffff, true);
  dv.setUint16(3, ownerId & 0xffff, true);
  dv.setUint8(5, gunId & 0xff);
  dv.setUint16(6, qPos(x), true);
  dv.setUint16(8, qPos(y), true);
  dv.setUint16(10, seq & 0xffff, true);
  for (let i = 0; i < angles.length; i++) dv.setUint16(12 + i * 2, angles[i]! & 0xffff, true);
  return out;
}

export function encodeImpactEvent(id: number, x: number, y: number): Uint8Array {
  const out = new Uint8Array(7);
  const dv = new DataView(out.buffer);
  out[0] = EVT_PX;
  dv.setUint16(1, id & 0xffff, true);
  dv.setUint16(3, qPos(x), true);
  dv.setUint16(5, qPos(y), true);
  return out;
}

export function encodeSwingEvent(actorId: number): Uint8Array {
  const out = new Uint8Array(3);
  const dv = new DataView(out.buffer);
  out[0] = EVT_SW;
  dv.setUint16(1, actorId & 0xffff, true);
  return out;
}

function decodeEvents(u8: Uint8Array, start: number, tick: number): BinaryEvent[] {
  const out: BinaryEvent[] = [];
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = start;
  while (o < u8.length) {
    const type = u8[o];
    if (type === EVT_SH) {
      if (o + 12 > u8.length) break;
      const i = dv.getUint16(o + 1, true);
      const owner = dv.getUint16(o + 3, true);
      const w = dv.getUint8(o + 5);
      const x = uqPos(dv.getUint16(o + 6, true));
      const y = uqPos(dv.getUint16(o + 8, true));
      const q = dv.getUint16(o + 10, true);
      const n = GUNS[w]?.pellets ?? 1;
      if (o + 12 + n * 2 > u8.length) break;
      const a: number[] = new Array(n);
      for (let k = 0; k < n; k++) a[k] = dv.getUint16(o + 12 + k * 2, true);
      out.push({ t: 'sh', i, o: owner, w, x, y, a, q, tick });
      o += 12 + n * 2;
    } else if (type === EVT_PX) {
      if (o + 7 > u8.length) break;
      out.push({
        t: 'px', i: dv.getUint16(o + 1, true),
        x: uqPos(dv.getUint16(o + 3, true)), y: uqPos(dv.getUint16(o + 5, true)), tick,
      });
      o += 7;
    } else if (type === EVT_SW) {
      if (o + 3 > u8.length) break;
      out.push({ t: 'sw', p: dv.getUint16(o + 1, true), w: 0, tick });
      o += 3;
    } else {
      break;
    }
  }
  return out;
}

// ---------- JSON events ----------

export interface Career {
  kills: number;
  deaths: number;
  wins: number;
  matches: number;
}

export interface RosterEntry {
  id: number;
  name: string;
  team: string; // sanitised clan tag, '' = no team
  skin: Skin;
}

export interface LeadRow {
  i: number;
  n?: string;
  k: number;
  a: boolean;
}

export type ServerEvent =
  | { t: 'welcome'; v: number; id: number; room: string; capacity: number; tickHz: number; roster: RosterEntry[]; career: Career; admin: boolean; invuln?: boolean }
  | { t: 'admin'; on: boolean; ok?: boolean; invuln?: boolean }
  | { t: 'invuln'; on: boolean; ok: boolean }
  | { t: 'pj'; id: number; name: string; team: string; skin: Skin }
  | { t: 'pl'; id: number }
  | { t: 'kill'; kid: number; kn?: string; vid: number; vn?: string; w: number; tick?: number }
  | { t: 'sw'; p: number; w: number; tick?: number }
  | { t: 'sh'; i: number; o: number; w: number; x: number; y: number; a: number[]; q: number; tick?: number }
  | { t: 'px'; i: number; x: number; y: number; tick?: number }
  | { t: 'toast'; m: string }
  | { t: 'career'; kills: number; deaths: number; wins: number; matches: number }
  | { t: 'lb'; rows: LeadRow[] }
  | { t: 'skip'; active: boolean; votes: number; need: number; voted: boolean }
  | { t: 'end'; wid: number; wname: string; kills: number; yourKills: number; placement: number; actors: number; survivedMs: number; dealt: number; played: boolean; win: boolean; winTeam?: string | undefined };

export interface HelloMsg {
  t: 'hello';
  name: string;
  token: string;
  v: number;
  skin: Skin;
  admin?: string | undefined; // admin key; checked against the server secret for full-world snapshots
  team?: string; // clan tag (max 5 uppercase A-Z/0-9), '' = solo
  wait?: boolean; // true = don't start a bot-only match while alone in the lobby
}
export interface InvulnMsg {
  t: 'invuln';
  on: boolean;
}
export type AdminToolAction = 'refill' | 'kit' | 'tp' | 'storm';
export interface AdminToolMsg {
  t: 'tool';
  act: AdminToolAction;
  x?: number;
  y?: number;
}
export interface DropMsg {
  t: 'drop';
  x: number;
  y: number;
}
export interface SkipMsg {
  t: 'skip';
}
export interface WaitMsg {
  t: 'wait';
  on: boolean;
}
