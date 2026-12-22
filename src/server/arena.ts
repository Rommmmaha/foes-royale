// The Arena Durable Object: one authoritative 2D battle-royale room per DO instance.

import {
  AMMO_CAP, ARMOR_DEFS, AUTO_DROP_MS, BASE_SPEED, BOT_MAX, CMD_DT, DROP_MS,
  DROP_WINDOW_MS, END_MS, FISTS, FISTS_SLOW_MS, FISTS_SLOW_MUL, GUNS, GUN_COUNT, GUN_SLOTS_DEFAULT, GUN_SLOTS_MAX, HEAL_AMOUNT, HEAL_CAP, HEAL_CAST_MS,
  INTERACT_RADIUS, LOBBY_MS, LOOT, MAX_ARMOR, MAX_HP, MAX_PLAYERS, MAX_TEAM_SIZE, MP_ENDED, MP_LOBBY,
  HIT_R, MP_PLAYING, PLAYER_PUSH_MASS, PLAYER_R, RECONNECT_GRACE_MS, REGEN_CAST_MS, REGEN_HEAL, STAMINA_MAX, ST_ACTIVE, ST_CHOOSING,
  ST_DEAD, ST_DROPPING, ST_QUEUED, TARGET_ACTORS, TICK_HZ, TICK_MS, VEHICLE_PUSH_MASS, VEHICLE_RAM_K, VEHICLE_REACH, VEHICLE_WEAPON, VEHICLES, WORLD_H,
  WORLD_W, ZONE_PHASES, ZONE_START_R, ZONE_WEAPON, applyArmorDamage, footSpeedMul, healLocksActions, inViewAoi, resolveRoomName, stepStamina,
  zoneShrinkDurationMs,
  type AmmoKey,
} from '../shared/config';
import {
  BTN_ATTACK, BTN_DROP, BTN_HEAL, BTN_INTERACT, BTN_MASK, BTN_RELOAD, BTN_SPRINT, BTN_VEHICLE, CLOSE_VERSION_MISMATCH,
  MAX_CMD_FRAME_BYTES, MSG_CMD, MSG_PING, MSG_PONG, PING_BYTES, PROTOCOL_VERSION,
  decodeCmdFrame, encodeImpactEvent, encodeShotEvent, encodeSwingEvent, qAng, seqAfter, uqAng,
  type CmdFields, type RosterEntry, type ServerEvent,
} from '../shared/protocol';
import {
  angleDiff, clamp, moveVec, pointSegmentDist, stepActor, sweepCircle, sweepRect, type Vec2,
} from '../shared/physics';
import { findFreeSpot, getMap, resolveDropPoint, type GameMap } from '../shared/mapgen';
import { DEFAULT_SKIN, sanitizeSkin, type Skin } from '../shared/skin';
import { sanitizeName, sanitizeTeamTag, uniqueName } from '../shared/names';
import { compactSlots, maxGunSlots, pickupTargetSlot, prevGunSlotAfterDrop } from '../shared/inventory';
import { pushCircleOutOfVehicleBox, stepVehicle, sweepVehicleBox, vehicleBoxContact, vehicleBoxDist, vehicleBoxesOverlap } from '../shared/vehicle';
import { WalkGrid } from './path';
import {
  broadcastLeaderboardTo, broadcastTo, createWireStats, sendAllSnapshots, sendEvent, sendLeaderboardTo, sendToastTo,
} from './wire';
import { ArenaStorage } from './storage';
import { BotAI, gunTier, newBotBrain, type BotWorld } from './bots';
import { generateLoot } from './loot';
import {
  BM_IDLE, type Actor, type BotBrain, type CheckpointData, type Loot, type Projectile, type SavedActor,
  type SocketAttachment, type Vehicle, type Zone, type ZoneView,
} from './types';

const CHECKPOINT_EVERY_TICKS = 200; // 10 s at 20 Hz: <= 8,640 SQLite writes/day for a busy room

const BOT_NAMES = [
  'Bessie', 'Duke', 'Mabel', 'Clover', 'Rusty', 'Gus', 'Hazel', 'Otis', 'Pearl', 'Milo',
  'Nora', 'Cletus', 'Winnie', 'Barnaby', 'Juniper', 'Tank', 'Poppy', 'Grover', 'Sadie', 'Roscoe',
];
const BOT_PREFIX = '🤖 '; // bot names read "🤖 Duke", "🤖 Mabel", …

/** RFC 6455 close code the server is allowed to echo back (1005/1006/1015 are wire-only). */
function replyCloseCode(code: number): number {
  if (code >= 1000 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006) return code;
  if (code >= 3000 && code <= 4999) return code;
  return 1000;
}

const LIVENESS_TIMEOUT_MS = 30_000; // connected sockets that send nothing (no ping/cmd) for this long are dropped
const MAX_PENDING_SOCKETS = 12; // accepted-but-not-hello'd sockets; oldest are evicted to make room
const PENDING_TTL_MS = 10_000;
const MAX_CMD_QUEUE = 14; // queued commands per human; extra commands fold their edge actions into the newest
const MAX_TEXT_CHARS = 512; // larger text frames are closed as bad frames
const SOCKET_BUDGET_PER_S = 60; // records/frames per second per socket (the shipped client sends ~30 cmd records/s + pings)
const SOCKET_BUDGET_BURST = 150;

function randRange(lo: number, hi: number): number {
  return lo + Math.random() * (hi - lo);
}

function shuffle<T>(arr: T[]): void {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
}

/** Loot kind -> reserve ammo key (kinds AMMO_LIGHT..AMMO_SHELLS). */
function ammoKey(kind: number): AmmoKey {
  return kind === LOOT.AMMO_LIGHT ? 'light' : kind === LOOT.AMMO_HEAVY ? 'heavy' : 'shells';
}

export class Arena {
  private ctx: DurableObjectState;
  private store: ArenaStorage;
  private restored = false;
  private room: string;
  private adminPassword: string;
  private adminFailures = new WeakMap<WebSocket, number>();
  private map: GameMap;
  private walk: WalkGrid;
  private botWorld: BotWorld;
  private bots: BotAI;

  private actors = new Map<number, Actor>();
  private actorSlot = new Map<number, number>();
  private slotActor: (number | null)[] = new Array(64).fill(null);
  private cmdDecode = new WeakMap<WebSocket, { fields: CmdFields | null }>();
  private cmdFirstFrame = new WeakSet<WebSocket>();
  private byWs = new Map<WebSocket, Actor>();
  private loot = new Map<number, Loot>();
  private projectiles: Projectile[] = [];

  private vehicles = new Map<number, Vehicle>();
  private skipVotes = new Set<number>();

  private nextActorId = 1;
  private nextLootId = 1;
  private nextProjId = 1;

  // Match state
  private matchPhase = MP_LOBBY;
  private phaseEndsAt = 0; // sim ms: lobby -> match start, ended -> lobby
  private matchStartedAt = 0;
  private matchCount = 0;
  private matchActors = 0;
  private winnerId = 0;
  private winnerName = '';
  private zone: Zone = {
    phase: 0, shrinking: false, done: false, modeEndsAt: 0, shrinkStart: 0,
    cx: WORLD_W / 2, cy: WORLD_H / 2, cr: ZONE_START_R, tx: WORLD_W / 2, ty: WORLD_H / 2, tr: ZONE_START_R,
  };
  private zoneView: ZoneView = {
    phase: 0, shrinking: false, msLeft: 0,
    cx: WORLD_W / 2, cy: WORLD_H / 2, cr: ZONE_START_R, tx: WORLD_W / 2, ty: WORLD_H / 2, tr: ZONE_START_R,
  };

  // Loop
  private running = false;
  private parked = false; // solo "wait for players" lobby: loop is stopped so the DO can hibernate
  private timer: ReturnType<typeof setTimeout> | null = null;
  private nextTickAt = 0;
  private time = 0;
  private tickCount = 0;
  private startedAt = Date.now();
  private lastLoopAt = 0;
  private tickErrors = 0;
  private consecutiveTickErrors = 0;
  private tickResets = 0;
  private tickCostMs = 0; // EWMA of runTick wall cost
  private botErrors = 0;
  private actorErrors = 0;
  private lastErrorAt = 0;
  private lastErrorMessage = '';
  private errorLogAt = 0;
  private errorLogSuppressed = 0;
  private badFrames = 0;
  private abandonedTokens = new Set<string>();
  private lobbyHeld = false; // lobby countdown expired while blocked by a solo "wait for players" human
  private socketBudget = new WeakMap<WebSocket, { tokens: number; at: number }>();
  private tmp: Vec2 = { x: 0, y: 0 };
  private netStats = createWireStats();
  private pendingEvents = new Map<number, Uint8Array[]>();
  private forceSnapIds = new Set<number>();
  private lastSnapPhase = -1;
  private lastSnapTime = -1e9;
  private forceSnap = true;

  constructor(ctx: DurableObjectState, env: unknown) {
    this.ctx = ctx;
    const raw = ctx.id.name ?? 'room:arena';
    this.room = raw.replace(/^room:/, '') || 'arena';
    this.store = new ArenaStorage(ctx.storage.sql, this.room);
    const secret = (env as { ADMIN_PASSWORD?: unknown } | null)?.ADMIN_PASSWORD;
    this.adminPassword = typeof secret === 'string' && secret.length > 0 ? secret : '';
    this.map = getMap();
    this.walk = new WalkGrid(this.map);
    const botWorld = {
      actors: this.actors,
      loot: this.loot,
      map: this.map,
      walk: this.walk,
      countAlive: () => this.countAlive(),
      getReserve: (a: Actor, ammo: AmmoKey) => this.getReserve(a, ammo),
      areTeammates: (a: Actor | null | undefined, b: Actor | null | undefined) => this.areTeammates(a, b),
      losClear: (ax: number, ay: number, bx: number, by: number) => this.losClear(ax, ay, bx, by),
      slowMul: (a: Actor) => this.slowMul(a),
      performAttack: (a: Actor, ang: number, seq: number, t: number) => this.performAttack(a, ang, seq, t),
      tryHeal: (a: Actor, item: number) => this.tryHeal(a, item),
      startReload: (a: Actor) => this.startReload(a),
      pickupWeapon: (a: Actor, l: Loot, human: boolean) => this.pickupWeapon(a, l, human),
      cancelHeal: (a: Actor, includeRegen?: boolean) => this.cancelHeal(a, includeRegen),
      cancelReload: (a: Actor) => this.cancelReload(a),
      decayKnockback: (a: Actor, dt: number) => this.decayKnockback(a, dt),
      recordError: (kind: 'bot_error', err: unknown) => this.recordError(kind, err),
    } as BotWorld;
    Object.defineProperties(botWorld, {
      time: { get: () => this.time },
      matchStartedAt: { get: () => this.matchStartedAt },
      zoneView: { get: () => this.zoneView },
    });
    this.botWorld = botWorld;
    this.bots = new BotAI(this.botWorld);
  }

  private isAdminKey(key: unknown): boolean {
    return typeof key === 'string' && key.length > 0 && this.adminPassword !== '' && key === this.adminPassword;
  }

  private adminRefill(a: Actor, withKit: boolean): void {
    a.hp = MAX_HP;
    a.armor = MAX_ARMOR;
    a.stamina = STAMINA_MAX;
    a.exhausted = false;
    a.slowUntil = 0;
    a.kx = 0;
    a.ky = 0;
    a.stim = HEAL_CAP[1]!;
    a.medkits = HEAL_CAP[2]!;
    a.regen = HEAL_CAP[3]!;
    a.reserveLight = AMMO_CAP.light;
    a.reserveHeavy = AMMO_CAP.heavy;
    a.reserveShells = AMMO_CAP.shells;
    a.healType = 0;
    a.healUntil = 0;
    a.regenUntil = 0;
    a.nextAttackAt = 0;
    a.nextGunAttackAt.fill(0);
    this.cancelReload(a);
    if (withKit) {
      const kit = [4, 5, 3, 8]; // AK-47, AWP, Nova, P90
      a.hasBag = true;
      for (let i = 0; i < GUN_SLOTS_MAX; i++) {
        const gunId = kit[i] ?? 0;
        a.guns[i] = gunId;
        a.mags[i] = gunId ? GUNS[gunId]!.mag : 0;
      }
      a.slot = a.vehicleId ? 0 : 1;
    } else {
      for (let i = 0; i < GUN_SLOTS_MAX; i++) {
        const gunId = a.guns[i]!;
        a.mags[i] = gunId ? GUNS[gunId]!.mag : 0;
      }
    }
  }

  // ---------- SQLite career stats (persistence lives in ArenaStorage) ----------

  /** Actors carrying career deltas not yet written to SQLite. */
  private pendingCareerSaves(): number {
    let n = 0;
    for (const a of this.actors.values()) {
      if (!a.token) continue;
      if (a.cKills !== a.sKills || a.cDeaths !== a.sDeaths || a.cWins !== a.sWins || a.cMatches !== a.sMatches) n++;
    }
    return n;
  }

  private flushCareerSaves(): void {
    for (const a of this.actors.values()) {
      if (a.token && (a.cKills !== a.sKills || a.cDeaths !== a.sDeaths || a.cWins !== a.sWins || a.cMatches !== a.sMatches)) {
        this.saveCareer(a);
      }
    }
  }

  private loadCareer(token: string | null) { return this.store.loadCareer(token); }
  private saveCareer(a: Actor): void { this.store.saveCareer(a); }
  private getLegend(): { name: string; kills: number; wins: number } | null { return this.store.getLegend(); }

  // ---------- Match checkpoint (SQLite live-match continuity) ----------

  private saveCheckpoint(): void {
    if (this.matchPhase !== MP_PLAYING) return;
    const actors: SavedActor[] = [];
    for (const a of this.actors.values()) {
      const { ws: _ws, brain: botBrain, cmds: _cmds, lastHeardAt: _heard, errorStreak: _err, ...rest } = a;
      actors.push({ ...rest, brain: botBrain !== null });
    }
    const data: CheckpointData = {
      v: 1,
      time: this.time,
      tickCount: this.tickCount,
      matchStartedAt: this.matchStartedAt,
      matchCount: this.matchCount,
      matchActors: this.matchActors,
      nextActorId: this.nextActorId,
      nextLootId: this.nextLootId,
      nextProjId: this.nextProjId,
      zone: { ...this.zone },
      actors,
      loot: [...this.loot.values()],
      vehicles: [...this.vehicles.values()],
      projectiles: [...this.projectiles],
      skipVotes: [...this.skipVotes],
      abandonedTokens: [...this.abandonedTokens],
    };
    this.store.saveCheckpoint(data);
  }

  private loadCheckpoint(): CheckpointData | null { return this.store.loadCheckpoint(); }
  private clearCheckpoint(): void { this.store.clearCheckpoint(); }

  private restoreActor(rec: Record<string, unknown>): Actor | null {
    const id = Number(rec.id);
    if (!Number.isInteger(id) || id < 1 || id > 16383) return null;
    const name = typeof rec.name === 'string' && rec.name ? rec.name : `Foe${id}`;
    const token = typeof rec.token === 'string' && rec.token ? rec.token : null;
    const brain = rec.brain === true ? newBotBrain(this.time) : null;
    const a = this.createActor(
      null, id, name, token, brain, sanitizeSkin(rec.skin), false,
      sanitizeTeamTag(rec.team), rec.waitForPlayers === true,
    );
    const num = (k: string, fallback = 0): number => {
      const n = Number((rec as Record<string, unknown>)[k]);
      return Number.isFinite(n) ? n : fallback;
    };
    const bool = (k: string): boolean => rec[k] === true;
    const intArray = (k: string): [number, number, number, number] => {
      const src = Array.isArray(rec[k]) ? (rec[k] as unknown[]) : [];
      return [0, 1, 2, 3].map((i) => {
        const n = Number(src[i]);
        return Number.isFinite(n) ? n : 0;
      }) as [number, number, number, number];
    };
    a.waitForPlayers = bool('waitForPlayers');
    a.invulnerable = bool('invulnerable');
    a.vehicleId = Math.max(0, Math.round(num('vehicleId')));
    a.state = Math.max(0, Math.min(4, Math.round(num('state', ST_QUEUED))));
    a.stateSince = num('stateSince');
    a.x = clamp(num('x', WORLD_W / 2), 0, WORLD_W);
    a.y = clamp(num('y', WORLD_H / 2), 0, WORLD_H);
    a.dir = num('dir');
    a.hp = clamp(num('hp', MAX_HP), 0, MAX_HP);
    a.armor = clamp(num('armor'), 0, MAX_ARMOR);
    a.dropUntil = num('dropUntil');
    a.dropChoiceX = num('dropChoiceX');
    a.dropChoiceY = num('dropChoiceY');
    a.hasDropChoice = bool('hasDropChoice');
    a.inMatch = bool('inMatch');
    a.kills = Math.max(0, Math.round(num('kills')));
    a.lastDamageAt = num('lastDamageAt', -1e9);
    a.dealt = num('dealt');
    a.placement = Math.max(0, Math.round(num('placement')));
    a.diedAt = num('diedAt');
    a.slot = Math.max(0, Math.min(GUN_SLOTS_MAX, Math.round(num('slot'))));
    a.guns = intArray('guns').map((g) => (g >= 1 && g <= GUN_COUNT ? g : 0)) as [number, number, number, number];
    a.mags = intArray('mags').map((m) => Math.max(0, Math.min(255, Math.round(m)))) as [number, number, number, number];
    a.hasBag = bool('hasBag');
    a.reserveLight = Math.max(0, Math.round(num('reserveLight')));
    a.reserveHeavy = Math.max(0, Math.round(num('reserveHeavy')));
    a.reserveShells = Math.max(0, Math.round(num('reserveShells')));
    a.stim = Math.max(0, Math.round(num('stim')));
    a.medkits = Math.max(0, Math.round(num('medkits')));
    a.regen = Math.max(0, Math.round(num('regen')));
    a.reloadUntil = num('reloadUntil');
    a.reloadSlot = Math.max(0, Math.round(num('reloadSlot')));
    a.healType = Math.max(0, Math.min(3, Math.round(num('healType'))));
    a.healUntil = num('healUntil');
    a.regenUntil = num('regenUntil');
    a.slowUntil = num('slowUntil');
    a.kx = num('kx');
    a.ky = num('ky');
    a.clock = num('clock');
    a.nextAttackAt = num('nextAttackAt');
    a.nextGunAttackAt = intArray('nextGunAttackAt').map((n) => (n > 0 ? n : 0)) as number[];
    a.ackSeq = 0;
    a.lastSeq = 0;
    a.allowance = 2;
    a.cmds = [];
    a.msgCount = 0;
    a.inputMx = 0;
    a.inputMy = 0;
    a.inputHeld = 0;
    a.vehThrottle = 0;
    a.vehSteer = 0;
    a.cKills = Math.max(0, Math.round(num('cKills')));
    a.cDeaths = Math.max(0, Math.round(num('cDeaths')));
    a.cWins = Math.max(0, Math.round(num('cWins')));
    a.cMatches = Math.max(0, Math.round(num('cMatches')));
    a.sKills = Math.max(0, Math.round(num('sKills')));
    a.sDeaths = Math.max(0, Math.round(num('sDeaths')));
    a.sWins = Math.max(0, Math.round(num('sWins')));
    a.sMatches = Math.max(0, Math.round(num('sMatches')));
    a.lastToastAt = -1e9;
    a.spectateId = Math.max(0, Math.round(num('spectateId')));
    a.detachedUntil = 0;
    a.stamina = clamp(num('stamina', STAMINA_MAX), 0, STAMINA_MAX);
    a.exhausted = bool('exhausted');
    a.lastRamAt = num('lastRamAt', -1e9);
    a.lastRamBy = Math.max(0, Math.round(num('lastRamBy')));
    a.lastHeardAt = Date.now();
    a.errorStreak = 0;
    return a;
  }

  private hydrateCheckpoint(cp: CheckpointData): boolean {
    try {
      this.actors.clear();
      this.byWs.clear();
      this.loot.clear();
      this.vehicles.clear();
      this.projectiles = [];
      this.time = Number(cp.time) || 0;
      this.tickCount = Number(cp.tickCount) || 0;
      this.matchStartedAt = Number(cp.matchStartedAt) || 0;
      this.matchCount = Number(cp.matchCount) || 0;
      this.matchActors = Number(cp.matchActors) || 0;
      this.nextActorId = Number(cp.nextActorId) || 1;
      this.nextLootId = Number(cp.nextLootId) || 1;
      this.nextProjId = Number(cp.nextProjId) || 1;
      this.matchPhase = MP_PLAYING;
      this.phaseEndsAt = 1e15;
      this.zone = {
        phase: Math.max(0, Math.min(ZONE_PHASES.length - 1, Math.round(Number(cp.zone.phase) || 0))),
        shrinking: cp.zone.shrinking === true,
        done: cp.zone.done === true,
        modeEndsAt: Number(cp.zone.modeEndsAt) || 0,
        shrinkStart: Number(cp.zone.shrinkStart) || 0,
        cx: Number(cp.zone.cx) || WORLD_W / 2,
        cy: Number(cp.zone.cy) || WORLD_H / 2,
        cr: Number(cp.zone.cr) || ZONE_START_R,
        tx: Number(cp.zone.tx) || WORLD_W / 2,
        ty: Number(cp.zone.ty) || WORLD_H / 2,
        tr: Number(cp.zone.tr) || ZONE_START_R,
      };
      if (this.zone.shrinking) {
        this.zone.modeEndsAt = this.zone.shrinkStart
          + zoneShrinkDurationMs(this.zone.cx, this.zone.cy, this.zone.cr, this.zone.tx, this.zone.ty, this.zone.tr);
      }
      for (const raw of cp.loot) {
        const l = raw as unknown as Record<string, unknown>;
        const id = Number(l.id), kind = Number(l.kind);
        if (!Number.isInteger(id) || id < 1 || id > 65535 || !Number.isFinite(kind)) continue;
        const qty = Number(l.qty), x = Number(l.x), y = Number(l.y), ang = Number(l.ang);
        this.loot.set(id, {
          id, kind: Math.round(kind), x: clamp(Number.isFinite(x) ? x : 0, 0, WORLD_W),
          y: clamp(Number.isFinite(y) ? y : 0, 0, WORLD_H),
          qty: clamp(Number.isFinite(qty) ? Math.round(qty) : 0, 0, 255),
          ang: Number.isFinite(ang) ? ang : 0,
        });
      }
      for (const raw of cp.vehicles) {
        const v = raw as unknown as Record<string, unknown>;
        const id = Number(v.id);
        if (!Number.isInteger(id) || id < 1 || id > 65535) continue;
        this.vehicles.set(id, {
          id, type: Math.max(0, Math.min(VEHICLES.length - 1, Math.round(Number(v.type) || 0))),
          x: clamp(Number(v.x) || 0, 0, WORLD_W), y: clamp(Number(v.y) || 0, 0, WORLD_H),
          ang: Number(v.ang) || 0, speed: Number(v.speed) || 0,
          driverId: Math.max(0, Math.round(Number(v.driverId) || 0)),
        });
      }
      for (const raw of cp.projectiles) {
        const p = raw as unknown as Record<string, unknown>;
        const id = Number(p.id);
        if (!Number.isInteger(id) || id < 1 || id > 65535) continue;
        const owner = Math.round(Number(p.owner) || 0), gun = Math.round(Number(p.gun) || 0);
        const x = Number(p.x), y = Number(p.y), dx = Number(p.dx), dy = Number(p.dy);
        if (![x, y, dx, dy].every(Number.isFinite)) continue;
        this.projectiles.push({
          id, owner, gun, x, y, dx, dy, speed: Number(p.speed) || 0, dmg: Number(p.dmg) || 0,
          knock: Number(p.knock) || 0, rangeLeft: Math.max(0, Number(p.rangeLeft) || 0),
        });
      }
      for (const raw of cp.actors) {
        const a = this.restoreActor(raw as unknown as Record<string, unknown>);
        if (!a) continue;
        if (this.actors.has(a.id)) continue;
        this.actors.set(a.id, a);
      }
      if (this.actors.size === 0) return false;
      this.skipVotes = new Set((cp.skipVotes ?? []).map(Number).filter((id) => Number.isInteger(id)));
      this.abandonedTokens = new Set((cp.abandonedTokens ?? []).filter((t): t is string => typeof t === 'string'));
      this.lobbyHeld = false;
      this.updateZoneView();
      return true;
    } catch {
      return false;
    }
  }

  // ---------- HTTP entry ----------

  async fetch(request: Request): Promise<Response> {
    this.ensureRestored();
    const url = new URL(request.url);
    if (url.pathname === '/status') {
      const rq = (url.searchParams.get('room') ?? '').toLowerCase();
      if (rq) { this.room = resolveRoomName(rq); this.store.setRoom(this.room); }
      const now = Date.now();
      // A running loop whose timer went quiet for >3 s (event-loop hiccup, lost timer) gets
      // restarted instead of staying dead until the room is evicted.
      const staleLoop = this.running && this.lastLoopAt > 0 && now - this.lastLoopAt > 3000;
      if (staleLoop) { this.stopLoop(); this.startLoop(); }
      // Health reflects currently failing state, not recovered one-off errors (those stay visible
      // in lastErrorAt/lastErrorMessage and the counters below).
      const reasons: string[] = [];
      if (staleLoop) reasons.push('loop_stalled');
      if (this.consecutiveTickErrors >= 3) reasons.push('tick_failing');
      if (this.store.failing || this.pendingCareerSaves() > 0) reasons.push('storage_failing');
      const ok = reasons.length === 0;
      return Response.json(
        {
          ok, degraded: !ok, degradedReasons: reasons, room: this.room, online: this.countHumans(), capacity: MAX_PLAYERS,
          tickHz: TICK_HZ, running: this.running, consecutiveTickErrors: this.consecutiveTickErrors,
          tickResets: this.tickResets, tickCostMs: Math.round(this.tickCostMs * 100) / 100,
          phase: this.matchPhase,
          lobbyInMs: this.matchPhase === MP_LOBBY ? Math.max(0, Math.round(this.phaseEndsAt - this.time)) : 0,
          dropWindowOpen: this.matchPhase === MP_PLAYING && this.time - this.matchStartedAt < DROP_WINDOW_MS,
          legend: this.getLegend(),
          uptimeMs: now - this.startedAt,
          matches: this.matchCount,
          reconnecting: this.countHumansPresent() - this.countHumans(),
          tickErrors: this.tickErrors,
          botErrors: this.botErrors,
          actorErrors: this.actorErrors,
          storageErrors: this.store.errors,
          pendingCareerSaves: this.pendingCareerSaves(),
          badFrames: this.badFrames,
          lastErrorAt: this.lastErrorAt > 0 ? this.lastErrorAt : null,
          lastErrorMessage: this.lastErrorMessage || null,
          lastStorageErrorAt: this.store.lastErrorAt > 0 ? this.store.lastErrorAt : null,
          lastLoopAgeMs: this.lastLoopAt > 0 ? now - this.lastLoopAt : null,
          net: {
            bytes: this.netStats.bytes, frames: this.netStats.frames,
            snapBytes: this.netStats.snapBytes, snapFrames: this.netStats.snapFrames,
            maxSnapBytes: this.netStats.maxSnapBytes,
          },
        },
        { headers: { 'cache-control': 'no-store' } },
      );
    }

    if (url.pathname !== '/ws') return new Response('Not found', { status: 404 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('Expected Upgrade: websocket', { status: 426 });
    }
    // Capacity is enforced on hello with close code 4001 (a browser cannot read an HTTP error
    // body on a failed WebSocket upgrade, so accepting and closing cleanly keeps the full-room
    // backoff UI working instead of surfacing every rejection as a generic 1006 retry loop).
    // Accepted-but-not-hello'd sockets: expire stale ones and evict the oldest rather than
    // rejecting new players (otherwise a few silent sockets lock the whole room).
    const now = Date.now();
    const pending: { ws: WebSocket; at: number }[] = [];
    for (const sock of this.ctx.getWebSockets()) {
      const att = sock.deserializeAttachment() as SocketAttachment | null;
      if (att && typeof att.id === 'number') continue;
      const at = typeof att?.pendingAt === 'number' ? att.pendingAt : 0;
      if (at > 0 && now - at > PENDING_TTL_MS) {
        try { sock.close(1008, 'Hello timeout'); } catch { /* closed */ }
        continue;
      }
      pending.push({ ws: sock, at });
    }
    const queued = pending.toSorted((x, y) => x.at - y.at);
    while (queued.length >= MAX_PENDING_SOCKETS) {
      const oldest = queued.shift();
      if (oldest) { try { oldest.ws.close(1008, 'Replaced by a new connection'); } catch { /* closed */ } }
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    try { pair[1].serializeAttachment({ pendingAt: now } satisfies SocketAttachment); } catch { /* ignore */ }
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  // ---------- WebSocket handlers (Hibernation API) ----------

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    this.ensureRestored();
    if (typeof message === 'string') {
      if (message.length > MAX_TEXT_CHARS) { this.closeBadFrame(ws); return; }
      // Charge long text by size so oversized messages cannot burn server CPU for one token.
      if (!this.spendBudget(ws, 1 + Math.floor(message.length / 256))) { this.closeSlow(ws); return; }
      this.handleText(ws, message);
      return;
    }
    const u8 = ArrayBuffer.isView(message)
      ? new Uint8Array(message.buffer, message.byteOffset, message.byteLength)
      : new Uint8Array(message);
    const maxCmdFrame = MAX_CMD_FRAME_BYTES;
    if (u8.length === 0 || u8.length > maxCmdFrame) {
      this.closeSlow(ws);
      return;
    }
    const type = u8[0];
    if (type === MSG_PING) {
      if (!this.spendBudget(ws, 1)) { this.closeSlow(ws); return; }
      if (u8.length !== PING_BYTES) return; // reject malformed pings (never echo them)
      const a = this.actorFor(ws);
      if (a) a.lastHeardAt = Date.now();
      const out = new Uint8Array(PING_BYTES);
      out[0] = MSG_PONG;
      out.set(u8.subarray(1, PING_BYTES), 1);
      try { ws.send(out); } catch { /* closed */ }
      return;
    }
    if (type !== MSG_CMD) {
      if (this.spendBudget(ws, 1)) this.closeBadFrame(ws);
      else this.closeSlow(ws);
      return;
    }
    const a = this.actorFor(ws);
    const decState = this.cmdDecode.get(ws) ?? { fields: null as CmdFields | null };
    const decoded = decodeCmdFrame(u8, a ? a.lastSeq : 0, decState.fields);
    if (!decoded) {
      // Malformed command frame: pay for it and close instead of dropping it for free.
      if (this.spendBudget(ws, 1)) this.closeBadFrame(ws);
      return;
    }
    const records = decoded.cmds.length;
    // Every command record costs a token: batched frames get the same budget as single ones.
    if (!this.spendBudget(ws, records)) { this.closeSlow(ws); return; }
    if (!a) return;
    a.lastHeardAt = Date.now();
    decState.fields = decoded.fields;
    this.cmdDecode.set(ws, decState);
    a.msgCount++;
    if (a.msgCount > 160) return;
    if (!this.cmdFirstFrame.has(ws)) {
      // A fresh socket may resume with any sequence base (page reload / reconnect); accept it
      // once, then enforce monotonic sequence numbers on that socket.
      this.cmdFirstFrame.add(ws);
      a.lastSeq = (decoded.cmds[0]!.seq - 1) & 0xffff;
    }
    for (const cmd of decoded.cmds) {
      if (!seqAfter(cmd.seq, a.lastSeq)) continue;
      a.lastSeq = cmd.seq;
      const pressed = {
        seq: cmd.seq,
        mx: clamp(cmd.mx, -127, 127),
        my: clamp(cmd.my, -127, 127),
        aim: cmd.aim & 0xffff,
        buttons: cmd.buttons & BTN_MASK,
        slot: cmd.slot <= GUN_SLOTS_MAX ? cmd.slot : 0,
        arg: cmd.arg,
      };
      if (a.cmds.length >= MAX_CMD_QUEUE) {
        // Queue full (stall / cold-start burst): fold this command's edge actions into the
        // newest queued one instead of dropping a heal / reload / vehicle press on the floor.
        this.foldEdges(a.cmds[a.cmds.length - 1], pressed.buttons, pressed.arg);
        continue;
      }
      a.cmds.push(pressed);
    }
  }

  /** Fold one-shot button edges (and the newest heal item) into an existing queued command. */
  private foldEdges(dst: { buttons: number; arg: number }, buttons: number, arg: number): void {
    const edge = buttons & (BTN_INTERACT | BTN_RELOAD | BTN_HEAL | BTN_VEHICLE | BTN_DROP);
    if (!edge) return;
    if ((edge & BTN_HEAL) && !(dst.buttons & BTN_HEAL)) dst.arg = arg;
    dst.buttons |= edge;
  }

  /** Per-socket token bucket: SOCKET_BUDGET_PER_S records/frames per second, burst SOCKET_BUDGET_BURST. */
  private spendBudget(ws: WebSocket, cost: number): boolean {
    const now = Date.now();
    let b = this.socketBudget.get(ws);
    if (!b) { b = { tokens: SOCKET_BUDGET_BURST, at: now }; this.socketBudget.set(ws, b); }
    b.tokens = Math.min(SOCKET_BUDGET_BURST, b.tokens + ((now - b.at) * SOCKET_BUDGET_PER_S) / 1000);
    b.at = now;
    if (b.tokens < cost) return false;
    b.tokens -= cost;
    return true;
  }

  private closeSlow(ws: WebSocket): void {
    try { ws.close(1008, 'Rate limit'); } catch { /* closed */ }
  }

  private closeBadFrame(ws: WebSocket): void {
    try { ws.close(1008, 'Bad frame'); } catch { /* closed */ }
  }

  webSocketClose(ws: WebSocket, code: number, reason: string, _wasClean: boolean): void {
    this.ensureRestored();
    this.handleSocketGone(ws);
    // 1005/1006/1015 etc. are reserved and cannot be sent back; reply with a legal code.
    try { ws.close(replyCloseCode(code), reason); } catch { /* already closed */ }
  }

  webSocketError(ws: WebSocket, _error: unknown): void {
    this.ensureRestored();
    this.handleSocketGone(ws);
  }

  /**
   * A socket dropped. Mid-match humans with a token get a short grace window: their character
   * stays in the world (vulnerable) and a reconnect with the same token rebinds to it.
   */
  private handleSocketGone(ws: WebSocket): void {
    const a = this.actorFor(ws);
    if (!a) return;
    this.byWs.delete(ws);
    if (a.ws !== ws) return; // stale close/error for a socket that was already replaced
    this.disconnectActor(a, 1000, '');
  }

  /** Detach (grace window) or remove a human whose socket died or went silent. */
  private disconnectActor(a: Actor, closeCode: number, reason: string): void {
    const ws = a.ws;
    if (!ws) return;
    this.byWs.delete(ws);
    try { ws.close(closeCode, reason); } catch { /* already closed */ }
    if (this.shouldHoldForReconnect(a)) {
      a.ws = null;
      a.detachedUntil = this.time + RECONNECT_GRACE_MS;
      a.cmds.length = 0;
      a.msgCount = 0;
      a.inputMx = 0; a.inputMy = 0; a.inputHeld = 0; a.vehThrottle = 0; a.vehSteer = 0;
      this.broadcastSkipState();
      return;
    }
    this.removeHuman(a);
  }

  private shouldHoldForReconnect(a: Actor): boolean {
    return a.brain === null && !!a.token && a.inMatch && this.matchPhase === MP_PLAYING &&
      (a.state === ST_ACTIVE || a.state === ST_DROPPING);
  }

  // ---------- Connection lifecycle ----------

  private bindRestoredSockets(): void {
    const now = Date.now();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att || typeof att.id !== 'number') continue;
      let a = this.actors.get(att.id);
      if (!a) {
        // A socket that was not part of the checkpoint (rare): keep it as a spectator/queued human.
        a = this.createActor(ws, att.id, att.name || `Foe${att.id}`, att.token ?? null, null, sanitizeSkin(att.skin), att.admin === true, att.team ?? '', att.wait === true);
        a.invulnerable = a.admin && att.invuln === true;
        this.actors.set(a.id, a);
        this.queueForNextMatch(a);
      } else {
        if (a.brain !== null) continue;
        a.ws = ws;
        a.admin = att.admin === true;
        a.invulnerable = a.admin && att.invuln === true;
        a.skin = sanitizeSkin(att.skin);
      }
      a.lastHeardAt = now;
      this.byWs.set(ws, a);
      this.saveAttachment(a, ws);
    }
  }

  private ensureRestored(): void {
    if (this.restored) return;
    this.restored = true;
    // Prefer the live-match checkpoint: deploy/eviction restores the match and rebinds tokens.
    const checkpoint = this.loadCheckpoint();
    if (checkpoint && this.hydrateCheckpoint(checkpoint)) {
      this.bindRestoredSockets();
      let humans = 0;
      for (const a of this.actors.values()) {
        if (a.brain !== null) continue;
        humans++;
        if (!a.ws) a.detachedUntil = this.time + RECONNECT_GRACE_MS;
      }
      if (humans > 0) {
        this.startLoop();
        return;
      }
    }
    // After eviction, hibernated sockets survive with their attachments; rebuild their actors.
    this.actors.clear();
    this.byWs.clear();
    this.actorSlot.clear();
    this.slotActor.fill(null);
    let added = false;
    const restoredChoices: { a: Actor; ws: WebSocket }[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as SocketAttachment | null;
      if (!att || typeof att.id !== 'number') continue;
      if (this.actors.has(att.id)) continue;
      const a = this.createActor(ws, att.id, att.name || `Foe${att.id}`, att.token ?? null, null, sanitizeSkin(att.skin), att.admin === true, att.team ?? '', att.wait === true);
      a.invulnerable = a.admin && att.invuln === true;
      this.actors.set(a.id, a);
      this.byWs.set(ws, a);
      restoredChoices.push({ a, ws });
      added = true;
    }
    if (added) {
      // No live checkpoint: restart from a fresh lobby so restored players get the countdown
      // and can pick a drop spot instead of an instant random match.
      this.resetToFreshLobby();
      for (const { a, ws } of restoredChoices) {
        const att = ws.deserializeAttachment() as SocketAttachment | null;
        if (att?.hasDrop && typeof att.dropX === 'number' && typeof att.dropY === 'number') {
          a.hasDropChoice = true;
          a.dropChoiceX = att.dropX;
          a.dropChoiceY = att.dropY;
        }
      }
      // A restored solo waiter parks again without restarting the 20 Hz loop.
      if (this.soloWaitingForPlayers()) this.parked = true;
      else this.startLoop();
    } else if (checkpoint) {
      // Invalid/empty checkpoint with no sockets: clear it so stale state cannot linger.
      this.matchPhase = MP_LOBBY;
      this.clearCheckpoint();
    }
  }

  private actorFor(ws: WebSocket): Actor | null {
    const cached = this.byWs.get(ws);
    if (cached && this.actors.get(cached.id) === cached) return cached;
    const att = ws.deserializeAttachment() as SocketAttachment | null;
    if (att && typeof att.id === 'number') {
      const a = this.actors.get(att.id);
      if (a) { this.byWs.set(ws, a); return a; }
    }
    return null;
  }

  /** Humans connected right now (used for capacity and the public "online" count). */
  private countHumans(): number {
    let n = 0;
    for (const a of this.actors.values()) if (a.ws) n++;
    return n;
  }

  /** Humans still in the room, including disconnected ones inside their reconnect grace. */
  private countHumansPresent(): number {
    let n = 0;
    for (const a of this.actors.values()) if (a.brain === null) n++;
    return n;
  }

  private allocActorId(): number {
    // 14-bit ids keep full player records compact; wire slots are allocated separately (0..63).
    for (let i = 0; i < 16383; i++) {
      const id = this.nextActorId;
      this.nextActorId = this.nextActorId >= 16383 ? 1 : this.nextActorId + 1;
      if (!this.actors.has(id)) return id;
    }
    return 1;
  }

  private allocSlot(id: number): number {
    for (let i = 0; i < this.slotActor.length; i++) {
      if (this.slotActor[i] === null) {
        this.slotActor[i] = id;
        this.actorSlot.set(id, i);
        return i;
      }
    }
    this.actorSlot.set(id, 0);
    return 0;
  }

  private releaseSlot(id: number): void {
    const slot = this.actorSlot.get(id);
    if (slot === undefined) return;
    this.actorSlot.delete(id);
    if (this.slotActor[slot] === id) this.slotActor[slot] = null;
  }

  private slotOf(id: number): number {
    return this.actorSlot.get(id) ?? 0;
  }

  private createActor(
    ws: WebSocket | null, id: number, name: string, token: string | null, brain: BotBrain | null,
    skin: Skin = DEFAULT_SKIN, admin = false, team = '', waitForPlayers = false,
  ): Actor {
    this.allocSlot(id);
    const a: Actor = {
      id, name, team, token, ws, brain, skin, admin, invulnerable: false, waitForPlayers, vehicleId: 0,
      state: ST_QUEUED, stateSince: 0, x: WORLD_W / 2, y: WORLD_H / 2, dir: 0,
      hp: MAX_HP, armor: 0, dropUntil: 0, dropChoiceX: 0, dropChoiceY: 0, hasDropChoice: false, inMatch: false, kills: 0,
      lastDamageAt: -1e9, dealt: 0, placement: 0, diedAt: 0,
      slot: 0, guns: [0, 0, 0, 0], mags: [0, 0, 0, 0], hasBag: false, reserveLight: 0, reserveHeavy: 0, reserveShells: 0, stim: 0, medkits: 0, regen: 0,
      reloadUntil: 0, reloadSlot: 0, healType: 0, healUntil: 0, regenUntil: 0, slowUntil: 0, kx: 0, ky: 0,
      clock: 0, nextAttackAt: 0, nextGunAttackAt: [0, 0, 0, 0], ackSeq: 0, lastSeq: 0, allowance: 2, cmds: [], msgCount: 0,
      inputMx: 0, inputMy: 0, inputHeld: 0, vehThrottle: 0, vehSteer: 0,
      cKills: 0, cDeaths: 0, cWins: 0, cMatches: 0,
      sKills: 0, sDeaths: 0, sWins: 0, sMatches: 0,
      lastToastAt: -1e9, spectateId: 0, detachedUntil: 0, errorStreak: 0, lastHeardAt: Date.now(),
      stamina: STAMINA_MAX, exhausted: false, lastRamAt: -1e9, lastRamBy: 0,
    };
    if (ws && token) {
      const row = this.loadCareer(token);
      if (row) {
        a.cKills = row.kills;
        a.cDeaths = row.deaths;
        a.cWins = row.wins;
        a.cMatches = row.matches;
        a.sKills = row.kills;
        a.sDeaths = row.deaths;
        a.sWins = row.wins;
        a.sMatches = row.matches;
      }
      // No row yet: saveCareer() inserts on the first real stat change, so bare hellos and
      // connection churn never write to SQLite.
    }
    return a;
  }

  private handleText(ws: WebSocket, raw: string): void {
    try {
      this.handleTextUnsafe(ws, raw);
    } catch {
      // Malformed client data must never escape into the runtime (e.g. hostile JSON getters).
      this.badFrames++;
    }
  }

  private handleTextUnsafe(ws: WebSocket, raw: string): void {
    let msg: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      msg = parsed as Record<string, unknown>;
    } catch {
      return;
    }
    this.forceSnap = true;
    if (msg.t === 'hello') {
      if (this.actorFor(ws)) return;
      // Version 1 predates the handshake (missing v is treated as 1); any explicit mismatch is rejected.
      if (typeof msg.v === 'number' && msg.v !== PROTOCOL_VERSION) {
        try { ws.close(CLOSE_VERSION_MISMATCH, 'Update available'); } catch { /* closed */ }
        return;
      }
      const token = typeof msg.token === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(msg.token) ? msg.token : null;
      const skin = sanitizeSkin(msg.skin);
      const admin = this.isAdminKey(msg.admin);
      const team = sanitizeTeamTag(msg.team);
      const wait = msg.wait === true;
      // Team membership is immutable for an actor's lifetime (no tag switching via reconnect or a
      // second tab), and a tag only seats MAX_TEAM_SIZE humans so a full lobby cannot all win as one team.
      const firstTeamSeat = team !== '' && this.teamSize(team) < MAX_TEAM_SIZE;
      // Reconnect inside the grace window, or a second tab with the same token: rebind the
      // existing character to this socket, closing any previous socket cleanly.
      const existing = token
        ? [...this.actors.values()].find((p) => p.brain === null && p.token === token && (p.ws !== null || p.detachedUntil > 0))
        : undefined;
      if (existing) {
        existing.skin = skin;
        existing.admin = admin;
        if (!admin) existing.invulnerable = false;
        existing.waitForPlayers = wait;
        this.attachSocket(existing, ws);
        this.sendWelcome(existing);
        this.broadcast({ t: 'pj', id: existing.id, name: existing.name, team: existing.team, skin: existing.skin }, existing.id);
        this.broadcastSkipState();
        this.wakeLoop();
        return;
      }
      if (this.countHumansPresent() >= MAX_PLAYERS) {
        try { ws.close(4001, 'Room full'); } catch { /* closed */ }
        return;
      }
      const id = this.allocActorId();
      const taken = new Set<string>();
      for (const q of this.actors.values()) taken.add(q.name.toLowerCase());
      const baseName = sanitizeName(msg.name);
      const name = baseName ? uniqueName(baseName, taken) : `Foe${id}`;
      const otherHumans = this.countHumansPresent();
      const a = this.createActor(ws, id, name, token, null, skin, admin, firstTeamSeat ? team : '', wait);
      this.actors.set(id, a);
      this.byWs.set(ws, a);
      this.saveAttachment(a, ws);

      if (otherHumans === 0) {
        // First human in the room: start from a clean slate.
        this.resetToFreshLobby();
      } else if (this.matchPhase === MP_PLAYING) {
        const elapsed = this.time - this.matchStartedAt;
        // Leaving a live match on purpose (grace expiry) forfeits a fresh drop with that token.
        if (elapsed < DROP_WINDOW_MS && !(token && this.abandonedTokens.has(token))) {
          a.state = ST_CHOOSING;
          a.stateSince = this.time;
          a.x = this.zoneView.cx;
          a.y = this.zoneView.cy;
        } else {
          this.queueForNextMatch(a);
        }
      } else {
        this.queueForNextMatch(a);
      }

      this.sendWelcome(a);
      this.broadcast({ t: 'pj', id: a.id, name: a.name, team: a.team, skin: a.skin }, a.id);
      if (this.matchPhase === MP_PLAYING) this.broadcastSkipState();
      this.wakeLoop();
      return;
    }
    const a = this.actorFor(ws);
    if (!a) return;
    a.lastHeardAt = Date.now();
    if (msg.t === 'admin') {
      if (typeof msg.key !== 'string' || msg.key === '') {
        // Explicit Turn off: never counted as a failed key attempt.
        a.admin = false;
        a.invulnerable = false;
        this.saveAttachment(a, ws);
        this.send(a, { t: 'admin', on: false, ok: true, invuln: false });
        return;
      }
      if (this.isAdminKey(msg.key)) {
        this.adminFailures.delete(ws);
        a.admin = true;
        this.saveAttachment(a, ws);
        this.send(a, { t: 'admin', on: true, ok: true, invuln: a.invulnerable });
        return;
      }
      const fails = (this.adminFailures.get(ws) ?? 0) + 1;
      this.adminFailures.set(ws, fails);
      a.admin = false;
      a.invulnerable = false;
      this.saveAttachment(a, ws);
      this.send(a, { t: 'admin', on: false, ok: false, invuln: false });
      if (fails >= 3) this.closeBadFrame(ws);
      return;
    }
    if (msg.t === 'invuln') {
      const on = msg.on === true;
      if (!a.admin) {
        a.invulnerable = false;
        this.send(a, { t: 'invuln', on: false, ok: false });
        return;
      }
      a.invulnerable = on;
      this.saveAttachment(a, ws);
      this.send(a, { t: 'invuln', on, ok: true });
      return;
    }
    if (msg.t === 'tool') {
      if (!a.admin) return;
      if (msg.act === 'refill' || msg.act === 'kit') {
        if (a.state !== ST_ACTIVE) return;
        this.adminRefill(a, msg.act === 'kit');
        this.sendToast(a, msg.act === 'kit' ? 'Test kit granted' : 'Refilled');
      } else if (msg.act === 'tp') {
        if (a.state !== ST_ACTIVE) return;
        if (typeof msg.x !== 'number' || typeof msg.y !== 'number' || !Number.isFinite(msg.x) || !Number.isFinite(msg.y)) return;
        const spot = findFreeSpot(this.map, clamp(msg.x, 30, WORLD_W - 30), clamp(msg.y, 30, WORLD_H - 30), PLAYER_R);
        if (a.vehicleId) this.exitVehicle(a);
        a.x = spot.x;
        a.y = spot.y;
        a.kx = 0;
        a.ky = 0;
        this.sendToast(a, 'Teleported');
      } else if (msg.act === 'storm') {
        if (this.matchPhase !== MP_PLAYING || this.zone.done) return;
        this.zone.modeEndsAt = this.time;
        this.sendToast(a, 'Storm advanced');
      }
      return;
    }
    if (msg.t === 'wait') {
      const on = msg.on === true;
      if (a.waitForPlayers !== on) {
        a.waitForPlayers = on;
        this.saveAttachment(a, ws);
        if (!on) this.resumeIfParked();
      }
      return;
    }
    if (msg.t === 'drop') {
      if (typeof msg.x !== 'number' || typeof msg.y !== 'number' || !Number.isFinite(msg.x) || !Number.isFinite(msg.y)) return;
      this.handleDropRequest(a, clamp(msg.x, 30, WORLD_W - 30), clamp(msg.y, 30, WORLD_H - 30));
      return;
    }
    if (msg.t === 'skip') {
      this.handleSkipVote(a);
    }
    if (msg.t === 'leave') {
      this.handleLeave(a);
    }
  }

  /** Player pressed Escape: if alive in a live match, suicide immediately, then leave the room. */
  private handleLeave(a: Actor): void {
    if (a.brain !== null) return;
    const ws = a.ws;
    if (this.matchPhase === MP_PLAYING && (a.state === ST_ACTIVE || a.state === ST_DROPPING)) {
      this.killActor(a, null, 0);
    }
    this.removeHuman(a);
    try { ws?.close(1000, 'Left'); } catch { /* closed */ }
  }

  private saveAttachment(a: Actor, ws: WebSocket): void {
    try {
      ws.serializeAttachment({
        id: a.id, name: a.name, token: a.token, skin: a.skin, admin: a.admin, invuln: a.invulnerable,
        team: a.team, wait: a.waitForPlayers,
        ...(a.hasDropChoice ? { dropX: a.dropChoiceX, dropY: a.dropChoiceY, hasDrop: true } : {}),
      } satisfies SocketAttachment);
    } catch { /* ignore */ }
  }

  /** Bind a (new or replacement) socket to an existing human actor and reset its input timeline. */
  private attachSocket(a: Actor, ws: WebSocket): void {
    if (a.ws && a.ws !== ws) {
      this.byWs.delete(a.ws);
      try { a.ws.close(4003, 'Session replaced'); } catch { /* closed */ }
    }
    a.ws = ws;
    a.detachedUntil = 0;
    a.lastHeardAt = Date.now();
    a.lastSeq = 0;
    a.ackSeq = 0;
    // The command clock and attack cooldown are server-owned: keep them across reconnects.
    a.allowance = 2;
    a.cmds.length = 0;
    a.msgCount = 0;
    this.byWs.set(ws, a);
    this.saveAttachment(a, ws);
  }

  private sendWelcome(a: Actor): void {
    const roster: RosterEntry[] = [];
    for (const p of this.actors.values()) roster.push({ id: p.id, name: p.name, team: p.team, skin: p.skin });
    this.send(a, {
      t: 'welcome', v: PROTOCOL_VERSION, id: a.id, room: this.room, capacity: MAX_PLAYERS, tickHz: TICK_HZ, roster,
      career: { kills: a.cKills, deaths: a.cDeaths, wins: a.cWins, matches: a.cMatches }, admin: a.admin,
      invuln: a.admin && a.invulnerable,
    });
    sendLeaderboardTo(a, this.actors, this.matchPhase, this.netStats);
  }

  private queueForNextMatch(a: Actor): void {
    if (a.vehicleId) this.exitVehicle(a);
    a.state = ST_QUEUED;
    a.stateSince = this.time;
    a.inMatch = false;
    a.healType = 0;
    a.healUntil = 0;
    a.regenUntil = 0;
    a.reloadUntil = 0;
    a.kx = 0;
    a.ky = 0;
    a.stamina = STAMINA_MAX;
    a.exhausted = false;
    a.cmds.length = 0;
    a.inputMx = 0; a.inputMy = 0; a.inputHeld = 0; a.vehThrottle = 0; a.vehSteer = 0;
  }

  private removeHuman(a: Actor): void {
    if (this.actors.get(a.id) !== a) return;
    if (a.vehicleId) this.exitVehicle(a);
    this.actors.delete(a.id);
    this.releaseSlot(a.id);
    if (a.ws) this.byWs.delete(a.ws);
    if (a.inMatch) {
      a.inMatch = false;
      // Leaving after dying already recorded the death; leaving while still alive counts as an
      // abandoned death (no plug-pulling to dodge a loss). Any participant removed mid-match
      // (including a dead player reconnecting) forfeits a fresh drop with the same token.
      const abandoned = this.matchPhase === MP_PLAYING && (a.state === ST_ACTIVE || a.state === ST_DROPPING);
      a.cMatches++;
      if (abandoned) a.cDeaths++;
      if (this.matchPhase === MP_PLAYING && a.token) this.abandonedTokens.add(a.token);
    }
    this.saveCareer(a);
    this.broadcast({ t: 'pl', id: a.id });
    if (this.matchPhase === MP_PLAYING) this.broadcastSkipState();
    if (this.countHumansPresent() === 0) {
      // Room is empty: drop bots and dynamic entities now instead of holding them in memory
      // until the next visitor arrives (the next hello also resets to a fresh lobby).
      this.clearCheckpoint();
      this.clearWorld();
      this.parked = false;
      this.stopLoop();
    }
  }

  private removeAllBots(): void {
    for (const a of [...this.actors.values()]) {
      if (a.brain !== null) {
        this.actors.delete(a.id);
        this.releaseSlot(a.id);
        this.broadcast({ t: 'pl', id: a.id });
      }
    }
  }

  /** Remove disconnected humans whose reconnect grace has run out. */
  private expireDetachedHumans(): void {
    for (const a of [...this.actors.values()]) {
      if (a.brain === null && a.ws === null && a.detachedUntil > 0 && this.time >= a.detachedUntil) {
        // An expired grace seat is a real death in a live match (loot drop + kill feed), matching
        // the explicit Escape-leave path instead of silently vanishing.
        if (this.matchPhase === MP_PLAYING && (a.state === ST_ACTIVE || a.state === ST_DROPPING)) {
          this.killActor(a, null, 0);
        }
        this.removeHuman(a);
      }
    }
  }

  // ---------- Match lifecycle ----------

  private clearWorld(): void {
    this.removeAllBots();
    this.loot.clear();
    this.projectiles.length = 0;
    this.vehicles.clear();
    this.skipVotes.clear();
  }

  private resetLoadout(a: Actor): void {
    a.slot = 0;
    a.guns.fill(0);
    a.mags.fill(0);
    a.hasBag = false;
    a.reserveLight = 0; a.reserveHeavy = 0; a.reserveShells = 0;
    a.stim = 0; a.medkits = 0; a.regen = 0;
  }

  private resetHumanForLobby(a: Actor): void {
    this.queueForNextMatch(a);
    a.x = WORLD_W / 2;
    a.y = WORLD_H / 2;
    a.hp = MAX_HP;
    a.armor = 0;
    a.kills = 0;
    this.resetLoadout(a);
    a.slowUntil = 0;
    a.hasDropChoice = false;
    a.dropChoiceX = 0;
    a.dropChoiceY = 0;
    a.spectateId = 0;
  }

  private resetToFreshLobby(): void {
    this.clearCheckpoint();
    this.clearWorld();
    for (const a of this.actors.values()) this.resetHumanForLobby(a);
    this.startLobby(LOBBY_MS);
  }

  private startLobby(countdownMs: number): void {
    this.matchPhase = MP_LOBBY;
    this.lobbyHeld = false;
    this.phaseEndsAt = this.time + countdownMs;
    this.skipVotes.clear();
    this.zone = {
      phase: 0, shrinking: false, done: false, modeEndsAt: 1e15, shrinkStart: 0,
      cx: WORLD_W / 2, cy: WORLD_H / 2, cr: ZONE_START_R, tx: WORLD_W / 2, ty: WORLD_H / 2, tr: ZONE_START_R,
    };
    this.zoneView = {
      phase: 0, shrinking: false, msLeft: 0,
      cx: WORLD_W / 2, cy: WORLD_H / 2, cr: ZONE_START_R, tx: WORLD_W / 2, ty: WORLD_H / 2, tr: ZONE_START_R,
    };
  }

  private startMatch(): void {
    this.matchPhase = MP_PLAYING;
    this.lobbyHeld = false;
    this.matchStartedAt = this.time;
    this.phaseEndsAt = 1e15;
    this.matchCount++;
    this.abandonedTokens.clear();
    this.skipVotes.clear();
    this.winnerId = 0;
    this.winnerName = '';
    this.projectiles.length = 0;
    this.loot.clear();
    this.spawnVehicles();
    this.populateLoot();

    // Zone starts with a slightly randomized center (radius covers the whole island at first).
    const zx = WORLD_W / 2 + randRange(-90, 90);
    const zy = WORLD_H / 2 + randRange(-90, 90);
    this.zone = {
      phase: 0, shrinking: false, done: false, modeEndsAt: this.time + ZONE_PHASES[0].waitMs, shrinkStart: 0,
      cx: zx, cy: zy, cr: ZONE_START_R, tx: zx, ty: zy, tr: ZONE_START_R,
    };
    this.pickZoneTarget(ZONE_PHASES[0].radius);

    let humans = 0;
    for (const a of this.actors.values()) {
      if (a.brain === null) {
        humans++;
        this.enterMatch(a, true);
      }
    }

    // Fill the lobby with bots so a solo player still gets a real battle royale.
    // Top the lobby up to TARGET_ACTORS with bots (capped at BOT_MAX; none once 16+ humans).
    const botCount = clamp(TARGET_ACTORS - humans, 0, BOT_MAX);
    const names = BOT_NAMES.slice();
    shuffle(names);
    const takenNames = new Set<string>();
    for (const q of this.actors.values()) takenNames.add(q.name.toLowerCase());
    // Each bot drops at its own building (shuffled so a 12-bot lobby covers 12 of the 16 buildings).
    const spots = this.map.hotspots.map((_, i) => i);
    shuffle(spots);
    for (let i = 0; i < botCount; i++) {
      const id = this.allocActorId();
      let name = '';
      for (let k = 0; k < names.length; k++) {
        const cand = names[(i + k) % names.length];
        const shown = `${BOT_PREFIX}${cand}`;
        if (!takenNames.has(cand.toLowerCase()) && !takenNames.has(shown.toLowerCase())) { name = cand; break; }
      }
      if (!name) name = uniqueName(names[i % names.length], takenNames);
      const botName = `${BOT_PREFIX}${name}`;
      takenNames.add(botName.toLowerCase());
      const brain = newBotBrain(this.time);
      const bot = this.createActor(null, id, botName, null, brain, DEFAULT_SKIN); // all bots wear Recruit
      this.actors.set(id, bot);
      const h = this.map.hotspots[spots[i % spots.length]];
      this.enterMatch(bot, false, h.x + randRange(-70, 70), h.y + randRange(-70, 70));
      this.broadcast({ t: 'pj', id: bot.id, name: bot.name, team: bot.team, skin: bot.skin });
    }
    this.matchActors = this.countAlive() + 0;
    this.updateZoneView();
    this.broadcastSkipState();
    this.saveCheckpoint();
  }

  /** Pick the next safe square anywhere inside the map bounds, not nested in the current zone. */
  private pickZoneTarget(newR: number): void {
    const z = this.zone;
    const margin = newR + 150;
    z.tx = randRange(margin, WORLD_W - margin);
    z.ty = randRange(margin, WORLD_H - margin);
    z.tr = newR;
  }

  /** Reset an actor for a match and start their parachute drop. */
  private enterMatch(a: Actor, useChoice: boolean, dropAtX?: number, dropAtY?: number): void {
    let dx: number;
    let dy: number;
    if (useChoice && a.hasDropChoice) {
      dx = a.dropChoiceX + randRange(-12, 12);
      dy = a.dropChoiceY + randRange(-12, 12);
    } else if (dropAtX !== undefined && dropAtY !== undefined) {
      dx = dropAtX;
      dy = dropAtY;
    } else {
      // No drop choice: random spot in the middle of the island.
      const ang = Math.random() * Math.PI * 2;
      const rad = Math.sqrt(Math.random()) * 1300;
      dx = WORLD_W / 2 + Math.cos(ang) * rad;
      dy = WORLD_H / 2 + Math.sin(ang) * rad;
    }
    const spot = resolveDropPoint(this.map, dx, dy);
    if (a.vehicleId) this.exitVehicle(a);
    a.state = ST_DROPPING;
    a.stateSince = this.time;
    a.dropUntil = this.time + DROP_MS;
    a.x = spot.x;
    a.y = spot.y;
    a.dir = Math.random() * Math.PI * 2;
    a.hp = MAX_HP;
    a.armor = 0;
    this.resetLoadout(a);
    a.reloadUntil = 0; a.reloadSlot = 0; a.healType = 0; a.healUntil = 0; a.regenUntil = 0;
    a.slowUntil = 0;
    a.kx = 0; a.ky = 0;
    a.stamina = STAMINA_MAX;
    a.exhausted = false;
    a.inputMx = 0; a.inputMy = 0; a.inputHeld = 0; a.vehThrottle = 0; a.vehSteer = 0;
    a.lastRamAt = -1e9; a.lastRamBy = 0;
    a.kills = 0;
    a.lastDamageAt = -1e9;
    a.dealt = 0;
    a.placement = 0;
    a.diedAt = 0;
    a.inMatch = true;
    a.hasDropChoice = false;
    a.cmds.length = 0;
    a.nextAttackAt = 0;
    a.nextGunAttackAt.fill(0);
    a.spectateId = 0;
    if (a.brain) {
      a.brain.mode = BM_IDLE;
      a.brain.enemyId = 0;
      a.brain.targetLoot = 0;
      a.brain.hasGoal = false;
      a.brain.path = [];
      a.brain.pathIdx = 0;
      a.brain.thinkAt = this.time + 250 + Math.random() * 300;
      a.brain.lastEnemyAt = -1e9;
      a.brain.hitById = 0;
      a.brain.hitAt = -1e9;
      a.brain.wantMoveX = 0; a.brain.wantMoveY = 0; a.brain.wantFire = false; a.brain.sprint = false;
      a.brain.trackId = 0; a.brain.trackT.length = 0; a.brain.trackX.length = 0; a.brain.trackY.length = 0;
    }
  }

  private handleDropRequest(a: Actor, x: number, y: number): void {
    if (a.state === ST_QUEUED && this.matchPhase === MP_LOBBY) {
      a.hasDropChoice = true;
      a.dropChoiceX = clamp(x, 30, WORLD_W - 30);
      a.dropChoiceY = clamp(y, 30, WORLD_H - 30);
      if (a.ws) this.saveAttachment(a, a.ws);
      return;
    }
    if (a.state === ST_CHOOSING && this.matchPhase === MP_PLAYING) {
      this.dropInLate(a, x, y);
    }
  }

  private dropInLate(a: Actor, x: number, y: number): void {
    this.matchActors++;
    this.enterMatch(a, false, x + randRange(-14, 14), y + randRange(-14, 14));
    this.sendToast(a, 'Incoming!');
    this.broadcastSkipState();
  }

  private countAlive(): number {
    let n = 0;
    for (const a of this.actors.values()) if (a.state === ST_ACTIVE || a.state === ST_DROPPING) n++;
    return n;
  }

  private teamSize(team: string): number {
    let n = 0;
    for (const a of this.actors.values()) if (a.brain === null && a.team === team) n++;
    return n;
  }

  /** True when both actors carry the same non-empty clan tag. */
  private areTeammates(a: Actor | null | undefined, b: Actor | null | undefined): boolean {
    return !!a && !!b && a.team !== '' && a.team === b.team;
  }

  /** The shared non-empty clan tag when 2+ living actors remain and all share it; otherwise ''. */
  private allAliveTeam(): string {
    let team = '';
    let n = 0;
    for (const a of this.actors.values()) {
      if (a.state !== ST_ACTIVE && a.state !== ST_DROPPING) continue;
      if (n === 0) {
        team = a.team;
        if (team === '') return '';
      } else if (a.team !== team) {
        return '';
      }
      n++;
    }
    return n >= 2 ? team : '';
  }

  private endMatch(): void {
    if (this.matchPhase !== MP_PLAYING) return;
    for (const a of this.actors.values()) if (a.vehicleId) this.exitVehicle(a);
    this.skipVotes.clear();
    const alive: Actor[] = [];
    for (const a of this.actors.values()) {
      if (a.state === ST_ACTIVE || a.state === ST_DROPPING) alive.push(a);
    }
    const winnerTeam = this.allAliveTeam();
    const winners = winnerTeam ? alive : alive.slice(0, 1);
    const winner = winners[0] ?? null;
    const winnerIds = new Set(winners.map((w) => w.id));
    const winKills = winnerTeam ? winners.reduce((n, w) => n + w.kills, 0) : winner ? winner.kills : 0;
    this.matchPhase = MP_ENDED;
    this.phaseEndsAt = this.time + END_MS;
    this.clearCheckpoint();
    this.winnerId = winner ? winner.id : 0;
    this.winnerName = winnerTeam ? `Team ${winnerTeam}` : winner ? winner.name : 'Nobody';
    for (const w of winners) w.placement = 1;
    const actorTotal = Math.max(this.matchActors, this.countAlive() + 0);
    for (const a of this.actors.values()) {
      if (a.brain !== null) continue;
      const played = a.inMatch;
      const isWinner = winnerIds.has(a.id);
      if (a.inMatch) {
        a.inMatch = false;
        a.cMatches++;
        if (isWinner) a.cWins++;
        this.saveCareer(a);
        this.sendCareer(a);
      }
      if (played && a.placement === 0 && a.state !== ST_DEAD) a.placement = actorTotal; // safety net (should not happen)
      if (winner && a.state !== ST_ACTIVE && a.state !== ST_DROPPING) {
        // Point spectators' cameras at the winner for the end screen.
        a.x = winner.x;
        a.y = winner.y;
      }
      const survivedMs = played ? Math.max(0, Math.round((a.diedAt > 0 ? a.diedAt : this.time) - this.matchStartedAt)) : 0;
      this.send(a, {
        t: 'end', wid: this.winnerId, wname: this.winnerName, kills: winKills,
        yourKills: played ? a.kills : 0, placement: played ? a.placement : 0, actors: actorTotal,
        survivedMs, dealt: played ? Math.round(a.dealt) : 0, played,
        win: isWinner, winTeam: winnerTeam || undefined,
      });
    }
    this.broadcastSkipState();
  }

  private backToLobby(): void {
    this.clearCheckpoint();
    this.clearWorld();
    for (const a of this.actors.values()) this.resetHumanForLobby(a);
    this.startLobby(LOBBY_MS);
  }

  // ---------- Loop ----------

  private startLoop(): void {
    if (this.running) return;
    this.running = true;
    this.nextTickAt = Date.now() + TICK_MS;
    this.schedule();
  }

  private stopLoop(): void {
    this.running = false;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Stop the tick loop while a solo human waits for players, letting the Durable Object hibernate. */
  private parkLoop(): void {
    this.stopLoop();
    this.parked = true;
  }

  private resumeIfParked(): void {
    if (!this.parked) return;
    this.parked = false;
    // Hibernation may have lasted long: refresh liveness so the first resume tick does not drop them.
    const now = Date.now();
    for (const a of this.actors.values()) if (a.ws) a.lastHeardAt = now;
    this.startLoop();
  }

  private wakeLoop(): void {
    if (this.parked) this.resumeIfParked();
    else this.startLoop();
  }

  private schedule(): void {
    const delay = Math.max(0, this.nextTickAt - Date.now());
    this.timer = setTimeout(() => this.tick(), delay);
  }

  private recordError(kind: 'tick_error' | 'bot_error' | 'actor_error', err: unknown): void {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 160);
    this.lastErrorAt = Date.now();
    this.lastErrorMessage = `${kind}: ${message}`;
    if (kind === 'tick_error') { this.tickErrors++; this.consecutiveTickErrors++; }
    else if (kind === 'bot_error') { this.botErrors++; }
    else { this.actorErrors++; }
    // Log the first error with a short stack, then at most once per 10 s with a suppressed count
    // so one poisoned tick cannot flood the logs at 20 lines/s.
    const now = Date.now();
    if (now - this.errorLogAt >= 10_000) {
      const suppressed = this.errorLogSuppressed;
      this.errorLogAt = now;
      this.errorLogSuppressed = 0;
      const stack = err instanceof Error && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ').slice(0, 300) : undefined;
      console.error(JSON.stringify({ ev: kind, room: this.room, tick: this.tickCount, phase: this.matchPhase, message, suppressed, stack }));
    } else {
      this.errorLogSuppressed++;
    }
  }

  /** Run one actor's per-tick work in isolation; repeated poison drops that actor, not the room. */
  private guardActor(a: Actor, fn: () => void): boolean {
    try {
      fn();
      return true;
    } catch (err) {
      this.recordError('actor_error', err);
      a.cmds.length = 0;
      a.errorStreak++;
      if (a.errorStreak >= 3 && a.ws) this.disconnectActor(a, 1011, 'Internal error');
      return false;
    }
  }

  private tick(): void {
    this.timer = null;
    if (!this.running) return;
    if (this.countHumansPresent() === 0) { this.running = false; return; }
    const started = Date.now();
    this.lastLoopAt = started;
    try {
      this.runTick();
      this.consecutiveTickErrors = 0;
      this.tickCostMs = this.tickCostMs * 0.9 + (Date.now() - started) * 0.1;
    } catch (err) {
      // Never let one bad tick kill the loop; counters surface it on /api/status.
      this.recordError('tick_error', err);
      if (this.consecutiveTickErrors >= 20) {
        // ~1 s of consecutive failures: a deterministic bug would otherwise wedge the room
        // forever (and reconnect loops would just hit the same poisoned state). Reset to a
        // fresh lobby and count it so the health endpoint shows what happened.
        this.consecutiveTickErrors = 0;
        this.tickResets++;
        console.error(JSON.stringify({ ev: 'room_reset_after_errors', room: this.room, tick: this.tickCount }));
        try { this.resetToFreshLobby(); } catch { /* keep looping; the next ticks retry */ }
      }
    }
    if (!this.running) return;
    const now = Date.now();
    this.nextTickAt += TICK_MS;
    if (this.nextTickAt < now - TICK_MS * 2) this.nextTickAt = now + TICK_MS;
    this.schedule();
  }

  private runTick(): void {
    this.time += TICK_MS;
    this.tickCount++;
    this.expireDetachedHumans();
    if (this.countHumansPresent() === 0) return; // everyone's grace expired or left
    // Drop connected humans whose socket went silent (no pings/commands) for too long.
    const nowMs = Date.now();
    for (const q of [...this.actors.values()]) {
      if (q.ws && q.lastHeardAt > 0 && nowMs - q.lastHeardAt > LIVENESS_TIMEOUT_MS) {
        this.disconnectActor(q, 1001, 'Idle timeout');
      }
    }
    if (this.countHumansPresent() === 0) return;

    for (const a of [...this.actors.values()]) {
      if (!a.ws) continue;
      const ok = this.guardActor(a, () => {
        a.msgCount = 0;
        a.allowance = Math.min(a.allowance + 1.5, 4);
        this.dropStaleBacklog(a);
        while (a.cmds.length > 0 && a.allowance >= 1) {
          a.allowance -= 1;
          this.applyCommand(a);
        }
      });
      if (ok) a.errorStreak = 0;
    }

    let parkAfterTick = false;
    if (this.matchPhase === MP_LOBBY) {
      if (this.soloWaitingForPlayers()) {
        // The only human asked to wait for players: stop the match-start countdown immediately
        // and hold the lobby until someone else joins or the preference is turned off. The loop
        // is parked after this snapshot so an idle waiting tab does not keep the DO alive at 20 Hz.
        if (this.phaseEndsAt > this.time) this.phaseEndsAt = this.time;
        this.lobbyHeld = true;
        parkAfterTick = true;
      } else {
        if (this.lobbyHeld && this.time >= this.phaseEndsAt) {
          // The hold ended (wait toggled off or a second human joined): restart the countdown
          // instead of skipping it. Humans who already locked in still start immediately below.
          this.phaseEndsAt = this.time + LOBBY_MS;
        }
        this.lobbyHeld = false;
        if (this.time >= this.phaseEndsAt || this.allHumansLockedIn()) this.startMatch();
      }
      this.updateZoneView();
    } else if (this.matchPhase === MP_PLAYING) {
      // Auto-drop humans who joined mid-match but didn't pick a spot in time.
      for (const a of this.actors.values()) {
        if (a.ws && a.state === ST_CHOOSING && this.time >= a.stateSince + AUTO_DROP_MS) {
          const ang = Math.random() * Math.PI * 2;
          const rad = Math.sqrt(Math.random()) * this.zoneView.cr * 0.72;
          this.dropInLate(a, this.zoneView.cx + Math.cos(ang) * rad, this.zoneView.cy + Math.sin(ang) * rad);
        }
      }
      this.updateZoneView();
      this.tickHumanMovement();
      this.tickBots();
      this.resolveBodyOverlaps();
      this.tickWorld();
      this.updateSpectators();
      if (this.countAlive() <= 1 || this.allAliveTeam() !== '') this.endMatch();
    } else {
      this.updateZoneView();
      if (this.time >= this.phaseEndsAt) this.backToLobby();
    }

    if (parkAfterTick) this.forceSnap = true;
    const phaseChanged = this.matchPhase !== this.lastSnapPhase;
    const ready = this.matchPhase === MP_PLAYING || phaseChanged || this.forceSnap
      || this.time - this.lastSnapTime >= 1000 || this.pendingEvents.size > 0;
    if (ready) {
      this.sendSnapshots();
      this.lastSnapPhase = this.matchPhase;
      this.lastSnapTime = this.time;
      this.forceSnap = false;
    }
    if (this.tickCount % 20 === 0) this.broadcastLeaderboard();
    if (this.tickCount % 40 === 0) this.flushCareerSaves();
    if (this.matchPhase === MP_PLAYING && this.tickCount % CHECKPOINT_EVERY_TICKS === 0) this.saveCheckpoint();
    if (parkAfterTick) this.parkLoop();
  }

  // ---------- Player commands ----------

  /**
   * Drain a backlog caused by a server stall or uplink burst: keep only the newest command
   * (folding one-shot edge actions from the dropped ones into it). Skipped commands are still
   * acknowledged, but they never advance the command clock. The steady-state drain rate equals
   * the 30 Hz arrival rate, so without this any backlog would linger forever as input latency.
   */
  private dropStaleBacklog(a: Actor): void {
    if (a.cmds.length <= 2) return;
    const last = a.cmds[a.cmds.length - 1];
    for (let i = a.cmds.length - 2; i >= 0; i--) this.foldEdges(last, a.cmds[i].buttons, a.cmds[i].arg);
    a.cmds.length = 0;
    a.cmds.push(last);
    // Skipped commands are still acknowledged (ackSeq jumps to `last.seq`), but they do NOT
    // advance the command clock: otherwise a flood would fast-forward fire-rate cooldowns.
    a.allowance = Math.min(a.allowance, 2);
  }

  private applyCommand(a: Actor): void {
    const c = a.cmds.shift();
    if (!c) return;
    // Action clock advances on the 30 Hz command grid, but never falls behind server sim time
    // (so idle silence still lets cooldowns expire) and allows two batched commands in one
    // tick to keep their sub-tick spacing (no dropped shots when paired).
    a.clock = Math.max(a.clock + CMD_DT, this.time / 1000);
    a.ackSeq = c.seq;
    // Non-idle input gets an immediate response frame even if it ends up being a refusal/no-op.
    if (c.buttons !== 0 || c.mx !== 0 || c.my !== 0) this.forceSnapIds.add(a.id);
    if (this.matchPhase !== MP_PLAYING || a.state !== ST_ACTIVE) return;

    // Movement/sprint/attack-held state is integrated once per server tick (tickHumanMovement)
    // so straight-line human motion is as smooth at 20 Hz snapshots as bot motion.
    a.inputMx = c.mx;
    a.inputMy = c.my;
    a.inputHeld = c.buttons & (BTN_ATTACK | BTN_SPRINT);

    const btn = c.buttons;
    if (btn & BTN_VEHICLE) {
      if (a.vehicleId) { this.exitVehicle(a); return; }
      if (this.tryEnterVehicle(a)) return;
    }
    if (a.vehicleId) {
      if (this.vehicles.has(a.vehicleId)) return; // driven in tickHumanMovement
      a.vehicleId = 0;
    }

    // Slot selection (3 gun slots by default, 4 while a Bag is carried)
    const maxSlots = a.hasBag ? GUN_SLOTS_MAX : GUN_SLOTS_DEFAULT;
    let slot = c.slot <= maxSlots ? c.slot : a.slot;
    if (slot > 0 && !a.guns[slot - 1]) slot = a.slot;
    if (slot > maxSlots) slot = 0;
    if (slot !== a.slot) {
      a.slot = slot;
      if (a.reloadUntil > 0) this.cancelReload(a);
    }
    a.dir = uqAng(c.aim);
    if (btn & BTN_DROP) this.dropGun(a);

    const casting = healLocksActions(a.healType); // stim/medkit lock; regen drip does not
    const attacking = (btn & BTN_ATTACK) !== 0 && !casting;
    if (attacking) this.performAttack(a, a.dir, c.seq, a.clock);
    if (btn & BTN_INTERACT) this.tryInteract(a);
    if (btn & BTN_RELOAD) this.startReload(a);
    if (btn & BTN_HEAL) this.tryHeal(a, c.arg);
  }

  private nudgeActor(a: Actor, dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    const out = stepActor(a.x, a.y, dx, dy, 1, PLAYER_R, this.map.rects, this.map.solidCircles, this.tmp);
    a.x = out.x;
    a.y = out.y;
  }

  private nudgeVehicle(v: Vehicle, dx: number, dy: number): void {
    if (dx === 0 && dy === 0) return;
    const st = VEHICLES[v.type] ?? VEHICLES[0];
    const out = stepActor(v.x, v.y, dx, dy, 1, st.radius, this.map.rects, this.map.solidCircles, this.tmp);
    v.x = out.x;
    v.y = out.y;
    if (v.driverId) {
      const driver = this.actors.get(v.driverId);
      if (driver) { driver.x = v.x; driver.y = v.y; }
    }
  }

  /** Soft separation so active players and vehicles push each other instead of overlapping. */
  private resolveBodyOverlaps(): void {
    const actors: Actor[] = [];
    for (const a of this.actors.values()) {
      if (a.state === ST_ACTIVE && a.vehicleId === 0) actors.push(a);
    }
    const vehicles = [...this.vehicles.values()];
    const minD = HIT_R * 2;
    for (let iter = 0; iter < 3; iter++) {
      for (let i = 0; i < actors.length; i++) {
        const a = actors[i]!;
        for (let j = i + 1; j < actors.length; j++) {
          const b = actors[j]!;
          let dx = b.x - a.x;
          let dy = b.y - a.y;
          const d2 = dx * dx + dy * dy;
          if (d2 >= minD * minD) continue;
          let d = Math.sqrt(d2);
          let nx: number;
          let ny: number;
          if (d > 1e-6) {
            nx = dx / d;
            ny = dy / d;
          } else {
            const ang = ((a.id * 37 + b.id * 101) % 360) * (Math.PI / 180);
            nx = Math.cos(ang);
            ny = Math.sin(ang);
            d = 0;
          }
          const half = (minD - d) * 0.5;
          this.nudgeActor(a, -nx * half, -ny * half);
          this.nudgeActor(b, nx * half, ny * half);
        }
      }
      for (const a of actors) {
        for (const v of vehicles) {
          const c = pushCircleOutOfVehicleBox(v.type, v, a.x, a.y, HIT_R);
          if (c.overlap <= 0) continue;
          const vm = VEHICLE_PUSH_MASS[v.type] ?? VEHICLE_PUSH_MASS[0]!;
          const total = PLAYER_PUSH_MASS + vm;
          this.nudgeActor(a, c.nx * c.overlap * (vm / total), c.ny * c.overlap * (vm / total));
          this.nudgeVehicle(v, -c.nx * c.overlap * (PLAYER_PUSH_MASS / total), -c.ny * c.overlap * (PLAYER_PUSH_MASS / total));
        }
      }
      for (let i = 0; i < vehicles.length; i++) {
        const a = vehicles[i]!;
        for (let j = i + 1; j < vehicles.length; j++) {
          const b = vehicles[j]!;
          const c = vehicleBoxesOverlap(a.type, a, b.type, b);
          if (!c) continue;
          const ma = VEHICLE_PUSH_MASS[a.type] ?? VEHICLE_PUSH_MASS[0]!;
          const mb = VEHICLE_PUSH_MASS[b.type] ?? VEHICLE_PUSH_MASS[0]!;
          const total = ma + mb;
          this.nudgeVehicle(a, -c.nx * c.overlap * (mb / total), -c.ny * c.overlap * (mb / total));
          this.nudgeVehicle(b, c.nx * c.overlap * (ma / total), c.ny * c.overlap * (ma / total));
        }
      }
    }
  }

  /** Integrate human movement/vehicles once per 20 Hz tick from held input state. */
  private tickHumanMovement(): void {
    const dt = TICK_MS / 1000;
    for (const a of this.actors.values()) {
      if (a.brain !== null || a.state !== ST_ACTIVE) continue;
      this.guardActor(a, () => {
        if (a.vehicleId) {
          const v = this.vehicles.get(a.vehicleId);
          if (v) {
            const dir = moveVec(a.inputMx, a.inputMy);
            const rec = stepStamina(a.stamina, a.exhausted, false, dt);
            a.stamina = rec.stamina;
            a.exhausted = rec.exhausted;
            // W/S = throttle (S brakes then reverses), A/D = steer.
            this.driveVehicle(v, a, -dir.y, dir.x, dt);
            return;
          }
          a.vehicleId = 0;
        }
        const dir = moveVec(a.inputMx, a.inputMy);
        const gunId = a.slot > 0 ? a.guns[a.slot - 1] : 0;
        const gun = gunId ? GUNS[gunId] : null;
        const casting = healLocksActions(a.healType);
        const attacking = (a.inputHeld & BTN_ATTACK) !== 0 && !casting;
        const sprintReq = (a.inputHeld & BTN_SPRINT) !== 0 && (!attacking || a.slot === 0) && !casting;
        const stam = stepStamina(a.stamina, a.exhausted, sprintReq, dt);
        a.stamina = stam.stamina;
        a.exhausted = stam.exhausted;
        const speed = BASE_SPEED * footSpeedMul(gun ? gun.speedMul : 1, stam.sprinting, casting, a.armor) * this.slowMul(a);
        if (dir.x === 0 && dir.y === 0 && a.kx === 0 && a.ky === 0) return;
        const out = stepActor(
          a.x, a.y, dir.x * speed + a.kx, dir.y * speed + a.ky, dt, PLAYER_R,
          this.map.rects, this.map.solidCircles, this.tmp,
        );
        a.x = out.x;
        a.y = out.y;
        this.decayKnockback(a, dt);
      });
    }
  }

  // ---------- Match helpers: lock-in start, skip vote, vehicles ----------

  /** True when the only human in the room asked not to start a bot-only match while alone. */
  private soloWaitingForPlayers(): boolean {
    let sole: Actor | null = null;
    for (const a of this.actors.values()) {
      if (a.brain !== null) continue;
      if (sole !== null) return false;
      sole = a;
    }
    return !!sole && sole.waitForPlayers;
  }

  /** True once every connected human in the lobby has locked in a drop spot. */
  private allHumansLockedIn(): boolean {
    let humans = 0;
    for (const a of this.actors.values()) {
      if (a.brain !== null || !a.ws) continue;
      humans++;
      if (a.state !== ST_QUEUED || !a.hasDropChoice) return false;
    }
    return humans > 0;
  }

  private countAliveHumans(): number {
    let n = 0;
    for (const a of this.actors.values()) {
      if (a.brain === null && (a.state === ST_ACTIVE || a.state === ST_DROPPING)) n++;
    }
    return n;
  }

  /** "Skip bots" becomes available once every remaining actor in a live match is a bot. */
  private skipIsActive(): boolean {
    return this.matchPhase === MP_PLAYING && this.countAliveHumans() === 0 && this.countHumans() > 0;
  }

  /** Live tally: only connected humans still in the room count; stale votes are purged. */
  private skipTally(): { active: boolean; need: number; votes: number } {
    if (!this.skipIsActive()) { this.skipVotes.clear(); return { active: false, need: 0, votes: 0 }; }
    const need = Math.floor(this.countHumans() / 2) + 1;
    let votes = 0;
    for (const id of [...this.skipVotes]) {
      const q = this.actors.get(id);
      if (q && q.ws && q.brain === null) votes++;
      else this.skipVotes.delete(id);
    }
    return { active: true, need, votes };
  }

  /** End the match as soon as the tally passes (also when a voter leaving lowers the threshold). */
  private passSkipIfReady(): boolean {
    const t = this.skipTally();
    if (!t.active || t.votes < t.need) return false;
    this.skipVotes.clear();
    this.endMatch();
    return true;
  }

  private handleSkipVote(a: Actor): void {
    if (!a.ws || a.brain !== null) return;
    if (!this.skipIsActive()) return;
    if (this.skipVotes.has(a.id)) return; // repeat votes are idempotent and never re-broadcast
    this.skipVotes.add(a.id);
    if (this.passSkipIfReady()) return;
    this.broadcastSkipState();
  }

  private broadcastSkipState(): void {
    if (this.passSkipIfReady()) return; // endMatch already broadcast the inactive skip state
    const t = this.skipTally();
    for (const a of this.actors.values()) {
      if (!a.ws || a.brain !== null) continue;
      this.send(a, t.active
        ? { t: 'skip', active: true, votes: t.votes, need: t.need, voted: this.skipVotes.has(a.id) }
        : { t: 'skip', active: false, votes: 0, need: 0, voted: false });
    }
  }

  private spawnVehicles(): void {
    this.vehicles.clear();
    let id = 1;
    for (const spot of this.map.vehicleSpots) {
      this.vehicles.set(id, { id, type: spot.type, x: spot.x, y: spot.y, ang: spot.ang, speed: 0, driverId: 0 });
      id++;
    }
  }

  private tryEnterVehicle(a: Actor): boolean {
    let best: Vehicle | null = null;
    let bestD = VEHICLE_REACH;
    for (const v of this.vehicles.values()) {
      if (v.driverId) continue;
      // Reach is measured from the vehicle's oriented hitbox, so big cars can be entered at the bumpers.
      const d = vehicleBoxDist(v.type, v, a.x, a.y);
      // No entering through walls: the player must see the vehicle.
      if (d <= bestD && this.losClear(a.x, a.y, v.x, v.y)) { bestD = d; best = v; }
    }
    if (!best) return false;
    best.driverId = a.id;
    best.speed = 0;
    a.vehicleId = best.id;
    a.slot = 0;
    a.x = best.x;
    a.y = best.y;
    a.dir = best.ang;
    a.kx = 0;
    a.ky = 0;
    a.vehThrottle = 0;
    a.vehSteer = 0;
    this.cancelReload(a);
    if (a.healType !== 0) { a.healType = 0; a.healUntil = 0; }
    return true;
  }

  private exitVehicle(a: Actor): void {
    const v = this.vehicles.get(a.vehicleId);
    a.vehicleId = 0;
    a.vehThrottle = 0;
    a.vehSteer = 0;
    if (!v) return;
    v.driverId = 0;
    v.speed = 0;
    const st = VEHICLES[v.type] ?? VEHICLES[0];
    const dist = st.halfW + HIT_R + 4;
    // Step out beside the vehicle on either side, never through a wall into a building:
    // candidate spots are nudged free and must be reachable by line of sight from the vehicle.
    let spot: { x: number; y: number } | null = null;
    for (const off of [Math.PI / 2, -Math.PI / 2, 0, Math.PI]) {
      const side = v.ang + off;
      const cand = findFreeSpot(
        this.map, v.x + Math.cos(side) * dist, v.y + Math.sin(side) * dist, PLAYER_R,
      );
      const d = Math.hypot(cand.x - v.x, cand.y - v.y);
      if (d <= dist + 56 && this.losClear(v.x, v.y, cand.x, cand.y)) { spot = cand; break; }
    }
    if (!spot) {
      // Tight spot (surrounded on all sides): stay in reach of the vehicle rather than clip.
      spot = findFreeSpot(this.map, v.x, v.y, PLAYER_R);
    }
    a.x = spot.x;
    a.y = spot.y;
  }

  private driveVehicle(v: Vehicle, a: Actor, throttleIn: number, steerIn: number, dt = TICK_MS / 1000): void {
    stepVehicle(v, throttleIn, steerIn, dt, v.type, this.map.rects, this.map.solidCircles, this.tmp);
    a.x = v.x;
    a.y = v.y;
    a.dir = v.ang;
    a.kx = 0;
    a.ky = 0;
    // Running over actors on foot: knockback + damage scaling with the vehicle's speed. The ram
    // hitbox is the vehicle's oriented rectangle, so bumper/grille hits count wherever the body is.
    const speedAbs = Math.abs(v.speed);
    if (speedAbs <= 55) return;
    const fx = Math.cos(v.ang) * v.speed;
    const fy = Math.sin(v.ang) * v.speed;
    for (const q of this.actors.values()) {
      if (q.id === a.id || q.state !== ST_ACTIVE || q.vehicleId !== 0) continue;
      if (q.invulnerable) continue;
      if (this.areTeammates(a, q)) continue; // no ramming, shove or damage to teammates
      if (q.lastRamBy === v.id && this.time - q.lastRamAt < 500) continue;
      const c = vehicleBoxContact(v.type, v, q.x, q.y);
      if (c.dist > PLAYER_R + 2) continue;
      const nx = c.nx;
      const ny = c.ny;
      q.lastRamAt = this.time;
      q.lastRamBy = v.id;
      // Immediate shove out of the vehicle footprint (wall-aware), plus a decaying knockback impulse.
      const pushed = stepActor(q.x, q.y, nx * 190, ny * 190, 0.11, PLAYER_R, this.map.rects, this.map.solidCircles, this.tmp);
      q.x = pushed.x;
      q.y = pushed.y;
      q.kx += fx * 0.55 + nx * 130;
      q.ky += fy * 0.55 + ny * 130;
      const dmg = (speedAbs - 55) * VEHICLE_RAM_K;
      if (dmg > 0.5) this.damageActor(q, dmg, a, VEHICLE_WEAPON, 0, 0, false);
    }
  }

  /** Foot-speed multiplier from the fists' punch slow debuff (1 when not slowed). */
  private slowMul(a: Actor): number {
    return this.time < a.slowUntil ? FISTS_SLOW_MUL : 1;
  }

  private decayKnockback(a: Actor, dt: number): void {
    const kd = Math.exp(-7 * dt);
    a.kx *= kd;
    a.ky *= kd;
    if (Math.abs(a.kx) < 1) a.kx = 0;
    if (Math.abs(a.ky) < 1) a.ky = 0;
  }

  private getReserve(a: Actor, ammo: AmmoKey): number {
    return ammo === 'light' ? a.reserveLight : ammo === 'heavy' ? a.reserveHeavy : a.reserveShells;
  }

  private addReserve(a: Actor, ammo: AmmoKey, delta: number): void {
    if (ammo === 'light') a.reserveLight += delta;
    else if (ammo === 'heavy') a.reserveHeavy += delta;
    else a.reserveShells += delta;
  }

  // ---------- Weapons ----------

  private performAttack(a: Actor, ang: number, seq: number, t: number): void {
    if (a.state !== ST_ACTIVE || healLocksActions(a.healType) || a.reloadUntil > 0) return;
    if (a.slot === 0) {
      if (t < a.nextAttackAt) return;
      a.nextAttackAt = t + FISTS.cd;
      this.doMelee(a, ang);
      return;
    }
    const gi = a.slot - 1;
    const gunId = a.guns[gi];
    const def = gunId ? GUNS[gunId] : null;
    if (!def) return;
    // Between-shots delay is per gun slot: switching to another loaded gun fires right away,
    // and switching back waits only for that gun's own remaining cooldown.
    if (t < (a.nextGunAttackAt[gi] ?? 0)) return;
    if (a.mags[gi] <= 0) {
      if (this.getReserve(a, def.ammo) > 0) this.startReload(a);
      else this.toastThrottled(a, 'Out of ammo! Press 5 or Q for fists.');
      return;
    }
    a.nextGunAttackAt[gi] = t + def.rate;
    a.mags[gi] -= 1;

    const n = def.pellets;
    if (this.nextProjId > 65535 - n) this.nextProjId = 1;
    const firstId = this.nextProjId;
    this.nextProjId += n;
    const dirX = Math.cos(ang);
    const dirY = Math.sin(ang);
    const sx = a.x + dirX * (PLAYER_R + 8);
    const sy = a.y + dirY * (PLAYER_R + 8);
    const angles: number[] = new Array(n);
    for (let i = 0; i < n; i++) {
      const pa = ang + (Math.random() * 2 - 1) * def.spread;
      angles[i] = qAng(pa);
      const px = Math.cos(pa);
      const py = Math.sin(pa);
      this.projectiles.push({
        id: firstId + i, owner: a.id, gun: gunId, x: sx, y: sy, dx: px, dy: py,
        speed: def.speed, dmg: def.dmg, knock: def.knock, rangeLeft: def.range,
      });
    }
    // Shot events carry exact positions, so scope them to listeners inside the snapshot AOI
    // (the shooter always receives their own event to bind predicted tracers).
    this.queueEventNear(encodeShotEvent(firstId, a.id, gunId, sx, sy, angles, seq), sx, sy, a.id);
  }

  private doMelee(a: Actor, ang: number): void {
    this.queueEventNear(encodeSwingEvent(a.id), a.x, a.y, a.id);
    const halfArc = FISTS.arc / 2;
    for (const q of this.actors.values()) {
      if (q.id === a.id || q.state !== ST_ACTIVE) continue;
      if (q.invulnerable) continue;
      if (this.areTeammates(a, q)) continue; // punches pass through teammates (no damage, slow or shove)
      const dx = q.x - a.x;
      const dy = q.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d > FISTS.range + HIT_R) continue;
      const tol = halfArc + Math.min(0.6, Math.asin(Math.min(1, HIT_R / Math.max(d, HIT_R))));
      if (Math.abs(angleDiff(Math.atan2(dy, dx), ang)) > tol) continue;
      if (!this.losClear(a.x, a.y, q.x, q.y)) continue; // no punching through walls/trees/rocks
      const nx = d > 1e-3 ? dx / d : Math.cos(ang);
      const ny = d > 1e-3 ? dy / d : Math.sin(ang);
      q.slowUntil = Math.max(q.slowUntil, this.time + FISTS_SLOW_MS); // chill: slows the victim's feet
      this.damageActor(q, FISTS.dmg, a, 0, nx * FISTS.knock, ny * FISTS.knock, false);
    }
  }

  private startReload(a: Actor): void {
    if (a.state !== ST_ACTIVE || a.reloadUntil > 0 || healLocksActions(a.healType)) return;
    if (a.slot === 0) return;
    const gi = a.slot - 1;
    const gunId = a.guns[gi];
    const def = gunId ? GUNS[gunId] : null;
    if (!def) return;
    if (a.mags[gi] >= def.mag) return;
    if (this.getReserve(a, def.ammo) <= 0) {
      this.toastThrottled(a, 'No ammo to reload.');
      return;
    }
    a.reloadUntil = this.time + def.reload * 1000;
    a.reloadSlot = a.slot;
  }

  private cancelReload(a: Actor): void {
    a.reloadUntil = 0;
    a.reloadSlot = 0;
  }

  private finishReload(a: Actor): void {
    if (a.reloadUntil <= 0) return;
    a.reloadUntil = 0;
    const slot = a.reloadSlot;
    a.reloadSlot = 0;
    if (slot < 1 || slot > GUN_SLOTS_MAX) return;
    const gi = slot - 1;
    const gunId = a.guns[gi];
    const def = gunId ? GUNS[gunId] : null;
    if (!def) return;
    const reserve = this.getReserve(a, def.ammo);
    const need = def.mag - a.mags[gi];
    const take = Math.min(need, reserve);
    a.mags[gi] += take;
    this.addReserve(a, def.ammo, -take);
  }

  private tryHeal(a: Actor, item: number): void {
    if (a.state !== ST_ACTIVE || a.vehicleId) return;
    if (item !== 1 && item !== 2 && item !== 3) return;
    if (a.hp >= MAX_HP - 0.5) {
      this.toastThrottled(a, 'Already at full health.');
      return;
    }
    if (item === 3) {
      if (a.regen <= 0) { this.toastThrottled(a, 'No regen drips.'); return; }
      if (a.regenUntil > this.time) { this.toastThrottled(a, 'Regen drip already active.'); return; }
      // Consumed up front and non-blocking: keeps ticking while moving, sprinting, shooting,
      // reloading or driving. Damage still interrupts it.
      a.regen -= 1;
      a.regenUntil = this.time + HEAL_CAST_MS[3];
      return;
    }
    if (a.healType !== 0 || a.reloadUntil > 0) return;
    if (item === 1) {
      if (a.stim <= 0) { this.toastThrottled(a, 'No stims.'); return; }
    } else if (a.medkits <= 0) {
      this.toastThrottled(a, 'No medkits.'); return;
    }
    a.healType = item;
    a.healUntil = this.time + HEAL_CAST_MS[item];
  }

  private cancelHeal(a: Actor, includeRegen = false): void {
    let interrupted = false;
    if (a.healType !== 0) {
      a.healType = 0;
      a.healUntil = 0;
      interrupted = true;
    }
    if (includeRegen && a.regenUntil > 0) {
      a.regenUntil = 0;
      interrupted = true;
    }
    if (interrupted) this.toastThrottled(a, 'Healing interrupted!');
  }

  private finishHeal(a: Actor): void {
    const t = a.healType;
    a.healType = 0;
    a.healUntil = 0;
    if (t === 1 && a.stim > 0) {
      a.stim -= 1;
      a.hp = Math.min(MAX_HP, a.hp + HEAL_AMOUNT[1]);
    } else if (t === 2 && a.medkits > 0) {
      a.medkits -= 1;
      a.hp = Math.min(MAX_HP, a.hp + HEAL_AMOUNT[2]);
    }
  }

  private tryInteract(a: Actor): void {
    let best: Loot | null = null;
    let bestD2 = INTERACT_RADIUS * INTERACT_RADIUS;
    for (const l of this.loot.values()) {
      if (l.kind < 1 || l.kind > GUN_COUNT) continue;
      const dx = l.x - a.x;
      const dy = l.y - a.y;
      const d2 = dx * dx + dy * dy;
      if (d2 >= bestD2) continue;
      if (!this.losClear(a.x, a.y, l.x, l.y)) continue; // no grabbing guns through walls
      bestD2 = d2;
      best = l;
    }
    if (best) this.pickupWeapon(a, best, true);
  }

  private pickupWeapon(a: Actor, l: Loot, human: boolean): void {
    const gunId = l.kind;
    const def = GUNS[gunId];
    if (!def) return;
    const maxSlots = maxGunSlots(a.hasBag);
    // Pick target slot: first empty available slot, else human's selected slot (or slot 1) /
    // bot's weakest available slot.
    let slot = 0;
    if (human) slot = pickupTargetSlot(a.guns, a.hasBag, a.slot);
    else {
      for (let s = 1; s <= maxSlots; s++) {
        if (a.guns[s - 1] === 0) { slot = s; break; }
      }
      if (slot === 0) {
        let worstSlot = 1;
        let worstTier = Infinity;
        for (let s = 1; s <= maxSlots; s++) {
          const tier = gunTier(a.guns[s - 1]);
          if (tier < worstTier) { worstTier = tier; worstSlot = s; }
        }
        slot = worstSlot;
      }
    }
    const gi = slot - 1;
    const oldGun = a.guns[gi];
    const oldMag = a.mags[gi];
    if (oldGun) {
      const ax = Math.random() * Math.PI * 2;
      const spot = findFreeSpot(this.map, a.x + Math.cos(ax) * 26, a.y + Math.sin(ax) * 26, 10);
      this.spawnLoot(oldGun, spot.x, spot.y, oldMag);
    }
    a.guns[gi] = gunId;
    a.mags[gi] = Math.min(def.mag, l.qty);
    a.nextGunAttackAt[gi] = 0; // a freshly picked-up gun is ready to fire
    a.slot = slot;
    this.cancelReload(a);
    if (a.healType) { a.healType = 0; a.healUntil = 0; }
    this.loot.delete(l.id);
    if (a.brain) { a.brain.targetLoot = 0; }
  }

  // ---------- Loot ----------

  private allocLootId(): number {
    for (let i = 0; i < 60000; i++) {
      const id = this.nextLootId;
      this.nextLootId = this.nextLootId >= 65535 ? 1 : this.nextLootId + 1;
      if (!this.loot.has(id)) return id;
    }
    return 1;
  }

  private spawnLoot(kind: number, x: number, y: number, qty: number, ang?: number): Loot {
    const isGun = kind >= 1 && kind <= GUN_COUNT;
    const rot = ang ?? (isGun ? Math.random() * Math.PI * 2 : 0); // guns land in a random direction
    const l: Loot = { id: this.allocLootId(), kind, x, y, qty: clamp(Math.round(qty), 0, 255), ang: rot };
    this.loot.set(l.id, l);
    return l;
  }

  /**
   * Drop the selected gun in front of the player (lying in the player's aim direction). Every
   * round left in its magazine moves straight into the matching ammo reserve; if the reserve is
   * full the excess stays in the dropped gun's magazine.
   */
  private dropGun(a: Actor): void {
    if (a.slot <= 0) return;
    const gi = a.slot - 1;
    const gunId = a.guns[gi];
    const def = gunId ? GUNS[gunId] : null;
    if (!def) return;
    // Unload every round in the magazine straight into storage and drop the gun empty. Storage may
    // briefly exceed AMMO_CAP this way; auto-pickup still stops at the cap, so it just drains first.
    const rounds = Math.max(0, a.mags[gi]);
    if (rounds > 0) this.addReserve(a, def.ammo, rounds);
    if (a.reloadUntil > 0) this.cancelReload(a);
    const droppedSlot = a.slot;
    // Compact the remaining slots backward so no gaps are left: [1, 2, 3, 4] -> drop 2 -> [1, 3, 4].
    // Each gun's own cooldown moves with it; switch to the slot before the dropped one (or fists).
    compactSlots([a.guns, a.mags, a.nextGunAttackAt], droppedSlot);
    a.slot = prevGunSlotAfterDrop(a.guns, droppedSlot);
    if (a.brain) a.brain.targetLoot = 0;
    const ang = a.dir;
    const spot = findFreeSpot(this.map, a.x + Math.cos(ang) * 36, a.y + Math.sin(ang) * 36, 10);
    this.spawnLoot(gunId, spot.x, spot.y, 0, ang);
  }

  private populateLoot(): void {
    for (const d of generateLoot(this.map, this.matchCount)) this.spawnLoot(d.kind, d.x, d.y, d.qty);
  }

  private tickAutoPickup(): void {
    for (const l of this.loot.values()) {
      if (l.kind < LOOT.AMMO_LIGHT) continue;
      for (const a of this.actors.values()) {
        if (a.state !== ST_ACTIVE || a.vehicleId) continue;
        const dx = a.x - l.x;
        const dy = a.y - l.y;
        if (dx * dx + dy * dy > 36 * 36) continue;
        if (this.tryAutoPickup(a, l)) break;
      }
    }
  }

  private tryAutoPickup(a: Actor, l: Loot): boolean {
    if (l.kind >= LOOT.AMMO_LIGHT && l.kind <= LOOT.AMMO_SHELLS) {
      const key = ammoKey(l.kind);
      const cur = this.getReserve(a, key);
      const cap = AMMO_CAP[key];
      if (cur >= cap) return false;
      const gain = Math.min(l.qty, cap - cur);
      if (gain <= 0) return false;
      this.addReserve(a, key, gain);
      l.qty -= gain;
      if (l.qty <= 0) this.loot.delete(l.id);
      return true;
    }
    if (l.kind === LOOT.STIM || l.kind === LOOT.MEDKIT || l.kind === LOOT.REGEN) {
      const item = l.kind - LOOT.STIM + 1;
      const cap = HEAL_CAP[item];
      const cur = item === 1 ? a.stim : item === 2 ? a.medkits : a.regen;
      if (cur >= cap) return false;
      const gain = Math.min(l.qty, cap - cur);
      if (item === 1) a.stim += gain;
      else if (item === 2) a.medkits += gain;
      else a.regen += gain;
      l.qty -= gain;
      if (l.qty <= 0) this.loot.delete(l.id);
      return true;
    }
    if (l.kind === LOOT.BAG) {
      if (a.hasBag) return false;
      a.hasBag = true;
      this.loot.delete(l.id);
      return true;
    }
    const armorDef = ARMOR_DEFS.find((d) => d.kind === l.kind);
    if (armorDef) {
      if (a.armor >= MAX_ARMOR - 0.01) return false;
      a.armor = Math.min(MAX_ARMOR, a.armor + armorDef.add);
      this.loot.delete(l.id);
      return true;
    }
    return false;
  }

  private dropAllLoot(a: Actor): void {
    const drops: { kind: number; qty: number }[] = [];
    for (let i = 0; i < GUN_SLOTS_MAX; i++) {
      if (a.guns[i]) drops.push({ kind: a.guns[i], qty: a.mags[i] });
    }
    if (a.reserveLight > 0) drops.push({ kind: LOOT.AMMO_LIGHT, qty: Math.min(255, a.reserveLight) });
    if (a.reserveHeavy > 0) drops.push({ kind: LOOT.AMMO_HEAVY, qty: Math.min(255, a.reserveHeavy) });
    if (a.reserveShells > 0) drops.push({ kind: LOOT.AMMO_SHELLS, qty: Math.min(255, a.reserveShells) });
    if (a.stim > 0) drops.push({ kind: LOOT.STIM, qty: a.stim });
    if (a.medkits > 0) drops.push({ kind: LOOT.MEDKIT, qty: a.medkits });
    if (a.regen > 0) drops.push({ kind: LOOT.REGEN, qty: a.regen });
    if (a.armor > 0.5) drops.push({ kind: a.armor > 50.5 ? LOOT.ARMOR_T3 : a.armor > 25.5 ? LOOT.ARMOR_T2 : LOOT.ARMOR_T1, qty: 1 });
    if (a.hasBag) drops.push({ kind: LOOT.BAG, qty: 1 });
    if (drops.length === 0) return;
    const baseAng = Math.random() * Math.PI * 2;
    for (let i = 0; i < drops.length; i++) {
      const ang = baseAng + (i / drops.length) * Math.PI * 2;
      const rad = 24 + (i % 2) * 24;
      const spot = findFreeSpot(this.map, a.x + Math.cos(ang) * rad, a.y + Math.sin(ang) * rad, 10);
      this.spawnLoot(drops[i].kind, spot.x, spot.y, drops[i].qty);
    }
    a.guns[0] = 0; a.guns[1] = 0; a.guns[2] = 0; a.guns[3] = 0;
    a.mags[0] = 0; a.mags[1] = 0; a.mags[2] = 0; a.mags[3] = 0;
    a.hasBag = false;
    a.reserveLight = 0; a.reserveHeavy = 0; a.reserveShells = 0;
    a.stim = 0; a.medkits = 0; a.regen = 0; a.armor = 0;
  }

  // ---------- Damage, death ----------

  private damageActor(target: Actor, dmg: number, attacker: Actor | null, wId: number, kx: number, ky: number, isStorm: boolean): void {
    if (target.state !== ST_ACTIVE) return;
    if (target.invulnerable) return; // admin invulnerability toggle: ignore all damage/effects
    if (!isStorm && this.areTeammates(attacker, target)) return; // no friendly fire
    if (!isStorm) {
      if (attacker && attacker.id !== target.id) attacker.dealt += dmg;
      target.lastDamageAt = this.time;
      if (target.brain && attacker && attacker.id !== target.id) {
        target.brain.hitById = attacker.id;
        target.brain.hitAt = this.time;
        target.brain.lastEnemyAt = this.time;
      }
      this.cancelHeal(target, true);
    }
    if (!isStorm && target.armor > 0) {
      const res = applyArmorDamage(target.armor, dmg);
      target.armor = res.armor;
      target.hp -= res.hpLoss;
    } else {
      target.hp -= dmg;
    }
    if (!isStorm) {
      target.kx += kx;
      target.ky += ky;
    }
    if (target.hp <= 0) this.killActor(target, attacker, wId);
  }

  private killActor(victim: Actor, killer: Actor | null, wId: number): void {
    if (victim.state === ST_DEAD) return;
    if (victim.vehicleId) this.exitVehicle(victim);
    const wasActive = victim.state === ST_ACTIVE || victim.state === ST_DROPPING;
    victim.slowUntil = 0;
    victim.state = ST_DEAD;
    victim.stateSince = this.time;
    victim.diedAt = this.time;
    const remaining = this.countAlive(); // victim is already ST_DEAD
    victim.placement = remaining > 0 ? remaining + 1 : 0; // 0: everyone died at once (no false #1)
    victim.hp = 0;
    victim.healType = 0;
    victim.healUntil = 0;
    victim.regenUntil = 0;
    victim.reloadUntil = 0;
    victim.reloadSlot = 0;
    victim.kx = 0;
    victim.ky = 0;
    victim.spectateId = killer && killer.id !== victim.id ? killer.id : 0;
    if (wasActive) {
      victim.cDeaths++;
      this.dropAllLoot(victim);
    }
    victim.armor = 0;
    const credited = killer && killer.id !== victim.id ? killer : null;
    if (credited) {
      credited.kills++;
      credited.cKills++;
      this.saveCareer(credited);
    }
    this.saveCareer(victim);
    this.broadcast({
      t: 'kill', tick: this.tickCount, kid: credited ? credited.id : 0,
      ...(credited ? {} : { kn: wId === ZONE_WEAPON ? 'The Storm' : 'The Fall' }),
      vid: victim.id, w: wId,
    });
    if (victim.ws) this.sendCareer(victim);
    if (credited && credited.ws) this.sendCareer(credited);
    if (this.matchPhase === MP_PLAYING) this.broadcastSkipState();
  }

  private sendCareer(a: Actor): void {
    this.send(a, { t: 'career', kills: a.cKills, deaths: a.cDeaths, wins: a.cWins, matches: a.cMatches });
  }

  // ---------- World tick ----------

  private updateZoneView(): void {
    if (this.matchPhase !== MP_PLAYING) {
      const z = this.zone;
      this.zoneView = {
        phase: z.phase, shrinking: false, msLeft: 0,
        cx: this.matchPhase === MP_LOBBY ? WORLD_W / 2 : z.cx,
        cy: this.matchPhase === MP_LOBBY ? WORLD_H / 2 : z.cy,
        cr: this.matchPhase === MP_LOBBY ? ZONE_START_R : z.cr,
        tx: this.matchPhase === MP_LOBBY ? WORLD_W / 2 : z.tx,
        ty: this.matchPhase === MP_LOBBY ? WORLD_H / 2 : z.ty,
        tr: this.matchPhase === MP_LOBBY ? ZONE_START_R : z.tr,
      };
      return;
    }
    const z = this.zone;
    let guard = 0;
    while (!z.done && this.time >= z.modeEndsAt && guard++ < 4) {
      if (!z.shrinking) {
        z.shrinking = true;
        z.shrinkStart = z.modeEndsAt;
        z.modeEndsAt = z.shrinkStart
          + zoneShrinkDurationMs(z.cx, z.cy, z.cr, z.tx, z.ty, z.tr);
      } else {
        z.cx = z.tx;
        z.cy = z.ty;
        z.cr = z.tr;
        z.shrinking = false;
        z.phase++;
        if (z.phase >= ZONE_PHASES.length) {
          z.phase = ZONE_PHASES.length - 1;
          z.done = true;
          z.modeEndsAt = 1e15;
          break;
        }
        this.pickZoneTarget(ZONE_PHASES[z.phase].radius);
        z.modeEndsAt = z.modeEndsAt + ZONE_PHASES[z.phase].waitMs;
      }
    }
    let cx = z.cx;
    let cy = z.cy;
    let cr = z.cr;
    if (z.shrinking) {
      const shrinkMs = Math.max(1, zoneShrinkDurationMs(z.cx, z.cy, z.cr, z.tx, z.ty, z.tr));
      const p = clamp((this.time - z.shrinkStart) / shrinkMs, 0, 1);
      cx = z.cx + (z.tx - z.cx) * p;
      cy = z.cy + (z.ty - z.cy) * p;
      cr = z.cr + (z.tr - z.cr) * p;
    }
    this.zoneView = {
      phase: z.phase, shrinking: z.shrinking, msLeft: z.done ? 0 : Math.max(0, z.modeEndsAt - this.time),
      cx, cy, cr, tx: z.tx, ty: z.ty, tr: z.tr,
    };
  }

  private tickWorld(): void {
    const dt = TICK_MS / 1000;

    // Drop landings.
    for (const a of this.actors.values()) {
      if (a.state === ST_DROPPING && this.time >= a.dropUntil) {
        a.state = ST_ACTIVE;
        a.stateSince = this.time;
        a.dir = Math.random() * Math.PI * 2;
      }
    }

    this.tickProjectiles(dt);

    // Zone damage.
    const zv = this.zoneView;
    const dps = ZONE_PHASES[zv.phase]?.dps ?? 1;
    for (const a of this.actors.values()) {
      if (a.state !== ST_ACTIVE) continue;
      // Square storm zone: outside when either axis exceeds the half-side `cr`.
      if (Math.max(Math.abs(a.x - zv.cx), Math.abs(a.y - zv.cy)) > zv.cr) {
        this.damageActor(a, dps * dt, null, ZONE_WEAPON, 0, 0, true);
      }
    }

    // Timed actions & knockback decay for actors that are not driven by human commands.
    for (const a of [...this.actors.values()]) {
      if (a.state !== ST_ACTIVE) continue;
      this.guardActor(a, () => {
        if (a.regenUntil > 0) {
          // Non-blocking regen drip: +50 HP over 5 s (10 HP per second), exactly REGEN_CAST_MS/dt ticks.
          if (this.time > a.regenUntil - REGEN_CAST_MS) {
            a.hp = Math.min(MAX_HP, a.hp + (REGEN_HEAL / (REGEN_CAST_MS / 1000)) * dt);
          }
          if (this.time >= a.regenUntil) a.regenUntil = 0;
        }
        if (a.healType !== 0 && this.time >= a.healUntil) this.finishHeal(a);
        if (a.reloadUntil > 0 && this.time >= a.reloadUntil) this.finishReload(a);
      });
    }

    this.tickAutoPickup();
  }

  private losClear(ax: number, ay: number, bx: number, by: number): boolean {
    const minX = Math.min(ax, bx);
    const maxX = Math.max(ax, bx);
    const minY = Math.min(ay, by);
    const maxY = Math.max(ay, by);
    const rects = this.map.rects;
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (r.x > maxX || r.x + r.w < minX || r.y > maxY || r.y + r.h < minY) continue;
      if (sweepRect(ax, ay, bx, by, r) >= 0) return false;
    }
    const circles = this.map.blockCircles;
    for (let i = 0; i < circles.length; i++) {
      const c = circles[i];
      if (c.x + c.r < minX || c.x - c.r > maxX || c.y + c.r < minY || c.y - c.r > maxY) continue;
      if (pointSegmentDist(c.x, c.y, ax, ay, bx, by) < c.r) return false;
    }
    return true;
  }

  private tickBots(): void {
    this.bots.tickBots();
  }

  private tickProjectiles(dt: number): void {
    const rects = this.map.rects;
    const circles = this.map.blockCircles;
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const pr = this.projectiles[i];
      const step = pr.speed * dt;
      const bx = pr.x + pr.dx * step;
      const by = pr.y + pr.dy * step;
      const minX = Math.min(pr.x, bx);
      const maxX = Math.max(pr.x, bx);
      const minY = Math.min(pr.y, by);
      const maxY = Math.max(pr.y, by);
      let bestT = 2;
      let hitActor: Actor | null = null;
      let hitStatic = false;
      const shooter = this.actors.get(pr.owner) ?? null;

      for (const q of this.actors.values()) {
        if (q.id === pr.owner || q.state !== ST_ACTIVE) continue;
        if (this.areTeammates(shooter, q)) continue; // bullets fly through teammates
        const t = sweepCircle(pr.x, pr.y, bx, by, q.x, q.y, HIT_R);
        if (t >= 0 && t < bestT) { bestT = t; hitActor = q; hitStatic = false; }
      }
      // Occupied vehicles are solid oriented hitboxes around their driver: a bullet that strikes
      // the car/bike body hits whoever is driving it (never the driver's own shots or teammates).
      for (const v of this.vehicles.values()) {
        if (!v.driverId || v.driverId === pr.owner) continue;
        const st = VEHICLES[v.type] ?? VEHICLES[0];
        const rr = Math.hypot(st.halfL, st.halfW);
        if (v.x + rr < minX || v.x - rr > maxX || v.y + rr < minY || v.y - rr > maxY) continue;
        const tv = sweepVehicleBox(v.type, v, pr.x, pr.y, bx, by);
        if (tv >= 0 && tv < bestT) {
          const drv = this.actors.get(v.driverId);
          if (drv && drv.state === ST_ACTIVE && !this.areTeammates(shooter, drv)) { bestT = tv; hitActor = drv; hitStatic = false; }
        }
      }
      for (let k = 0; k < rects.length; k++) {
        const r = rects[k];
        if (r.x > maxX || r.x + r.w < minX || r.y > maxY || r.y + r.h < minY) continue;
        const t = sweepRect(pr.x, pr.y, bx, by, r);
        if (t >= 0 && t < bestT) { bestT = t; hitActor = null; hitStatic = true; }
      }
      for (let k = 0; k < circles.length; k++) {
        const c = circles[k];
        if (c.x + c.r < minX || c.x - c.r > maxX || c.y + c.r < minY || c.y - c.r > maxY) continue;
        const t = sweepCircle(pr.x, pr.y, bx, by, c.x, c.y, c.r);
        if (t >= 0 && t < bestT) { bestT = t; hitActor = null; hitStatic = true; }
      }

      let remove = false;
      let ix = bx;
      let iy = by;
      if (hitActor || hitStatic) {
        const bt = Math.min(1, bestT);
        ix = pr.x + (bx - pr.x) * bt;
        iy = pr.y + (by - pr.y) * bt;
      }
      try {
        if (hitActor) {
          this.damageActor(hitActor, pr.dmg, shooter, pr.gun, pr.dx * pr.knock, pr.dy * pr.knock, false);
          remove = true;
        } else if (hitStatic) {
          remove = true;
        } else {
          pr.x = bx;
          pr.y = by;
          pr.rangeLeft -= step;
          if (pr.rangeLeft <= 0) remove = true;
        }
      } catch (err) {
        this.recordError('actor_error', err);
        remove = true;
      }
      if (remove) {
        this.projectiles.splice(i, 1);
        this.queueEventNear(encodeImpactEvent(pr.id, ix, iy), ix, iy);
      }
    }
  }

  private updateSpectators(): void {
    // Best alive actor by kills (for spectators without a living target).
    let top: Actor | null = null;
    for (const a of this.actors.values()) {
      if (a.state !== ST_ACTIVE && a.state !== ST_DROPPING) continue;
      if (!top || a.kills > top.kills) top = a;
    }
    for (const a of this.actors.values()) {
      if (!a.ws) continue;
      if (a.state === ST_ACTIVE || a.state === ST_DROPPING) continue;
      if (a.state === ST_CHOOSING) {
        a.x = this.zoneView.cx;
        a.y = this.zoneView.cy;
        continue;
      }
      // Dead or queued spectator: follow last killer / top alive actor / zone center.
      let target: Actor | null = null;
      if (a.spectateId) {
        const t = this.actors.get(a.spectateId);
        if (t && (t.state === ST_ACTIVE || t.state === ST_DROPPING)) target = t;
      }
      if (!target && top) target = top;
      if (target) {
        a.x = target.x;
        a.y = target.y;
        a.dir = target.dir;
      } else {
        a.x = this.zoneView.cx;
        a.y = this.zoneView.cy;
      }
    }
  }

  // ---------- Snapshots & events (wire.ts) ----------

  private sendSnapshots(): void {
    sendAllSnapshots({
      actors: this.actors, loot: this.loot, vehicles: this.vehicles, matchPhase: this.matchPhase,
      phaseEndsAt: this.phaseEndsAt, matchActors: this.matchActors, time: this.time, tickCount: this.tickCount,
      zoneView: this.zoneView, areTeammates: (a, b) => this.areTeammates(a, b), countAlive: () => this.countAlive(),
      slotOf: (id) => this.slotOf(id),
      pendingEvents: this.pendingEvents, stats: this.netStats,
      forceAll: this.forceSnap, forceSnapIds: this.forceSnapIds,
    });
    this.pendingEvents.clear();
    this.forceSnapIds.clear();
    this.forceSnap = false;
  }

  private queueEventTo(a: Actor, bytes: Uint8Array): void {
    if (!a.ws) return;
    let list = this.pendingEvents.get(a.id);
    if (!list) { list = []; this.pendingEvents.set(a.id, list); }
    list.push(bytes);
  }

  private queueEventNear(bytes: Uint8Array, x: number, y: number, includeId = 0): void {
    for (const a of this.actors.values()) {
      if (!a.ws) continue;
      if (!a.admin && a.id !== includeId && !inViewAoi(a.x - x, a.y - y)) continue;
      this.queueEventTo(a, bytes);
    }
  }

  private broadcast(ev: ServerEvent, exceptId = 0): void { broadcastTo(this.actors, ev, exceptId, this.netStats); }

  private broadcastLeaderboard(): void { broadcastLeaderboardTo(this.actors, this.matchPhase, this.netStats); }

  private send(a: Actor, ev: ServerEvent): void { sendEvent(a, ev, this.netStats); }

  private sendToast(a: Actor, m: string): void { sendToastTo(a, m, this.netStats); }

  private toastThrottled(a: Actor, m: string): void {
    if (!a.ws) return;
    if (this.time - a.lastToastAt < 1200) return;
    a.lastToastAt = this.time;
    this.sendToast(a, m);
  }
}
