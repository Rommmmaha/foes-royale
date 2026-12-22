// Deterministic, versioned 16-actor performance scene (own + 15 remote actors) for Foes Royale.
// Everything is a pure function of (SCENE_VERSION, seed, tick/frame index): positions, costumes,
// weapons, loot, vehicles, storm/zone state, HP-drop hit feedback, shots/impacts/swings/kills.
// No wall-clock timers: start() advances by fixed virtual frames via requestAnimationFrame, or
// call advance(dtMs)/begin() manually. Frames are injected through the real Game networking path
// (onNetBinary/onNetText, with net.handlers fallback) and rendered by Game.update/render.
//
// Browser bundle exposes window.__foesScene.createScene(window.__foes, opts).
// Reusable headless: createScene() accepts any structurally compatible Game.

import {
  GUNS, LOOT, MP_PLAYING, ST_ACTIVE, TICK_HZ, TICK_MS,
} from '../../src/shared/config';
import {
  PLAYER_ST_ACTIVE, PROTOCOL_VERSION, encodeSnapshot, qAng,
  type LootRec, type OwnState, type PlayerRec, type SnapshotData, type VehicleRec,
} from '../../src/shared/protocol';
import { BODY_SKINS, GLOVES, SKIN_COLORS, type Skin } from '../../src/shared/skin';

export const SCENE_VERSION = 1;
export const SCENE_ID = 'foes-perf-16';
export const SCENE_ACTORS = 16; // own + 15 remote
export const SCENE_REMOTE_ACTORS = SCENE_ACTORS - 1;
export const SCENE_DEFAULT_SEED = 1;
export const SCENE_DEFAULT_SECONDS = 120;
export const SCENE_DEFAULT_START_TICK = 1000;
export const SCENE_CENTER_X = 4900;
export const SCENE_CENTER_Y = 4300;

export interface SceneOptions {
  /** Must equal SCENE_VERSION when supplied; rejects stale callers. */
  version?: number;
  seed?: number;
  seconds?: number;
  startTick?: number;
  centerX?: number;
  centerY?: number;
}

export interface SceneGame {
  mode?: string;
  wantPlay?: boolean;
  own?: OwnState | null;
  snaps?: unknown[];
  lastViewActors?: unknown[];
  fx?: {
    particles?: unknown[];
    bullets?: { size?: number } | Map<number, unknown>;
    floaters?: unknown[];
  };
  renderer?: {
    canvas?: { width?: number; height?: number };
    dpr?: number;
    dprCap?: number;
  };
  onNetBinary?: (u8: Uint8Array) => void;
  onNetText?: (raw: string) => void;
  net?: {
    handlers?: {
      onBinary?: (u8: Uint8Array) => void;
      onText?: (raw: string) => void;
    };
  };
}

export interface SceneCounts {
  actors: number;
  loot: number;
  vehicles: number;
  particles: number;
  bullets: number;
  floaters: number;
  snaps: number;
  ownState: number | null;
  ownHp: number | null;
  matchPhase: number | null;
  canvasWidth: number;
  canvasHeight: number;
  dpr: number;
  dprCap: number;
}

export interface SceneInfo {
  id: string;
  version: number;
  seed: number;
  sceneActors: number;
  remoteActors: number;
  frames: number;
  frameIndex: number;
  ticksEmitted: number;
  tick: number;
  simMs: number;
  running: boolean;
  center: { x: number; y: number };
}

interface ActorDef {
  id: number;
  radius: number;
  speed: number;
  phase: number;
  gun: number;
  skin: Skin;
}

interface SceneBridge {
  text: (raw: string) => void;
  binary: (u8: Uint8Array) => void;
}

const TAU = Math.PI * 2;
const LOOT_KINDS: readonly number[] = [
  1, 2, 3, 4, 5, 6, 7, 8,
  LOOT.AMMO_LIGHT, LOOT.AMMO_HEAVY, LOOT.AMMO_SHELLS,
  LOOT.STIM, LOOT.MEDKIT, LOOT.REGEN,
  LOOT.ARMOR_T1, LOOT.ARMOR_T2, LOOT.ARMOR_T3, LOOT.BAG,
];

function mod(a: number, b: number): number {
  return ((a % b) + b) % b;
}

/** Deterministic integer hash (no allocation, no global RNG). */
function hash32(a: number, b: number, c = 0, d = 0): number {
  let h = (a | 0) ^ Math.imul(b | 0, 0x9e3779b1) ^ Math.imul(c | 0, 0x85ebca77) ^ Math.imul(d | 0, 0xc2b2ae3d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return h >>> 0;
}

function rand01(seed: number, a: number, b: number, c = 0, d = 0): number {
  return hash32(seed, a, b, c * 31 + d) / 4294967296;
}

function makeActorDefs(seed: number): ActorDef[] {
  const out: ActorDef[] = [];
  for (let i = 0; i < SCENE_REMOTE_ACTORS; i++) {
    const id = i + 2;
    const skin: Skin = [
      mod(i * 3 + seed, SKIN_COLORS.length),
      mod(i * 5 + seed * 2, GLOVES.length),
      mod(i * 7 + seed * 3, BODY_SKINS.length),
      0,
    ];
    out.push({
      id,
      radius: 180 + (i % 5) * 70,
      speed: 0.32 + (i % 4) * 0.09,
      phase: (i / SCENE_REMOTE_ACTORS) * TAU + mod(seed, 7) * 0.05,
      gun: 1 + mod(i + seed, 8),
      skin,
    });
  }
  return out;
}

function makeLoot(seed: number, cx: number, cy: number): LootRec[] {
  return LOOT_KINDS.map((kind, i) => {
    const ang = i * 1.7 + mod(seed, 13) * 0.11;
    const radius = 150 + (i % 6) * 55;
    const gun = GUNS[kind];
    let qty = 2 + (i % 3);
    if (gun) qty = gun.mag;
    else if (kind === LOOT.BAG) qty = 1;
    else if (kind >= LOOT.AMMO_LIGHT && kind <= LOOT.AMMO_SHELLS) qty = 30;
    return {
      id: 100 + i,
      kind,
      x: cx + Math.cos(ang) * radius,
      y: cy + Math.sin(ang) * (radius * 0.72),
      qty,
      ang: i * 0.4 + seed * 0.01,
    };
  });
}

function ownPosAt(t: number, cx: number, cy: number): { x: number; y: number } {
  return { x: cx + Math.cos(t * 0.55) * 130, y: cy + Math.sin(t * 0.55) * 90 };
}

function actorPosAt(def: ActorDef, t: number, i: number, cx: number, cy: number): { x: number; y: number } {
  const ang = def.phase + t * def.speed;
  return {
    x: cx + Math.cos(ang) * def.radius + Math.sin(t * 2.1 + i) * 18,
    y: cy + Math.sin(ang) * def.radius * 0.72 + Math.cos(t * 1.8 + i) * 14,
  };
}

function playersAt(
  defs: readonly ActorDef[], f: number, t: number, cx: number, cy: number,
): PlayerRec[] {
  const out: PlayerRec[] = [];
  for (let i = 0; i < defs.length; i++) {
    const def = defs[i]!;
    const ang = def.phase + t * def.speed;
    const pos = actorPosAt(def, t, i, cx, cy);
    // One scripted HP drop per actor period triggers Game's snapshot-delta hit feedback.
    const period = 20 + (i % 3) * 4;
    const phase = mod(f + i * 7, period);
    const baseHp = 0.78 + (i % 4) * 0.05;
    out.push({
      id: def.id,
      x: pos.x,
      y: pos.y,
      ang: ang + Math.PI / 2,
      hpFrac: phase === 0 ? baseHp - 0.22 : baseHp,
      armorFrac: (i % 3) * 0.25,
      state: PLAYER_ST_ACTIVE,
      weapon: def.gun,
      slowed: i % 5 === 0 && Math.sin(t + i) > 0.7,
    });
  }
  return out;
}

function vehiclesAt(t: number, cx: number, cy: number): VehicleRec[] {
  return [
    {
      id: 1, type: 1,
      x: cx - 260 + Math.cos(t * 0.3) * 220,
      y: cy + 140 + Math.sin(t * 0.3) * 120,
      ang: t * 0.3 + Math.PI / 2, speed: 180, driverId: 4,
    },
    {
      id: 2, type: 0,
      x: cx + 320 + Math.sin(t * 0.4) * 170,
      y: cy - 220 + Math.cos(t * 0.4) * 100,
      ang: t * 0.4, speed: 140, driverId: 0,
    },
    { id: 3, type: 1, x: cx - 520, y: cy - 320, ang: 0.7, speed: 0, driverId: 0 },
  ];
}

function ownAt(f: number, tick: number, seed: number, cx: number, cy: number): OwnState {
  const t = (f * TICK_MS) / 1000;
  const pos = ownPosAt(t, cx, cy);
  const cycleLen = 160;
  const cyclePos = mod(f + seed, cycleLen);
  const phase = Math.floor(f / cycleLen) % 3;
  const shrinking = cyclePos > 105;
  const zoneCr = 760 - phase * 120 - (shrinking ? (cyclePos - 105) * 3 : 0);
  const zoneTr = Math.max(140, zoneCr - 140);
  return {
    tick,
    ackSeq: 100 + f,
    x: pos.x,
    y: pos.y,
    hp: cyclePos === 80 ? 76 : 87,
    armor: 42,
    state: ST_ACTIVE,
    dropMs: 0,
    slot: 1,
    w1: 4, w2: 6, w3: 2, w4: 8,
    mag1: 22, mag2: 17, mag3: 5, mag4: 3,
    reserveLight: 120, reserveHeavy: 60, reserveShells: 12,
    stim: 2, medkits: 1, regen: 1,
    kills: 3 + Math.floor(f / 240),
    aliveCount: 13 + (f % 3),
    actors: SCENE_ACTORS,
    matchPhase: MP_PLAYING,
    matchMs: 5000 + mod(f * 50, 50000),
    zoneMsLeft: 4000 + mod(f * 50, 16000),
    zonePhase: 1 + phase,
    zoneShrink: shrinking,
    zoneCx: cx,
    zoneCy: cy,
    zoneCr,
    zoneTx: cx + Math.sin(t * 0.2) * 50,
    zoneTy: cy + Math.cos(t * 0.23) * 40,
    zoneTr,
    reloadMs: 0,
    healType: 0,
    healMs: 0,
    vehId: 0,
    hasBag: true,
    stamina: 72 + Math.sin(t) * 20,
    exhausted: false,
    slowMs: 0,
  };
}

export class SceneController {
  readonly game: SceneGame;
  readonly seed: number;
  readonly seconds: number;
  readonly startTick: number;
  readonly centerX: number;
  readonly centerY: number;

  private readonly actorDefs: ActorDef[];
  private readonly lootBase: LootRec[];
  private frames: Uint8Array[] = [];
  private eventsByFrame: string[][] = [];
  private frameCount = 0;
  private baseTick: number;
  private currentTick: number;
  private frameIndex = 0;
  private ticksEmitted = 0;
  private simMs = 0;
  private lastEmitSim = 0;
  private begun = false;
  private running = false;
  private rafId = 0;
  private bridge: SceneBridge | null = null;

  constructor(game: SceneGame, options?: SceneOptions) {
    if (options?.version !== undefined && options.version !== SCENE_VERSION) {
      throw new Error(`scene: unsupported version ${options.version} (expected ${SCENE_VERSION})`);
    }
    this.game = game;
    this.seed = (options?.seed ?? SCENE_DEFAULT_SEED) | 0;
    this.seconds = Math.max(1, options?.seconds ?? SCENE_DEFAULT_SECONDS);
    this.startTick = Math.max(0, Math.floor(options?.startTick ?? SCENE_DEFAULT_START_TICK));
    this.centerX = options?.centerX ?? SCENE_CENTER_X;
    this.centerY = options?.centerY ?? SCENE_CENTER_Y;
    this.baseTick = this.startTick;
    this.currentTick = this.startTick - 1;
    this.actorDefs = makeActorDefs(this.seed);
    this.lootBase = makeLoot(this.seed, this.centerX, this.centerY);
    this.rebuildFrames();
  }

  private rebuildFrames(): void {
    const frames: Uint8Array[] = [];
    const events: string[][] = [];
    const frameCount = Math.max(1, Math.round(this.seconds * TICK_HZ));
    const pxDue: string[][] = Array.from({ length: frameCount }, () => []);
    const defs = this.actorDefs;
    let nextShotId = 10_000 + mod(this.seed, 1000);

    for (let f = 0; f < frameCount; f++) {
      const t = (f * TICK_MS) / 1000;
      const tick = this.baseTick + f;
      const own = ownAt(f, tick, this.seed, this.centerX, this.centerY);
      const players = playersAt(defs, f, t, this.centerX, this.centerY);
      const vehicles = vehiclesAt(t, this.centerX, this.centerY);
      const snap: SnapshotData = { own, players, loot: this.lootBase, vehicles };
      frames.push(encodeSnapshot(snap));

      const evs: string[] = [];
      for (const due of pxDue[f]!) evs.push(due);

      // Two scripted server shots per tick (pellets follow GUNS[weapon].pellets).
      for (let j = 0; j < 2; j++) {
        const idx = mod(f * 2 + j * 7 + this.seed, defs.length);
        const def = defs[idx]!;
        const pos = actorPosAt(def, t, idx, this.centerX, this.centerY);
        const ownPos = ownPosAt(t, this.centerX, this.centerY);
        const gun = def.gun;
        const g = GUNS[gun] ?? GUNS[1]!;
        const aim = Math.atan2(ownPos.y - pos.y, ownPos.x - pos.x) +
          (rand01(this.seed, f, j, 3) - 0.5) * 0.6;
        const pellets = Math.max(1, g.pellets);
        const angles: number[] = [];
        for (let k = 0; k < pellets; k++) {
          angles.push(qAng(aim + g.spread * (rand01(this.seed, f, j, k + 11) * 2 - 1)));
        }
        const shotId = nextShotId;
        nextShotId += 16;
        const sx = Math.round(pos.x);
        const sy = Math.round(pos.y);
        evs.push(JSON.stringify({
          t: 'sh', i: shotId, o: def.id, w: gun, x: sx, y: sy, a: angles, q: tick,
        }));
        const delay = 2 + (hash32(this.seed, f, j, 5) % 3);
        const targetFrame = f + delay;
        if (targetFrame < frameCount) {
          const maxDist = Math.max(1, Math.floor(g.range));
          const dist = Math.min(g.range, 120 + (hash32(this.seed, f, j, 6) % maxDist));
          const ix = Math.round(sx + Math.cos(aim) * dist);
          const iy = Math.round(sy + Math.sin(aim) * dist);
          pxDue[targetFrame]!.push(JSON.stringify({ t: 'px', i: shotId, x: ix, y: iy }));
        }
      }

      if (f % 9 === 4) {
        const idx = mod(f + this.seed, defs.length);
        evs.push(JSON.stringify({ t: 'sw', p: defs[idx]!.id, w: 0 }));
      }
      if (f % 120 === 70) {
        const kIdx = hash32(this.seed, f, 1) % defs.length;
        let vIdx = hash32(this.seed, f, 2) % (defs.length - 1);
        if (vIdx >= kIdx) vIdx++;
        const killer = defs[kIdx]!;
        const victim = defs[vIdx]!;
        evs.push(JSON.stringify({
          t: 'kill', kid: killer.id, kn: `Foe${killer.id}`,
          vid: victim.id, vn: `Foe${victim.id}`, w: killer.gun,
        }));
      }
      events.push(evs);
    }

    this.frames = frames;
    this.eventsByFrame = events;
    this.frameCount = frameCount;
  }

  private resolveBridge(): SceneBridge {
    const g = this.game;
    const handlers = g.net?.handlers;
    const text = typeof g.onNetText === 'function'
      ? g.onNetText.bind(g)
      : typeof handlers?.onText === 'function' ? handlers.onText.bind(handlers) : null;
    const binary = typeof g.onNetBinary === 'function'
      ? g.onNetBinary.bind(g)
      : typeof handlers?.onBinary === 'function' ? handlers.onBinary.bind(handlers) : null;
    if (!text || !binary) {
      throw new Error('scene: game has no onNetBinary/onNetText (or net.handlers) networking bridge');
    }
    return { text, binary };
  }

  private installWelcome(): void {
    const g = this.game;
    if (g.mode !== undefined) g.mode = 'playing';
    if (g.wantPlay !== undefined) g.wantPlay = false;
    const roster = [{ id: 1, name: 'BenchMe', team: '', skin: [0, 0, 0, 0] as Skin }];
    for (const a of this.actorDefs) roster.push({ id: a.id, name: `Foe${a.id}`, team: '', skin: a.skin });
    this.bridge!.text(JSON.stringify({
      t: 'welcome',
      v: PROTOCOL_VERSION,
      id: 1,
      room: 'bench',
      capacity: 24,
      tickHz: TICK_HZ,
      roster,
      career: { kills: 10, deaths: 5, wins: 2, matches: 20 },
      admin: false,
    }));
  }

  /** Install welcome + first snapshot/events without starting the rAF driver. */
  begin(): this {
    if (this.begun) return this;
    this.bridge = this.resolveBridge();
    this.installWelcome();
    this.simMs = 0;
    this.lastEmitSim = 0;
    this.frameIndex = 0;
    this.ticksEmitted = 0;
    this.begun = true;
    this.emitNext();
    return this;
  }

  private emitNext(): void {
    if (this.frameIndex >= this.frameCount) {
      this.baseTick += this.frameCount;
      this.rebuildFrames();
      this.frameIndex = 0;
    }
    const idx = this.frameIndex;
    const frame = this.frames[idx]!;
    const evs = this.eventsByFrame[idx]!;
    this.bridge!.binary(frame);
    for (let i = 0; i < evs.length; i++) this.bridge!.text(evs[i]!);
    this.currentTick = this.baseTick + idx;
    this.frameIndex++;
    this.ticksEmitted++;
  }

  /**
   * Advance the virtual scene clock by dtMs and inject every snapshot tick that becomes due.
   * Content is chosen by frame/tick index/seed, so calling with a fixed dt is deterministic.
   * Returns the number of ticks emitted.
   */
  advance(dtMs: number): number {
    if (!this.begun) this.begin();
    const dt = Number.isFinite(dtMs) ? Math.max(0, dtMs) : 0;
    this.simMs += dt;
    let emitted = 0;
    while (this.simMs - this.lastEmitSim >= TICK_MS - 1e-9 && emitted < 1000) {
      this.lastEmitSim += TICK_MS;
      this.emitNext();
      emitted++;
    }
    if (emitted >= 1000) this.lastEmitSim = this.simMs;
    return emitted;
  }

  /**
   * Start the frame-indexed driver: each requestAnimationFrame advances by a fixed virtual step
   * (default 1/60 s), not by wall-clock timers. Call stop() (or use begin()/advance()) to drive
   * manually, e.g. for a paced-144 work-budget loop.
   */
  start(options?: { stepMs?: number }): this {
    this.begin();
    if (this.running) return this;
    const raf = (globalThis as { requestAnimationFrame?: (cb: FrameRequestCallback) => number }).requestAnimationFrame;
    if (typeof raf !== 'function') return this;
    const stepMs = options?.stepMs ?? 1000 / 60;
    this.running = true;
    const tick = (): void => {
      if (!this.running) return;
      this.advance(stepMs);
      this.rafId = raf(tick);
    };
    this.rafId = raf(tick);
    return this;
  }

  stop(): this {
    this.running = false;
    if (this.rafId !== 0) {
      const cancel = (globalThis as { cancelAnimationFrame?: (id: number) => void }).cancelAnimationFrame;
      if (typeof cancel === 'function') cancel(this.rafId);
      this.rafId = 0;
    }
    return this;
  }

  reset(): this {
    this.stop();
    this.begun = false;
    this.simMs = 0;
    this.lastEmitSim = 0;
    this.frameIndex = 0;
    this.ticksEmitted = 0;
    this.baseTick = this.startTick;
    this.currentTick = this.startTick - 1;
    this.rebuildFrames();
    return this;
  }

  /** Counts observed on the live Game (tolerant of minor private/public field renames). */
  counts(): SceneCounts {
    const g = this.game;
    const snaps = Array.isArray(g.snaps) ? g.snaps : [];
    const latest = snaps.length > 0
      ? (snaps[snaps.length - 1] as { players?: unknown[]; loot?: unknown[]; vehicles?: unknown[] })
      : null;
    const actors = Array.isArray(g.lastViewActors)
      ? g.lastViewActors.length
      : Math.max(0, (latest?.players?.length ?? 1) - 1);
    const loot = Array.isArray(latest?.loot) ? latest.loot.length : 0;
    const vehicles = Array.isArray(latest?.vehicles) ? latest.vehicles.length : 0;
    const fx = g.fx;
    const particles = Array.isArray(fx?.particles) ? fx.particles.length : 0;
    const bullets = fx?.bullets && typeof (fx.bullets as { size?: unknown }).size === 'number'
      ? (fx.bullets as { size: number }).size
      : 0;
    const floaters = Array.isArray(fx?.floaters) ? fx.floaters.length : 0;
    const own = g.own;
    const renderer = g.renderer;
    const canvas = renderer?.canvas;
    return {
      actors,
      loot,
      vehicles,
      particles,
      bullets,
      floaters,
      snaps: snaps.length,
      ownState: own && typeof own.state === 'number' ? own.state : null,
      ownHp: own && typeof own.hp === 'number' ? own.hp : null,
      matchPhase: own && typeof own.matchPhase === 'number' ? own.matchPhase : null,
      canvasWidth: typeof canvas?.width === 'number' ? canvas.width : 0,
      canvasHeight: typeof canvas?.height === 'number' ? canvas.height : 0,
      dpr: typeof renderer?.dpr === 'number' ? renderer.dpr : 0,
      dprCap: typeof renderer?.dprCap === 'number' ? renderer.dprCap : 0,
    };
  }

  info(): SceneInfo {
    return {
      id: SCENE_ID,
      version: SCENE_VERSION,
      seed: this.seed,
      sceneActors: SCENE_ACTORS,
      remoteActors: SCENE_REMOTE_ACTORS,
      frames: this.frameCount,
      frameIndex: this.frameIndex,
      ticksEmitted: this.ticksEmitted,
      tick: this.currentTick,
      simMs: this.simMs,
      running: this.running,
      center: { x: this.centerX, y: this.centerY },
    };
  }
}

export function createScene(game: SceneGame, options?: SceneOptions): SceneController {
  return new SceneController(game, options);
}

export interface SceneGlobalApi {
  id: string;
  version: number;
  createScene: typeof createScene;
}

export function installSceneGlobal(host?: { __foesScene?: SceneGlobalApi }): SceneGlobalApi {
  const api: SceneGlobalApi = { id: SCENE_ID, version: SCENE_VERSION, createScene };
  let target = host;
  if (!target && typeof window !== 'undefined') target = window as unknown as { __foesScene?: SceneGlobalApi };
  if (target) target.__foesScene = api;
  return api;
}

if (typeof window !== 'undefined') installSceneGlobal(window as unknown as { __foesScene?: SceneGlobalApi });
