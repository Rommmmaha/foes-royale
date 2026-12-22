// PixiJS world renderer in the Foes.io look: bright #768F5A grass with 48px grid, soft painterly
// light, scalloped two-tone trees, chunky #454545 outlines, chibi soldiers with floating
// green/red HP bars, red out-of-zone tint, white house icons on the dark minimap and cartoony
// world props. Procedural art is still painted into offscreen canvases; PixiJS owns the scene
// graph, compositing and GPU presentation. World z-order (bottom→top): cached terrain chunks →
// loot → vehicles (with seated driver + name) → aim cone → players (Y-sorted) → walls & crates →
// trees (Y-sorted canopy layer) → dropping players/parachutes → storm tint/zone preview → bullets,
// particles and floating combat text → screen-space crosshair ring and hitmarker.

// CSP-safe PixiJS shader/uniform polyfills (no eval / new Function under the app's strict CSP).
import 'pixi.js/unsafe-eval';
import {
  autoDetectRenderer, Container, Graphics, Sprite, Texture, type Renderer as PixiRenderer,
} from 'pixi.js';
import { GUNS, GUN_COUNT, LOOT, ST_ACTIVE, ST_DROPPING, VEHICLE_JEEP, WORLD_H, WORLD_W } from '../shared/config';
import {
  BUILDING_CITY, BUILDING_MILITARY, BUILDING_RUIN, BUILDING_SHACK, BUILDING_WAREHOUSE,
  getMap, mulberry32, type Building, type GameMap,
} from '../shared/mapgen';
import { clamp } from '../shared/physics';
import type { LootRec, VehicleRec } from '../shared/protocol';
import { DEFAULT_SKIN, type Skin } from '../shared/skin';
import { drawAvatarLocal, type AvatarLook } from './avatar';
import { BULLET_FILL, BULLET_OUTLINE, Fx } from './fx';
import { BIOMES, BIOME_SNOW, biomeAt } from '../shared/biomes';
import { EMPTY_SPRITES, getSprites, getVehicleSprite, vehicleDriverOffset, type Sprites } from './sprites';
import type { SpriteImage } from './canvas-factory';
import { paintTree } from './trees';

const TAU = Math.PI * 2;
const INK = '#454545';
const INK_HEX = 0x454545;
const GRID_STEP = 48;

export interface ActorView {
  id: number;
  name: string;
  x: number;
  y: number;
  ang: number;
  hpFrac: number;
  armorFrac: number;
  state: number; // PLAYER_ST_*
  weapon: number; // 0 fists, 1..8 gun
  dropProgress: number; // 0..1 while dropping
  color: string;
  skin: Skin;
  hitAge: number; // seconds since last damage tick, 99 if none
  swingAge: number; // seconds since this actor's last fist swing, 99 if none/old
  punchRight: boolean; // which hand throws the current fist swing (alternates from the right)
  slowed: boolean; // punch slow debuff active
}

export interface MeView {
  id: number;
  name: string;
  x: number;
  y: number;
  ang: number;
  state: number; // ST_*
  dropMs: number;
  dropTotalMs: number;
  weapon: number; // held gun id or 0 (fists)
  skin: Skin;
  vehicleId: number; // 0 = on foot
  hpFrac: number;
  armorFrac: number;
  ammoFrac: number; // current magazine / gun capacity (0 for fists)
  reloadFrac: number; // 0 none, else 0..1 elapsed
  healFrac: number; // 0 none, else 0..1 elapsed
  healType: number;
  swingAge: number; // seconds since own fist swing, 99 if none
  punchRight: boolean; // which hand throws the current fist swing (alternates from the right)
  hitAge: number;
  slowed: boolean; // punch slow debuff active
}

export interface ZoneDraw {
  cx: number;
  cy: number;
  cr: number;
  tx: number;
  ty: number;
  tr: number;
}

export interface WorldView {
  now: number;
  renderMs: number; // server render-timeline clock (remote actors + bullets live here)
  camX: number;
  camY: number;
  zoom: number;
  me: MeView | null;
  actors: ActorView[];
  loot: LootRec[];
  vehicles: VehicleRec[];
  zone: ZoneDraw;
  showStorm: boolean;
  showZoneTarget: boolean;
  aimRing: { x: number; y: number; frac: number } | null; // crosshair cooldown ring (CSS px, 0..1)
  hitmarker: { x: number; y: number; age: number } | null; // instant outgoing-damage cue (CSS px, age s)
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, Math.min(w, h) / 2));
}

interface CharDraw {
  x: number; y: number; ang: number; skin: Skin; name: string; weapon: number;
  hpFrac: number; armorFrac: number; ammoFrac: number; isSelf: boolean; slowed: boolean;
  dropping: boolean; dropProgress: number; hitAge: number; swingAge: number; punchRight: boolean;
  reloadFrac: number; healFrac: number; healType: number;
}

/** Respect prefers-reduced-motion on the canvas too: no shake, pulses or scrolling dashes. */
const REDUCED_MOTION = typeof window !== 'undefined' && typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function softPatch(color: [number, number, number], peak: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const x = c.getContext('2d');
  if (!x) return c;
  const g = x.createRadialGradient(128, 128, 4, 128, 128, 126);
  g.addColorStop(0, `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${peak})`);
  g.addColorStop(0.55, `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${peak * 0.55})`);
  g.addColorStop(1, `rgba(${color[0]}, ${color[1]}, ${color[2]}, 0)`);
  x.fillStyle = g;
  x.fillRect(0, 0, 256, 256);
  return c;
}

function makeCanvas(w: number, h: number): { c: HTMLCanvasElement; x: CanvasRenderingContext2D } | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.ceil(w));
  c.height = Math.max(1, Math.ceil(h));
  const x = c.getContext('2d');
  return x ? { c, x } : null;
}

function textureFrom(src: SpriteImage, resolution = 1): Texture {
  return Texture.from({ resource: src, resolution }, true);
}

function parseColor(css: string): { color: number; alpha: number } {
  const s = css.trim();
  if (s.startsWith('#')) {
    const h = s.slice(1);
    if (h.length === 3) {
      const r = parseInt(h[0]! + h[0]!, 16);
      const g = parseInt(h[1]! + h[1]!, 16);
      const b = parseInt(h[2]! + h[2]!, 16);
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return { color: (r << 16) | (g << 8) | b, alpha: 1 };
    } else {
      const n = parseInt(h, 16);
      if (Number.isFinite(n)) return { color: n & 0xffffff, alpha: 1 };
    }
  }
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(s);
  if (m) {
    const r = Math.round(Number(m[1])) & 255;
    const g = Math.round(Number(m[2])) & 255;
    const b = Math.round(Number(m[3])) & 255;
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    return { color: (r << 16) | (g << 8) | b, alpha: Number.isFinite(a) ? a : 1 };
  }
  return { color: 0xffffff, alpha: 1 };
}

function domePath(g: Graphics, cx: number, cy: number, rx: number, ry: number): void {
  g.moveTo(cx - rx, cy);
  g.bezierCurveTo(cx - rx, cy - ry * 1.3333, cx + rx, cy - ry * 1.3333, cx + rx, cy);
  g.closePath();
}

function addEllipseStripe(
  g: Graphics, cx: number, cy: number, rx: number, ry: number, x0: number, x1: number, color: number,
): void {
  const n = 8;
  g.moveTo(cx + x0, cy);
  for (let i = 1; i <= n; i++) {
    const x = x0 + (x1 - x0) * (i / n);
    const yy = cy - ry * Math.sqrt(Math.max(0, 1 - (x / rx) * (x / rx)));
    g.lineTo(cx + x, yy);
  }
  g.lineTo(cx + x1, cy);
  g.closePath();
  g.fill({ color });
}

function addDashedLine(
  g: Graphics, x0: number, y0: number, x1: number, y1: number, dash: number, gap: number, offset: number,
): void {
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len <= 0) return;
  const ux = (x1 - x0) / len;
  const uy = (y1 - y0) / len;
  const period = dash + gap;
  let d = -(((offset % period) + period) % period);
  for (; d < len; d += period) {
    const s = Math.max(0, d);
    const e = Math.min(len, d + dash);
    if (e <= s) continue;
    g.moveTo(x0 + ux * s, y0 + uy * s).lineTo(x0 + ux * e, y0 + uy * e);
  }
}

function addDashedCircle(
  g: Graphics, cx: number, cy: number, r: number, dash: number, gap: number, offset: number,
): void {
  const circ = TAU * r;
  const period = dash + gap;
  let d = -(((offset % period) + period) % period);
  for (; d < circ; d += period) {
    const s = Math.max(0, d);
    const e = Math.min(circ, d + dash);
    if (e <= s) continue;
    const a0 = s / r;
    const a1 = e / r;
    g.moveTo(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r).arc(cx, cy, r, a0, a1);
  }
}

const TERRAIN_TILE = 512;
const TERRAIN_TILE_MAX = 48;
const ART_SCALE = 2;
const TEXT_SCALE = 3;
const AV_X0 = -52;
const AV_Y0 = -55;
const AV_H = 110;
// Rightmost visible avatar extent per weapon id (0 = fists including the punch arc); measured
// across all costumes/tones/gloves so sprite bounds never clip guns or headgear.
const AV_X1 = [72, 79, 72, 105, 109, 112, 82, 114, 81];
// Visible canopy bounds per biome tree design in paintTree's 260-unit space (small padding).
const TREE_CROP = { x: 20, y: 28, w: 220, h: 216 };
const TREE_CROP_BY_VARIANT: Record<number, { x: number; y: number; w: number; h: number }> = {
  2: { x: 37, y: 40, w: 188, h: 192 },
  5: { x: 31, y: 43, w: 195, h: 192 },
  6: { x: 26, y: 30, w: 210, h: 210 },
  8: { x: 30, y: 36, w: 191, h: 192 },
  10: { x: 34, y: 39, w: 194, h: 194 },
  11: { x: 19, y: 28, w: 220, h: 213 },
  12: { x: 24, y: 28, w: 210, h: 213 },
  13: { x: 24, y: 28, w: 212, h: 214 },
};
const NAME_H = 44;

interface AvatarTex { tex: Texture; x: number; y: number; w: number; h: number }
interface VehicleTex { tex: Texture; x0: number; y0: number; w: number; h: number }
interface ParticleTex { dot: Texture; square: Texture; ring: Texture; flash: Texture; streak: Texture }

interface ActorDisplay {
  root: Container;
  parachute: Graphics;
  avatar: Sprite;
  flash: Sprite;
  slowed: Graphics;
  reloadHalo: Graphics;
  healHalo: Graphics;
  healthBar: Sprite;
  name: Sprite;
  avatarTex: Texture | null;
  avatarBounds: AvatarTex | null;
  nameTex: Texture | null;
  healthTex: Texture | null;
  parent: 'player' | 'drop' | null;
}

interface VehicleDisplay {
  root: Container;
  body: Sprite;
  driver: Sprite;
  label: Sprite;
  bodyType: number;
  driverTex: Texture | null;
  driverBounds: AvatarTex | null;
  labelTex: Texture | null;
}

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  readonly fx: Fx;
  private map: GameMap = getMap();
  private sprites: Sprites = EMPTY_SPRITES;
  private mapCache = new Map<string, HTMLCanvasElement>();
  private patches: { x: number; y: number; r: number; dark: boolean }[] = [];
  private patchLight: HTMLCanvasElement[] = [];
  private patchDark: HTMLCanvasElement[] = [];
  /** Backing-store resolution cap (CSS px multiplier); default allows native HiDPI rendering. */
  dprCap = 4;
  w = 0;
  h = 0;
  dpr = 1;
  private resizePending = false;
  private worldZoom = 1;
  private vx0 = 0;
  private vx1 = 0;
  private vy0 = 0;
  private vy1 = 0;
  private spriteBakeScale = 0;
  private bakeScaleReady = false;
  private avatarBakeScale = 0;
  private remoteDrivers = new Set<number>();
  private charScratch: CharDraw = {
    x: 0, y: 0, ang: 0, skin: DEFAULT_SKIN, name: '', weapon: 0, hpFrac: 1, armorFrac: 0, ammoFrac: 0,
    isSelf: false, slowed: false, dropping: false, dropProgress: 1, hitAge: 99, swingAge: 99,
    punchRight: true, reloadFrac: 0, healFrac: 0, healType: 0,
  };

  // ---- PixiJS scene ----
  private pixiRenderer: PixiRenderer | null = null;
  private pixiStarted = false;
  private pixiFailed = false;
  private ready = false;
  private pendingView: WorldView | null = null;
  private stage: Container | null = null;
  private world: Container | null = null;
  private terrainLayer: Container | null = null;
  private lootLayer: Container | null = null;
  private landingGfx: Graphics | null = null;
  private vehiclesLayer: Container | null = null;
  private aimGfx: Graphics | null = null;
  private playerLayer: Container | null = null;
  private wallsLayer: Container | null = null;
  private treesLayer: Container | null = null;
  private dropLayer: Container | null = null;
  private stormGfx: Graphics | null = null;
  private bulletsLayer: Container | null = null;
  private particlesLayer: Container | null = null;
  private floatersLayer: Container | null = null;
  private aimRingGfx: Graphics | null = null;
  private hitmarkerGfx: Graphics | null = null;

  // ---- texture + display caches ----
  private deferredDestroy: Texture[] = [];
  private terrainCache = new Map<string, Texture>();
  private terrainSprites = new Map<string, Sprite>();
  private terrainKey = '';
  private terrainTilePx = 0;
  private lootTextures = new Map<string, Texture>();
  private lootSprites = new Map<number, Sprite>();
  private avatarCache = new Map<string, AvatarTex>();
  private nameCache = new Map<string, Texture>();
  private healthBarCache = new Map<string, Texture>();
  private rectCache = new Map<string, Texture>();
  private treeTextures = new Map<number, Texture>();
  private vehicleTextures = new Map<number, VehicleTex>();
  private bulletTextures = new Map<string, Texture>();
  private floaterTextures = new Map<string, Texture>();
  private particleTex: ParticleTex | null = null;
  private measureCtx: CanvasRenderingContext2D | null = null;
  private wallSprites: { sprite: Sprite; x: number; y: number; w: number; h: number }[] = [];
  private treeSprites: { sprite: Sprite; x: number; y: number }[] = [];
  private actorDisplays = new Map<number, ActorDisplay>();
  private meDisplay: ActorDisplay | null = null;
  private vehicleDisplays = new Map<number, VehicleDisplay>();
  private bulletPool: Sprite[] = [];
  private particlePool: Sprite[] = [];
  private floaterPool: Sprite[] = [];

  constructor(canvas: HTMLCanvasElement, fx: Fx, deferSprites = false) {
    this.canvas = canvas;
    this.fx = fx;
    if (!deferSprites) this.sprites = getSprites();
    const rand = mulberry32(0xdecaf1);
    // Soft mottled patches, evenly seeded per biome quadrant (clipped to their corner when drawn).
    for (let b = 0; b < 4; b++) {
      const x0 = (b & 1) ? WORLD_W / 2 : 0;
      const y0 = (b & 2) ? WORLD_H / 2 : 0;
      for (let i = 0; i < 11; i++) {
        this.patches.push({
          x: x0 + rand() * (WORLD_W / 2), y: y0 + rand() * (WORLD_H / 2),
          r: 240 + rand() * 360, dark: rand() < 0.45,
        });
      }
      this.patchLight[b] = softPatch(BIOMES[b]!.patchLight, 0.16);
      this.patchDark[b] = softPatch(BIOMES[b]!.patchDark, 0.15);
    }
    this.applyResize();
    this.watchDpr();
    if (typeof document !== 'undefined' && document.fonts && 'ready' in document.fonts) {
      void document.fonts.ready.then(() => {
        this.clearTextureCache(this.nameCache);
        this.clearTextureCache(this.floaterTextures);
      }).catch(() => {});
    }
    if (typeof HTMLCanvasElement !== 'undefined' && canvas instanceof HTMLCanvasElement) {
      void this.initPixi();
    } else {
      this.pixiFailed = true;
    }
  }

  setSprites(sprites: Sprites): void {
    this.sprites = sprites;
    this.clearTerrain();
    this.clearTextureCache(this.lootTextures);
  }

  /** Pin the backing-store scale (perf bench / testing). Default renders at native devicePixelRatio. */
  setDprCap(cap: number): void {
    if (cap === this.dprCap) return;
    this.dprCap = cap;
    this.resize();
  }

  /** Coalesce resize/DPR changes to the start of the next rendered frame. */
  resize(): void {
    this.resizePending = true;
  }

  private applyResize(): void {
    this.resizePending = false;
    const w = Math.max(320, window.innerWidth);
    const h = Math.max(240, window.innerHeight);
    const dpr = Math.min(this.dprCap, window.devicePixelRatio || 1);
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    if (this.pixiRenderer) {
      this.pixiRenderer.resize(w, h, dpr);
    } else {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.clearTerrain();
  }

  private async initPixi(): Promise<void> {
    if (this.pixiStarted) return;
    this.pixiStarted = true;
    try {
      const renderer = await autoDetectRenderer({
        canvas: this.canvas,
        width: this.w,
        height: this.h,
        resolution: this.dpr,
        autoDensity: true,
        antialias: false,
        backgroundColor: '#5c8b90',
        backgroundAlpha: 1,
        preference: ['webgl', 'canvas'],
        gcActive: false,
      });
      this.pixiRenderer = renderer;
      this.buildStage();
      renderer.resize(this.w, this.h, this.dpr);
      this.ready = true;
      const pending = this.pendingView;
      this.pendingView = null;
      if (pending) this.drawWorld(pending);
    } catch (err) {
      this.pixiFailed = true;
      console.warn('PixiJS renderer unavailable', err);
    }
  }

  private buildStage(): void {
    const stage = new Container();
    const world = new Container();
    this.stage = stage;
    this.world = world;
    stage.addChild(world);

    this.terrainLayer = new Container();
    this.lootLayer = new Container();
    this.landingGfx = new Graphics();
    this.landingGfx.visible = false;
    this.vehiclesLayer = new Container();
    this.vehiclesLayer.sortableChildren = true;
    this.aimGfx = new Graphics();
    this.playerLayer = new Container();
    this.playerLayer.sortableChildren = true;
    this.wallsLayer = new Container();
    this.treesLayer = new Container();
    this.dropLayer = new Container();
    this.dropLayer.sortableChildren = true;
    this.stormGfx = new Graphics();
    this.bulletsLayer = new Container();
    this.particlesLayer = new Container();
    this.floatersLayer = new Container();
    this.aimRingGfx = new Graphics();
    this.hitmarkerGfx = new Graphics();
    this.particleTex = this.makeParticleTextures();

    world.addChild(
      this.terrainLayer, this.lootLayer, this.landingGfx, this.vehiclesLayer, this.aimGfx,
      this.playerLayer, this.wallsLayer, this.treesLayer, this.dropLayer, this.stormGfx,
      this.bulletsLayer, this.particlesLayer, this.floatersLayer,
    );
    stage.addChild(this.aimRingGfx, this.hitmarkerGfx);

    this.buildStaticForeground();
  }

  private makeParticleTextures(): ParticleTex | null {
    const dot = makeCanvas(64, 64);
    const square = makeCanvas(64, 64);
    const ring = makeCanvas(128, 128);
    const flash = makeCanvas(128, 128);
    const streak = makeCanvas(128, 32);
    if (!dot || !square || !ring || !flash || !streak) return null;
    dot.x.fillStyle = '#ffffff';
    dot.x.beginPath(); dot.x.arc(32, 32, 32, 0, TAU); dot.x.fill();
    square.x.fillStyle = '#ffffff';
    square.x.fillRect(0, 0, 64, 64);
    ring.x.strokeStyle = '#ffffff';
    ring.x.lineWidth = 16;
    ring.x.beginPath(); ring.x.arc(64, 64, 52, 0, TAU); ring.x.stroke();
    flash.x.fillStyle = 'rgba(255,255,255,0.55)';
    flash.x.beginPath(); flash.x.arc(64, 64, 64, 0, TAU); flash.x.fill();
    flash.x.fillStyle = '#ffffff';
    flash.x.beginPath(); flash.x.arc(64, 64, 34, 0, TAU); flash.x.fill();
    streak.x.fillStyle = '#ffffff';
    streak.x.beginPath(); streak.x.roundRect(0, 0, 128, 32, 16); streak.x.fill();
    return {
      dot: textureFrom(dot.c, 2),
      square: textureFrom(square.c, 2),
      ring: textureFrom(ring.c, 4),
      flash: textureFrom(flash.c, 4),
      streak: textureFrom(streak.c, 4),
    };
  }

  private buildStaticForeground(): void {
    if (!this.wallsLayer || !this.treesLayer) return;
    const walls = this.map.rects;
    for (let i = 0; i < walls.length; i++) {
      const r = walls[i]!;
      const tex = this.rectTexture(r);
      if (!tex) continue;
      const sprite = new Sprite(tex);
      sprite.position.set(r.x - 4, r.y - 4);
      sprite.width = r.w + 8;
      sprite.height = r.h + 8;
      this.wallsLayer.addChild(sprite);
      this.wallSprites.push({ sprite, x: r.x, y: r.y, w: r.w, h: r.h });
    }
    const trees = this.map.trees.map((t, idx) => ({ t, idx })).toSorted((a, b) => a.t.y - b.t.y);
    for (const { t } of trees) {
      const tex = this.treeTexture(t.v);
      if (!tex) continue;
      const sz = 304 * t.s;
      const crop = TREE_CROP_BY_VARIANT[t.v] ?? TREE_CROP;
      const sprite = new Sprite(tex);
      sprite.position.set(
        t.x - sz / 2 + (crop.x / 260) * sz,
        t.y - sz * 0.52 + (crop.y / 260) * sz,
      );
      sprite.width = (crop.w / 260) * sz;
      sprite.height = (crop.h / 260) * sz;
      this.treesLayer.addChild(sprite);
      this.treeSprites.push({ sprite, x: t.x, y: t.y });
    }
  }

  private clearTextureCache(map: Map<string, Texture>): void {
    for (const tex of map.values()) this.deferredDestroy.push(tex);
    map.clear();
  }

  private clearAvatarCache(): void {
    for (const av of this.avatarCache.values()) this.deferredDestroy.push(av.tex);
    this.avatarCache.clear();
  }

  private flushDeferredDestroy(): void {
    if (this.deferredDestroy.length === 0) return;
    for (const tex of this.deferredDestroy) {
      if (!tex.destroyed) tex.destroy(true);
    }
    this.deferredDestroy.length = 0;
  }

  private clearTerrain(): void {
    if (this.terrainLayer) {
      for (const sprite of this.terrainSprites.values()) {
        sprite.removeFromParent();
        sprite.destroy({ texture: false, textureSource: false });
      }
    }
    this.terrainSprites.clear();
    this.clearTextureCache(this.terrainCache);
    this.terrainKey = '';
  }

  private ensureSpriteBakeScale(): void {
    const bakeZoom = Math.max(0.5, Math.round(this.worldZoom * 2) / 2);
    const scale = Math.max(1, Math.min(4, Math.ceil(this.dpr * bakeZoom * 2) / 2));
    if (this.bakeScaleReady && scale === this.spriteBakeScale) return;
    this.bakeScaleReady = true;
    this.spriteBakeScale = scale;
    this.avatarBakeScale = scale;
    this.clearAvatarCache();
  }

  private watchDpr(): void {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const arm = (): void => {
      const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      const onChange = (): void => {
        arm();
        this.resize();
      };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange, { once: true });
      else if (typeof (mq as unknown as { addListener?: (cb: () => void) => void }).addListener === 'function') {
        (mq as unknown as { addListener: (cb: () => void) => void }).addListener(onChange);
      }
    };
    arm();
  }

  // ================= World =================

  private inView(x: number, y: number, m = 0): boolean {
    return x > this.vx0 - m && x < this.vx1 + m && y > this.vy0 - m && y < this.vy1 + m;
  }

  private rectInView(x: number, y: number, ww: number, hh: number, m = 0): boolean {
    return x + ww > this.vx0 - m && x < this.vx1 + m && y + hh > this.vy0 - m && y < this.vy1 + m;
  }

  drawWorld(view: WorldView): void {
    if (this.resizePending) this.applyResize();
    if (!this.ready || !this.pixiRenderer || !this.stage || !this.world) {
      if (!this.pixiFailed) this.pendingView = view;
      return;
    }
    this.flushDeferredDestroy();
    const w = this.w;
    const h = this.h;
    const now = view.now;
    const fx = this.fx;

    // World transform (with tiny screen shake; disabled for prefers-reduced-motion)
    const shake = REDUCED_MOTION ? 0 : fx.shake;
    const camX = view.camX + (shake > 0.05 ? (Math.random() * 2 - 1) * shake : 0);
    const camY = view.camY + (shake > 0.05 ? (Math.random() * 2 - 1) * shake : 0);
    const zoom = view.zoom;
    this.worldZoom = zoom;
    this.ensureSpriteBakeScale();
    const halfW = w / (2 * zoom);
    const halfH = h / (2 * zoom);
    this.vx0 = camX - halfW - 70;
    this.vx1 = camX + halfW + 70;
    this.vy0 = camY - halfH - 70;
    this.vy1 = camY + halfH + 70;

    this.world.position.set(w / 2 - camX * zoom, h / 2 - camY * zoom);
    this.world.scale.set(zoom);

    this.updateTerrainTiles(camX, camY, zoom);
    this.updateLootSprites(view.loot);
    this.updateLandingMarker(view, now);
    this.updateVehicles(view);
    this.updateAimCone(view);
    this.updateCharacters(view);
    this.updateForegroundVisibility();
    this.updateStorm(view, camX, camY, halfW, halfH, now);
    this.updateFx(view);
    this.updateScreenOverlays(view);
    this.pixiRenderer.render(this.stage);
  }

  // ================= Terrain =================

  private updateTerrainTiles(camX: number, camY: number, zoom: number): void {
    const layer = this.terrainLayer;
    if (!layer) return;
    this.ensureTerrainScale(this.dpr, zoom);
    const halfW = this.w / (2 * zoom);
    const halfH = this.h / (2 * zoom);
    const cx0 = Math.floor((camX - halfW) / TERRAIN_TILE);
    const cx1 = Math.floor((camX + halfW) / TERRAIN_TILE);
    const cy0 = Math.floor((camY - halfH) / TERRAIN_TILE);
    const cy1 = Math.floor((camY + halfH) / TERRAIN_TILE);
    const keep = new Set<string>();
    for (let cy = cy0; cy <= cy1; cy++) {
      for (let cx = cx0; cx <= cx1; cx++) {
        const key = `${cx},${cy}`;
        keep.add(key);
        if (this.terrainSprites.has(key)) continue;
        const tex = this.terrainTileTexture(cx, cy);
        if (!tex) continue;
        const sprite = new Sprite(tex);
        sprite.position.set(cx * TERRAIN_TILE, cy * TERRAIN_TILE);
        sprite.width = TERRAIN_TILE;
        sprite.height = TERRAIN_TILE;
        layer.addChild(sprite);
        this.terrainSprites.set(key, sprite);
      }
    }
    for (const [key, sprite] of this.terrainSprites) {
      if (keep.has(key)) continue;
      sprite.removeFromParent();
      sprite.destroy({ texture: false, textureSource: false });
      this.terrainSprites.delete(key);
    }
  }

  private ensureTerrainScale(dpr: number, zoom: number): void {
    const scale = dpr * zoom;
    const key = `${scale.toFixed(4)}`;
    if (this.terrainKey === key) return;
    this.clearTerrain();
    this.terrainKey = key;
    this.terrainTilePx = Math.max(1, Math.ceil(TERRAIN_TILE * scale));
  }

  private terrainTileTexture(cx: number, cy: number): Texture | null {
    const key = `${cx},${cy}`;
    const hit = this.terrainCache.get(key);
    if (hit) return hit;
    if (typeof document === 'undefined') return null;
    const size = this.terrainTilePx;
    const tile = document.createElement('canvas');
    tile.width = size;
    tile.height = size;
    const x = tile.getContext('2d');
    if (!x) return null;
    x.fillStyle = '#5c8b90';
    x.fillRect(0, 0, size, size);
    const tx0 = cx * TERRAIN_TILE;
    const ty0 = cy * TERRAIN_TILE;
    const tx1 = tx0 + TERRAIN_TILE;
    const ty1 = ty0 + TERRAIN_TILE;
    const s = size / TERRAIN_TILE;
    x.setTransform(s, 0, 0, s, -tx0 * s, -ty0 * s);
    x.lineJoin = 'round';
    x.lineCap = 'round';
    this.paintTerrain(x, tx0, ty0, tx1, ty1);
    this.paintTileBase(x, tx0, ty0, tx1, ty1);
    while (this.terrainCache.size >= TERRAIN_TILE_MAX) {
      let evicted = false;
      for (const oldKey of this.terrainCache.keys()) {
        if (this.terrainSprites.has(oldKey)) continue;
        const old = this.terrainCache.get(oldKey)!;
        this.terrainCache.delete(oldKey);
        this.deferredDestroy.push(old);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
    const tex = textureFrom(tile, s);
    this.terrainCache.set(key, tex);
    return tex;
  }

  /** Ground grid lines as visible-range 3 px fillRects (48px cells, #000 at 6.2%). */
  private drawGroundGrid(
    ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number,
    vx0: number, vx1: number, vy0: number, vy1: number,
  ): void {
    const gx0 = Math.max(x0, vx0), gx1 = Math.min(x1, vx1);
    const gy0 = Math.max(y0, vy0), gy1 = Math.min(y1, vy1);
    if (gx0 >= gx1 || gy0 >= gy1) return;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.062)';
    const startX = Math.ceil((gx0 - x0) / GRID_STEP) * GRID_STEP + x0;
    for (let x = startX; x <= gx1; x += GRID_STEP) {
      ctx.fillRect(x - 1.5, gy0, 3, gy1 - gy0);
    }
    const startY = Math.ceil((gy0 - y0) / GRID_STEP) * GRID_STEP + y0;
    for (let y = startY; y <= gy1; y += GRID_STEP) {
      ctx.fillRect(gx0, y - 1.5, gx1 - gx0, 3);
    }
  }

  /** Base props (ponds, building floors, rocks, tiny decor) baked into each terrain chunk. */
  private paintTileBase(ctx: CanvasRenderingContext2D, tx0: number, ty0: number, tx1: number, ty1: number): void {
    const map = this.map;
    ctx.save();
    ctx.beginPath();
    ctx.rect(tx0, ty0, TERRAIN_TILE, TERRAIN_TILE);
    ctx.clip();
    const ponds = map.ponds;
    for (let pi = 0; pi < ponds.length; pi++) {
      const p = ponds[pi]!;
      if (p.x + p.r + 40 < tx0 || p.x - p.r - 40 > tx1 || p.y + p.r + 40 < ty0 || p.y - p.r - 40 > ty1) continue;
      const bd = BIOMES[biomeAt(p.x, p.y)]!;
      ctx.fillStyle = bd.pondOuter;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + 12, 0, TAU);
      ctx.fill();
      ctx.fillStyle = bd.pondInner;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 4.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + 10, 0, TAU);
      ctx.stroke();
      if (biomeAt(p.x, p.y) === BIOME_SNOW) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 4;
        ctx.lineCap = 'round';
        for (let k = 0; k < 3; k++) {
          const a = p.v * 1.7 + k * 2.1 + 0.4;
          const r0 = p.r * 0.2;
          const r1 = p.r * 0.72;
          ctx.beginPath();
          ctx.moveTo(p.x + Math.cos(a) * r0, p.y + Math.sin(a) * r0);
          ctx.lineTo(p.x + Math.cos(a + 0.16) * r1, p.y + Math.sin(a + 0.16) * r1);
          ctx.stroke();
        }
      } else if (bd.pondLily) {
        for (let k = 0; k < 2; k++) {
          const a = p.v * 1.7 + k * 2.6 + 0.6;
          const lx = p.x + Math.cos(a) * p.r * (0.42 + 0.14 * k);
          const ly = p.y + Math.sin(a) * p.r * (0.38 + 0.12 * k);
          ctx.fillStyle = '#6f9a5a';
          ctx.strokeStyle = INK;
          ctx.lineWidth = 3.2;
          ctx.save();
          ctx.translate(lx, ly);
          ctx.rotate(-a * 1.3 + k * 0.9);
          ctx.beginPath();
          ctx.arc(0, 0, 13 + k * 3, 0.35, TAU - 0.15);
          ctx.lineTo(0, 0);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }
    }
    const buildings = map.buildings;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i]!;
      if (b.x + b.w < tx0 || b.x > tx1 || b.y + b.h < ty0 || b.y > ty1) continue;
      this.drawFloor(ctx, b);
    }
    const rocks = map.rocks;
    for (let i = 0; i < rocks.length; i++) {
      const r = rocks[i]!;
      if (r.x + 70 < tx0 || r.x - 70 > tx1 || r.y + 70 < ty0 || r.y - 70 > ty1) continue;
      const set = this.sprites.rocks[r.kind] ?? this.sprites.rocks[2];
      const base = set?.[r.v % set.length];
      if (!base) continue;
      const sz = 88 * clamp(r.r / 18, 0.82, 1.28);
      ctx.drawImage(base as CanvasImageSource, r.x - sz / 2, r.y - sz * 0.5, sz, sz);
    }
    const decor = map.decor;
    for (let i = 0; i < decor.length; i++) {
      const d = decor[i]!;
      if (d.x + 70 < tx0 || d.x - 70 > tx1 || d.y + 70 < ty0 || d.y - 70 > ty1) continue;
      const base = this.sprites.decor[d.b * 4 + d.kind]?.[d.v % 2];
      if (!base) continue;
      const dw = base.w * d.s;
      const dh = base.h * d.s;
      ctx.drawImage(base.c, d.x - dw / 2, d.y - dh / 2, dw, dh);
    }
    ctx.restore();
  }

  /** Static world layers painted into a terrain chunk in world coordinates. */
  private paintTerrain(ctx: CanvasRenderingContext2D, tx0: number, ty0: number, tx1: number, ty1: number): void {
    const map = this.map;
    // Island shelf + four corner biomes
    ctx.fillStyle = '#566b5c';
    rr(ctx, -34, -34, WORLD_W + 68, WORLD_H + 68, 330);
    ctx.fill();
    ctx.strokeStyle = '#3d4f43';
    ctx.lineWidth = 10;
    rr(ctx, -28, -28, WORLD_W + 56, WORLD_H + 56, 326);
    ctx.stroke();
    ctx.save();
    rr(ctx, 0, 0, WORLD_W, WORLD_H, 320);
    ctx.clip();
    for (let b = 0; b < 4; b++) {
      ctx.fillStyle = BIOMES[b]!.ground;
      ctx.fillRect((b & 1) ? WORLD_W / 2 : 0, (b & 2) ? WORLD_H / 2 : 0, WORLD_W / 2, WORLD_H / 2);
    }
    ctx.restore();

    // Big soft mottled patches per biome (clipped to quadrant + rounded island)
    ctx.save();
    rr(ctx, 0, 0, WORLD_W, WORLD_H, 320);
    ctx.clip();
    for (let i = 0; i < this.patches.length; i++) {
      const p = this.patches[i]!;
      if (p.x + p.r < tx0 || p.x - p.r > tx1 || p.y + p.r < ty0 || p.y - p.r > ty1) continue;
      const b = biomeAt(p.x, p.y);
      const spr = (p.dark ? this.patchDark[b] : this.patchLight[b])!;
      ctx.save();
      ctx.beginPath();
      ctx.rect((b & 1) ? WORLD_W / 2 : 0, (b & 2) ? WORLD_H / 2 : 0, WORLD_W / 2, WORLD_H / 2);
      ctx.clip();
      ctx.drawImage(spr, p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
      ctx.restore();
    }
    ctx.restore();

    // Faint 48px world grid, clipped to the rounded island
    ctx.save();
    rr(ctx, 0, 0, WORLD_W, WORLD_H, 320);
    ctx.clip();
    this.drawGroundGrid(ctx, 0, 0, WORLD_W, WORLD_H, tx0, tx1, ty0, ty1);
    ctx.restore();

    // City pavement tint & military base concrete slab
    const city = map.city;
    if (city.x + city.w > tx0 && city.x < tx1 && city.y + city.h > ty0 && city.y < ty1) {
      ctx.fillStyle = 'rgba(126, 124, 98, 0.30)';
      rr(ctx, city.x, city.y, city.w, city.h, 34);
      ctx.fill();
    }
    const base = map.base;
    if (base.x + base.w > tx0 && base.x < tx1 && base.y + base.h > ty0 && base.y < ty1) {
      ctx.fillStyle = '#8d8773';
      rr(ctx, base.x, base.y, base.w, base.h, 10);
      ctx.fill();
      ctx.save();
      rr(ctx, base.x, base.y, base.w, base.h, 10);
      ctx.clip();
      ctx.strokeStyle = 'rgba(69, 69, 69, 0.09)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      for (let x = base.x + 48; x < base.x + base.w; x += 48) { ctx.moveTo(x, base.y); ctx.lineTo(x, base.y + base.h); }
      for (let y = base.y + 48; y < base.y + base.h; y += 48) { ctx.moveTo(base.x, y); ctx.lineTo(base.x + base.w, y); }
      ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 4;
      rr(ctx, base.x, base.y, base.w, base.h, 10);
      ctx.stroke();
    }

    // Cross roads (slate asphalt, pale dashes, dark outlines)
    const rH = map.roads.horiz;
    const rV = map.roads.vert;
    const roadsNear = (rH.y - 12 < ty1 && rH.y + rH.h + 12 > ty0) ||
      (rV.x - 12 < tx1 && rV.x + rV.w + 12 > tx0);
    if (!roadsNear) return;
    ctx.save();
    rr(ctx, 0, 0, WORLD_W, WORLD_H, 320);
    ctx.clip();
    ctx.fillStyle = '#4c5157';
    ctx.fillRect(-20, rH.y - 12, WORLD_W + 40, rH.h + 24);
    ctx.fillRect(rV.x - 12, -20, rV.w + 24, WORLD_H + 40);
    ctx.fillStyle = '#5b6168';
    ctx.fillRect(-20, rH.y, WORLD_W + 40, rH.h);
    ctx.fillRect(rV.x, -20, rV.w, WORLD_H + 40);
    ctx.fillRect(rV.x, rH.y, rV.w, rH.h);
    ctx.fillStyle = '#3c4146';
    ctx.fillRect(-20, rH.y - 3, WORLD_W + 40, 3);
    ctx.fillRect(-20, rH.y + rH.h, WORLD_W + 40, 3);
    ctx.fillRect(rV.x - 3, -20, 3, WORLD_H + 40);
    ctx.fillRect(rV.x + rV.w, -20, 3, WORLD_H + 40);
    ctx.strokeStyle = 'rgba(236, 232, 214, 0.72)';
    ctx.lineWidth = 6;
    ctx.lineCap = 'butt';
    ctx.setLineDash([44, 46]);
    ctx.beginPath();
    ctx.moveTo(-20, rH.y + rH.h / 2); ctx.lineTo(rV.x - 24, rH.y + rH.h / 2);
    ctx.moveTo(rV.x + rV.w + 24, rH.y + rH.h / 2); ctx.lineTo(WORLD_W + 20, rH.y + rH.h / 2);
    ctx.moveTo(rV.x + rV.w / 2, -20); ctx.lineTo(rV.x + rV.w / 2, rH.y - 24);
    ctx.moveTo(rV.x + rV.w / 2, rH.y + rH.h + 24); ctx.lineTo(rV.x + rV.w / 2, WORLD_H + 20);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  private drawFloor(ctx: CanvasRenderingContext2D, b: Building): void {
    const rand = mulberry32(b.x * 31 + b.y * 17);
    let baseCol = '#a9855c';
    if (b.type === BUILDING_WAREHOUSE) baseCol = '#9aa2a3';
    else if (b.type === BUILDING_MILITARY) baseCol = '#b5ad94';
    else if (b.type === BUILDING_SHACK) baseCol = '#7c6647';
    else if (b.type === BUILDING_CITY) baseCol = '#b58a66';
    else if (b.type === BUILDING_RUIN) baseCol = '#8d8c63';
    ctx.fillStyle = baseCol;
    rr(ctx, b.x, b.y, b.w, b.h, 4);
    ctx.fill();
    ctx.save();
    rr(ctx, b.x, b.y, b.w, b.h, 4);
    ctx.clip();
    // A few large, low-contrast warm/cool stains (same calm density as the meadow patches)
    for (let i = 0; i < 4; i++) {
      const px = b.x + 30 + rand() * (b.w - 60);
      const py = b.y + 30 + rand() * (b.h - 60);
      ctx.fillStyle = rand() < 0.55 ? 'rgba(84, 66, 44, 0.09)' : 'rgba(255, 240, 205, 0.09)';
      ctx.beginPath();
      ctx.ellipse(px, py, 36 + rand() * 56, 24 + rand() * 36, rand() * 3, 0, TAU);
      ctx.fill();
    }
    // 48px floor tile grid — same cell size & line language as the meadow grid
    ctx.strokeStyle = 'rgba(69, 69, 69, 0.085)';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    for (let x = b.x + 48; x < b.x + b.w; x += 48) { ctx.moveTo(x, b.y); ctx.lineTo(x, b.y + b.h); }
    for (let y = b.y + 48; y < b.y + b.h; y += 48) { ctx.moveTo(b.x, y); ctx.lineTo(b.x + b.w, y); }
    ctx.stroke();
    if (b.type === BUILDING_RUIN) {
      ctx.fillStyle = 'rgba(118, 143, 90, 0.4)';
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.ellipse(b.x + 30 + rand() * (b.w - 60), b.y + 30 + rand() * (b.h - 60), 24 + rand() * 22, 16 + rand() * 13, rand() * 3, 0, TAU);
        ctx.fill();
      }
    }
    ctx.restore();
    ctx.strokeStyle = 'rgba(69, 69, 69, 0.9)';
    ctx.lineWidth = 3.2;
    rr(ctx, b.x, b.y, b.w, b.h, 4);
    ctx.stroke();
  }

  private drawWallRaw(ctx: CanvasRenderingContext2D, r: { x: number; y: number; w: number; h: number; k: number }): void {
    if (r.k === 1) {
      ctx.fillStyle = '#7d6852';
      rr(ctx, r.x, r.y, r.w, r.h, 5);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3.4;
      rr(ctx, r.x, r.y, r.w, r.h, 5);
      ctx.stroke();
      ctx.save();
      rr(ctx, r.x + 3, r.y + 3, r.w - 6, r.h - 6, 3.4);
      ctx.clip();
      ctx.fillStyle = '#6d5645';
      const alongX = r.w >= r.h;
      if (alongX) {
        for (let y = r.y + 7; y < r.y + r.h - 4; y += 9) ctx.fillRect(r.x + 3, y, r.w - 6, 2.2);
      } else {
        for (let x = r.x + 7; x < r.x + r.w - 4; x += 9) ctx.fillRect(x, r.y + 3, 2.2, r.h - 6);
      }
      ctx.restore();
      ctx.strokeStyle = '#654b48';
      ctx.lineWidth = 3;
      rr(ctx, r.x + 3.4, r.y + 3.4, r.w - 6.8, r.h - 6.8, 3);
      ctx.stroke();
    } else {
      const col = r.k === 2 ? '#8a5d4a' : r.k === 3 ? '#5f6652' : r.k === 4 ? '#575a5b' : '#6f5450';
      const rad = Math.min(6, Math.min(r.w, r.h) * 0.32);
      ctx.fillStyle = col;
      rr(ctx, r.x, r.y, r.w, r.h, rad);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3.2;
      rr(ctx, r.x, r.y, r.w, r.h, rad);
      ctx.stroke();
    }
  }

  // ================= Texture helpers =================

  private rectTexture(r: { x: number; y: number; w: number; h: number; k: number }): Texture | null {
    const key = `${r.k}:${r.w}:${r.h}`;
    const hit = this.rectCache.get(key);
    if (hit) return hit;
    const pad = 4;
    const w = r.w + pad * 2;
    const h = r.h + pad * 2;
    const made = makeCanvas(w * ART_SCALE, h * ART_SCALE);
    if (!made) return null;
    made.x.scale(made.c.width / w, made.c.height / h);
    made.x.translate(-(r.x - pad), -(r.y - pad));
    this.drawWallRaw(made.x, r);
    const tex = textureFrom(made.c, ART_SCALE);
    // Wall sprites live for the whole session (one per map rect), so their textures must never
    // be evicted from the cache while those sprites still reference them.
    this.rectCache.set(key, tex);
    return tex;
  }

  private treeTexture(variant: number): Texture | null {
    const hit = this.treeTextures.get(variant);
    if (hit) return hit;
    const crop = TREE_CROP_BY_VARIANT[variant] ?? TREE_CROP;
    const made = makeCanvas(crop.w * ART_SCALE, crop.h * ART_SCALE);
    if (!made) return null;
    made.x.scale(ART_SCALE, ART_SCALE);
    made.x.translate(-crop.x, -crop.y);
    paintTree(made.x, variant, 260);
    const tex = textureFrom(made.c, ART_SCALE);
    this.treeTextures.set(variant, tex);
    return tex;
  }

  private vehicleTexture(type: number): VehicleTex | null {
    const hit = this.vehicleTextures.get(type);
    if (hit) return hit;
    const body = getVehicleSprite(type, ART_SCALE);
    const tex = textureFrom(body.c, ART_SCALE);
    const entry = { tex, x0: body.x0, y0: body.y0, w: body.w, h: body.h };
    this.vehicleTextures.set(type, entry);
    return entry;
  }

  private lootTexture(kind: number, ang?: number): Texture | null {
    const key = ang !== undefined ? `g:${kind}` : `l:${kind}`;
    const hit = this.lootTextures.get(key);
    if (hit) return hit;
    let tex: Texture | null = null;
    if (ang !== undefined) {
      const g = this.sprites.gunLoot[kind];
      if (g) tex = textureFrom(g.c, 2);
    } else {
      const base = this.sprites.loot[kind];
      if (base) tex = textureFrom(base, 2);
    }
    if (tex) this.lootTextures.set(key, tex);
    return tex;
  }

  private avatarTexture(
    skin: Skin, weapon: number, swingAge: number, punchRight: boolean,
  ): AvatarTex | null {
    if (typeof document === 'undefined') return null;
    const scale = this.spriteBakeScale || 1;
    if (scale !== this.avatarBakeScale) {
      this.avatarBakeScale = scale;
      this.clearAvatarCache();
    }
    const swinging = weapon === 0 && swingAge >= 0 && swingAge < 0.18;
    const swingFrame = swinging ? Math.min(7, Math.floor((swingAge / 0.18) * 8)) : -1;
    const key = `${skin[0]},${skin[1]},${skin[2]}|${weapon}|${punchRight ? 1 : 0}|${swingFrame}`;
    const hit = this.avatarCache.get(key);
    if (hit) return hit;
    if (weapon < 0 || weapon >= AV_X1.length) return null;
    const wWorld = AV_X1[weapon]! - AV_X0;
    const made = makeCanvas(wWorld * scale, AV_H * scale);
    if (!made) return null;
    made.x.scale(scale, scale);
    made.x.translate(-AV_X0, -AV_Y0);
    const look: AvatarLook = {
      skin,
      weapon,
      swingAge: swinging ? ((swingFrame + 0.5) / 8) * 0.18 : 99,
      punchRight,
    };
    drawAvatarLocal(made.x, look);
    const tex = textureFrom(made.c, scale);
    const entry: AvatarTex = { tex, x: AV_X0, y: AV_Y0, w: wWorld, h: AV_H };
    if (this.avatarCache.size >= 64) {
      const oldest = this.avatarCache.keys().next().value;
      if (oldest !== undefined) {
        const old = this.avatarCache.get(oldest);
        this.avatarCache.delete(oldest);
        if (old) this.deferredDestroy.push(old.tex);
      }
    }
    this.avatarCache.set(key, entry);
    return entry;
  }

  private measureContext(): CanvasRenderingContext2D | null {
    if (this.measureCtx) return this.measureCtx;
    const made = makeCanvas(1, 1);
    if (!made) return null;
    this.measureCtx = made.x;
    return this.measureCtx;
  }

  private nameTexture(name: string): Texture | null {
    const hit = this.nameCache.get(name);
    if (hit) return hit;
    const mctx = this.measureContext();
    if (!mctx) return null;
    const s = TEXT_SCALE;
    const fontPx = 27 * s;
    const font = `${fontPx}px GameFont, ui-sans-serif, system-ui, sans-serif`;
    mctx.font = font;
    const textW = mctx.measureText(name).width;
    const w = Math.max(1, Math.ceil(textW + 14 * s));
    const h = Math.max(1, Math.ceil(NAME_H * s));
    const made = makeCanvas(w, h);
    if (!made) return null;
    const x = made.x;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.lineJoin = 'round';
    x.strokeStyle = INK;
    x.font = font;
    x.lineWidth = 8.5 * s;
    x.strokeText(name, w / 2, h / 2);
    x.fillStyle = '#ffffff';
    x.fillText(name, w / 2, h / 2);
    const tex = textureFrom(made.c, s);
    if (this.nameCache.size >= 64) {
      const oldest = this.nameCache.keys().next().value;
      if (oldest !== undefined) {
        const old = this.nameCache.get(oldest);
        this.nameCache.delete(oldest);
        if (old) this.deferredDestroy.push(old);
      }
    }
    this.nameCache.set(name, tex);
    return tex;
  }

  private healthBarTexture(
    hpFrac: number, armorFrac: number, isSelf: boolean, ammoFrac: number, showAmmo: boolean,
  ): Texture | null {
    const hpQ = Math.round(clamp(hpFrac, 0, 1) * 128);
    const armQ = Math.round(clamp(armorFrac, 0, 1) * 128);
    const ammoQ = showAmmo ? Math.round(clamp(ammoFrac, 0, 1) * 64) : -1;
    const key = `${hpQ}|${armQ}|${ammoQ}|${isSelf ? 1 : 0}`;
    const hit = this.healthBarCache.get(key);
    if (hit) return hit;
    const s = TEXT_SCALE;
    const hasArmor = armQ > 0;
    const hasAmmo = isSelf && showAmmo;
    const FRAME_W = 104 * s;
    const FRAME_H = 17 * s;
    const INNER_OFF = 5 * s;
    const INNER_W = FRAME_W - INNER_OFF * 2;
    const INNER_H = 7 * s;
    const h = Math.max(FRAME_H, FRAME_H + 3 * s + (hasArmor ? 8 * s : 0),
      hasAmmo ? FRAME_H + 3 * s + (hasArmor ? 11 * s : 0) + 11 * s : 0);
    const made = makeCanvas(FRAME_W, h);
    if (!made) return null;
    const x = made.x;
    x.fillStyle = INK;
    rr(x, 0, 0, FRAME_W, FRAME_H, 6.5 * s);
    x.fill();
    const frac = hpQ / 128;
    if (frac > 0.001) {
      x.fillStyle = isSelf ? '#8ecc51' : '#cc5151';
      rr(x, INNER_OFF, INNER_OFF, Math.max(0.1, INNER_W * frac), INNER_H, 3 * s);
      x.fill();
    }
    if (hasArmor) {
      const ay = FRAME_H + 3 * s;
      x.fillStyle = INK;
      rr(x, 6 * s, ay, FRAME_W - 12 * s, 8 * s, 4 * s);
      x.fill();
      x.fillStyle = '#6fa3c7';
      rr(x, 9 * s, ay + 2 * s, Math.max(0.1, (FRAME_W - 18 * s) * (armQ / 128)), 4 * s, 2 * s);
      x.fill();
    }
    if (hasAmmo) {
      const ay = FRAME_H + 3 * s + (hasArmor ? 11 * s : 0);
      x.fillStyle = INK;
      rr(x, 6 * s, ay, FRAME_W - 12 * s, 11 * s, 5.5 * s);
      x.fill();
      x.fillStyle = '#4a3324';
      rr(x, 9 * s, ay + 2.5 * s, FRAME_W - 18 * s, 6 * s, 3 * s);
      x.fill();
      const af = Math.max(0, ammoQ) / 64;
      if (af > 0.001) {
        x.fillStyle = '#dd8f3d';
        rr(x, 9 * s, ay + 2.5 * s, Math.max(0.1, (FRAME_W - 18 * s) * af), 6 * s, 3 * s);
        x.fill();
      }
    }
    const tex = textureFrom(made.c, s);
    if (this.healthBarCache.size >= 256) {
      const oldest = this.healthBarCache.keys().next().value;
      if (oldest !== undefined) {
        const old = this.healthBarCache.get(oldest);
        this.healthBarCache.delete(oldest);
        if (old) this.deferredDestroy.push(old);
      }
    }
    this.healthBarCache.set(key, tex);
    return tex;
  }

  private bulletTexture(trail: number, width: number): Texture | null {
    const key = `${trail.toFixed(1)}|${width.toFixed(1)}`;
    const hit = this.bulletTextures.get(key);
    if (hit) return hit;
    const pad = 3;
    const w = trail * 2 + pad * 2;
    const h = width * 2 + pad * 2;
    const made = makeCanvas(w * ART_SCALE, h * ART_SCALE);
    if (!made) return null;
    const x = made.x;
    x.scale(ART_SCALE, ART_SCALE);
    x.translate(w / 2, h / 2);
    x.fillStyle = BULLET_FILL;
    x.strokeStyle = BULLET_OUTLINE;
    x.lineWidth = 3;
    x.beginPath();
    x.roundRect(-trail, -width, trail * 2, width * 2, width);
    x.fill();
    x.stroke();
    const tex = textureFrom(made.c, ART_SCALE);
    this.bulletTextures.set(key, tex);
    return tex;
  }

  private floaterTexture(text: string, color: string, size: number): Texture | null {
    const key = `${text}|${color}|${size}`;
    const hit = this.floaterTextures.get(key);
    if (hit) return hit;
    const measure = this.measureContext();
    if (!measure) return null;
    const s = TEXT_SCALE;
    const fontPx = Math.max(1, Math.round(size * s));
    const lw = Math.max(2, size * s * 0.26);
    const font = `${fontPx}px GameFont, ui-sans-serif, system-ui, sans-serif`;
    measure.font = font;
    const textW = measure.measureText(text).width;
    const pad = Math.ceil(lw) + 4;
    const w = Math.max(1, Math.ceil(textW + pad * 2));
    const h = Math.max(1, Math.ceil(fontPx * 1.5 + pad));
    const made = makeCanvas(w, h);
    if (!made) return null;
    const x = made.x;
    x.textAlign = 'center';
    x.textBaseline = 'middle';
    x.lineJoin = 'round';
    x.font = font;
    x.strokeStyle = INK;
    x.lineWidth = lw;
    x.strokeText(text, w / 2, h / 2);
    x.fillStyle = color;
    x.fillText(text, w / 2, h / 2);
    const tex = textureFrom(made.c, s);
    if (this.floaterTextures.size >= 192) {
      const oldest = this.floaterTextures.keys().next().value;
      if (oldest !== undefined) {
        const old = this.floaterTextures.get(oldest);
        this.floaterTextures.delete(oldest);
        if (old) this.deferredDestroy.push(old);
      }
    }
    this.floaterTextures.set(key, tex);
    return tex;
  }

  // ================= Scene updates =================

  private updateLootSprites(loot: LootRec[]): void {
    const layer = this.lootLayer;
    if (!layer) return;
    const seen = new Set<number>();
    for (let i = 0; i < loot.length; i++) {
      const l = loot[i]!;
      if (!this.inView(l.x, l.y, 50)) continue;
      let sprite = this.lootSprites.get(l.id);
      if (!sprite) {
        sprite = new Sprite();
        layer.addChild(sprite);
        this.lootSprites.set(l.id, sprite);
      }
      if (l.kind >= 1 && l.kind <= GUN_COUNT) {
        const g = this.sprites.gunLoot[l.kind];
        if (!g) continue;
        const tex = this.lootTexture(l.kind, l.ang ?? 0);
        if (!tex) continue;
        sprite.texture = tex;
        sprite.anchor.set(0.5);
        sprite.position.set(l.x, l.y);
        sprite.rotation = l.ang ?? 0;
        sprite.width = g.w;
        sprite.height = g.h;
      } else {
        const sz = l.kind >= LOOT.ARMOR_T1 ? 52 : 46;
        const tex = this.lootTexture(l.kind);
        if (!tex) continue;
        sprite.texture = tex;
        sprite.anchor.set(0.5);
        sprite.position.set(l.x, l.y - 2);
        sprite.rotation = 0;
        sprite.width = sz;
        sprite.height = sz;
      }
      sprite.visible = true;
      seen.add(l.id);
    }
    for (const [id, sprite] of this.lootSprites) {
      if (seen.has(id)) continue;
      sprite.removeFromParent();
      sprite.destroy({ texture: false, textureSource: false });
      this.lootSprites.delete(id);
    }
  }

  private updateLandingMarker(view: WorldView, now: number): void {
    const g = this.landingGfx;
    if (!g) return;
    const me = view.me;
    if (!me || me.state !== ST_DROPPING) {
      g.visible = false;
      return;
    }
    g.visible = true;
    g.clear();
    const mx = me.x;
    const my = me.y;
    const pulse = REDUCED_MOTION ? 0.5 : 0.5 + 0.5 * Math.sin(now / 150);
    const r = 38 + 4 * pulse;
    addDashedCircle(g, mx, my, r, 12, 9, REDUCED_MOTION ? 0 : now / 40);
    g.stroke({ width: 3.5, color: 0xffffff, alpha: 0.9 });
    g.circle(mx, my, 36).fill({ color: 0xffffff, alpha: 0.12 });
  }

  private createVehicleDisplay(): VehicleDisplay | null {
    const layer = this.vehiclesLayer;
    if (!layer) return null;
    const root = new Container();
    const body = new Sprite();
    body.anchor.set(0);
    const driver = new Sprite();
    driver.visible = false;
    root.addChild(body, driver);
    const label = new Sprite();
    label.anchor.set(0.5);
    label.visible = false;
    layer.addChild(root, label);
    return {
      root, body, driver, label, bodyType: -1, driverTex: null, driverBounds: null, labelTex: null,
    };
  }

  private updateVehicles(view: WorldView): void {
    const layer = this.vehiclesLayer;
    if (!layer) return;
    const seen = new Set<number>();
    const actors = view.actors;
    const me = view.me;
    for (let i = 0; i < view.vehicles.length; i++) {
      const v = view.vehicles[i]!;
      if (!this.inView(v.x, v.y, 95)) continue;
      let disp = this.vehicleDisplays.get(v.id);
      if (!disp) {
        const made = this.createVehicleDisplay();
        if (!made) continue;
        disp = made;
        this.vehicleDisplays.set(v.id, disp);
      }
      seen.add(v.id);
      disp.root.visible = true;
      disp.root.position.set(v.x, v.y);
      disp.root.rotation = v.ang;
      disp.root.zIndex = v.y;
      if (disp.bodyType !== v.type) {
        const vt = this.vehicleTexture(v.type);
        if (vt) {
          disp.body.texture = vt.tex;
          disp.body.position.set(vt.x0, vt.y0);
          disp.body.width = vt.w;
          disp.body.height = vt.h;
          disp.bodyType = v.type;
        }
      }
      let dSkin: Skin | null = null;
      let dName = '';
      const isSelfDriver = !!me && me.id === v.driverId && v.driverId !== 0;
      if (v.driverId) {
        if (isSelfDriver) { dSkin = me!.skin; dName = me!.name; }
        else {
          for (let k = 0; k < actors.length; k++) {
            if (actors[k]!.id === v.driverId) { dSkin = actors[k]!.skin; dName = actors[k]!.name; break; }
          }
        }
      }
      if (dSkin) {
        const av = this.avatarTexture(dSkin, 0, 99, true);
        if (av) {
          if (disp.driverTex !== av.tex) {
            disp.driver.texture = av.tex;
            disp.driver.anchor.set(-av.x / av.w, -av.y / av.h);
            disp.driverTex = av.tex;
            disp.driverBounds = av;
          }
          const bounds = disp.driverBounds ?? av;
          disp.driver.position.set(vehicleDriverOffset(v.type), 0);
          disp.driver.scale.set(bounds.w / av.tex.width, bounds.h / av.tex.height);
          disp.driver.visible = true;
        } else {
          disp.driver.visible = false;
        }
      } else {
        disp.driver.visible = false;
      }
      if (dSkin && dName) {
        const nameTex = this.nameTexture(dName);
        if (nameTex) {
          if (disp.labelTex !== nameTex) {
            disp.label.texture = nameTex;
            disp.labelTex = nameTex;
          }
          const halfL = v.type === VEHICLE_JEEP ? 108 : 84;
          const vHalfW = v.type === VEHICLE_JEEP ? 72 : 44;
          const extY = Math.abs(Math.sin(v.ang)) * halfL + Math.abs(Math.cos(v.ang)) * vHalfW;
          disp.label.position.set(v.x, v.y - extY - 42);
          disp.label.zIndex = v.y + 0.01;
          disp.label.visible = true;
        } else {
          disp.label.visible = false;
        }
      } else {
        disp.label.visible = false;
      }
    }
    for (const [id, disp] of this.vehicleDisplays) {
      if (seen.has(id)) continue;
      disp.root.visible = false;
      disp.label.visible = false;
    }
  }

  private updateAimCone(view: WorldView): void {
    const g = this.aimGfx;
    if (!g) return;
    const me = view.me;
    if (!me || me.state !== ST_ACTIVE || me.weapon < 1) {
      g.visible = false;
      return;
    }
    const gun = GUNS[me.weapon];
    if (!gun) {
      g.visible = false;
      return;
    }
    g.visible = true;
    g.clear();
    const mx = me.x;
    const my = me.y;
    const ang = me.ang;
    const half = Math.max(0.012, gun.spread);
    const len = gun.range;
    const thick = clamp(4800 / gun.speed, 1, 2.8);
    g.moveTo(mx, my).arc(mx, my, len, ang - half, ang + half).closePath();
    g.fill({ color: 0xffffff, alpha: 0.04 });
    g.stroke({ width: thick, color: 0xffffff, alpha: 0.24 });
    g.moveTo(mx + Math.cos(ang - half) * len, my + Math.sin(ang - half) * len)
      .arc(mx, my, len, ang - half, ang + half);
    g.stroke({ width: Math.max(0.8, thick * 0.7), color: 0xffffff, alpha: 0.13 });
    g.moveTo(mx + Math.cos(ang) * 46, my + Math.sin(ang) * 46)
      .lineTo(mx + Math.cos(ang) * (len * 0.55), my + Math.sin(ang) * (len * 0.55));
    g.stroke({ width: Math.max(0.8, thick * 0.7), color: 0xffffff, alpha: 0.13 });
  }

  private createActorDisplay(): ActorDisplay | null {
    if (!this.particleTex) return null;
    const root = new Container();
    const parachute = new Graphics();
    parachute.visible = false;
    const avatar = new Sprite();
    const flash = new Sprite(this.particleTex.dot);
    flash.anchor.set(0.5);
    flash.visible = false;
    const slowed = new Graphics();
    slowed.circle(0, 0, 33).stroke({ width: 8, color: INK_HEX, alpha: 0.75 });
    slowed.circle(0, 0, 33).stroke({ width: 4.5, color: 0x8fd8f2 });
    slowed.position.set(0, 1);
    slowed.visible = false;
    const reloadHalo = new Graphics();
    reloadHalo.visible = false;
    const healHalo = new Graphics();
    healHalo.visible = false;
    const healthBar = new Sprite();
    healthBar.anchor.set(0);
    healthBar.position.set(-52, 52);
    healthBar.visible = false;
    const name = new Sprite();
    name.anchor.set(0.5);
    name.visible = false;
    root.addChild(parachute, avatar, flash, slowed, reloadHalo, healHalo, healthBar, name);
    return {
      root, parachute, avatar, flash, slowed, reloadHalo, healHalo, healthBar, name,
      avatarTex: null, avatarBounds: null, nameTex: null, healthTex: null, parent: null,
    };
  }

  private updateCharacters(view: WorldView): void {
    const remoteDrivers = this.remoteDrivers;
    remoteDrivers.clear();
    for (let i = 0; i < view.vehicles.length; i++) {
      const v = view.vehicles[i]!;
      if (v.driverId && !(view.me && view.me.id === v.driverId)) remoteDrivers.add(v.driverId);
    }
    const seen = new Set<number>();
    const actors = view.actors;
    for (let i = 0; i < actors.length; i++) {
      const a = actors[i]!;
      if (remoteDrivers.has(a.id) || !this.inView(a.x, a.y, 95)) continue;
      let disp = this.actorDisplays.get(a.id);
      if (!disp) {
        const made = this.createActorDisplay();
        if (!made) continue;
        disp = made;
        this.actorDisplays.set(a.id, disp);
      }
      const o = this.charScratch;
      o.x = a.x; o.y = a.y; o.ang = a.ang; o.skin = a.skin; o.name = a.name; o.weapon = a.weapon;
      o.hpFrac = a.hpFrac; o.armorFrac = a.armorFrac; o.ammoFrac = 0; o.isSelf = false; o.slowed = a.slowed;
      o.dropping = a.state === ST_DROPPING; o.dropProgress = a.dropProgress; o.hitAge = a.hitAge;
      o.swingAge = a.swingAge; o.punchRight = a.punchRight; o.reloadFrac = 0; o.healFrac = 0; o.healType = 0;
      this.syncCharacter(disp, o);
      seen.add(a.id);
    }
    for (const [id, disp] of this.actorDisplays) {
      if (seen.has(id)) continue;
      disp.root.visible = false;
    }

    if (!this.meDisplay) this.meDisplay = this.createActorDisplay();
    const meDisp = this.meDisplay;
    if (meDisp) {
      const me = view.me;
      if (me && me.vehicleId === 0) {
        const dropping = me.state === ST_DROPPING;
        const o = this.charScratch;
        o.x = me.x; o.y = me.y; o.ang = me.ang; o.skin = me.skin; o.name = me.name; o.weapon = me.weapon;
        o.hpFrac = me.hpFrac; o.armorFrac = me.armorFrac; o.ammoFrac = me.ammoFrac; o.isSelf = true; o.slowed = me.slowed;
        o.dropping = dropping; o.dropProgress = dropping ? clamp(1 - me.dropMs / me.dropTotalMs, 0, 1) : 1;
        o.hitAge = me.hitAge; o.swingAge = me.swingAge; o.punchRight = me.punchRight;
        o.reloadFrac = me.reloadFrac; o.healFrac = me.healFrac; o.healType = me.healType;
        this.syncCharacter(meDisp, o);
      } else {
        meDisp.root.visible = false;
      }
    }
  }

  private syncCharacter(disp: ActorDisplay, o: CharDraw): void {
    const playerLayer = this.playerLayer;
    const dropLayer = this.dropLayer;
    if (!playerLayer || !dropLayer) return;
    const desiredParent: 'player' | 'drop' = o.dropping ? 'drop' : 'player';
    if (disp.parent !== desiredParent) {
      if (disp.parent) disp.root.removeFromParent();
      (desiredParent === 'drop' ? dropLayer : playerLayer).addChild(disp.root);
      disp.parent = desiredParent;
    }
    disp.root.visible = true;
    disp.root.zIndex = o.y + 4;
    const av = this.avatarTexture(o.skin, o.weapon, o.swingAge, o.punchRight);
    if (av) {
      if (disp.avatarTex !== av.tex) {
        disp.avatar.texture = av.tex;
        disp.avatar.anchor.set(-av.x / av.w, -av.y / av.h);
        disp.avatarTex = av.tex;
        disp.avatarBounds = av;
      }
      const bounds = disp.avatarBounds ?? av;
      disp.avatar.visible = true;
      if (o.dropping) {
        const p = clamp(o.dropProgress, 0, 1);
        const bodyY = o.y - (1 - p) * 230;
        const scale = 0.62 + 0.38 * p;
        const cy = -62 * scale;
        const cr = 50 * (0.82 + 0.18 * p);
        disp.root.position.set(o.x, bodyY);
        disp.avatar.position.set(0, 0);
        disp.avatar.rotation = o.ang;
        disp.avatar.scale.set((bounds.w / av.tex.width) * scale, (bounds.h / av.tex.height) * scale);
        const g = disp.parachute;
        g.visible = true;
        g.clear();
        g.moveTo(-cr * 0.82, cy + 2).lineTo(-10 * scale, -16 * scale);
        g.moveTo(cr * 0.82, cy + 2).lineTo(10 * scale, -16 * scale);
        g.stroke({ width: 3, color: INK_HEX, join: 'round' });
        domePath(g, 0, cy, cr, cr * 0.72);
        g.fill({ color: 0xf2e6c8 });
        addEllipseStripe(g, 0, cy, cr, cr * 0.72, -0.48 * cr, -0.14 * cr, 0xd0574a);
        addEllipseStripe(g, 0, cy, cr, cr * 0.72, 0.14 * cr, 0.48 * cr, 0xd0574a);
        domePath(g, 0, cy, cr, cr * 0.72);
        g.stroke({ width: 4, color: INK_HEX, join: 'round' });
        disp.flash.visible = o.hitAge >= 0 && o.hitAge < 0.16;
        if (disp.flash.visible) {
          disp.flash.position.set(0, 0);
          disp.flash.width = 62 * scale;
          disp.flash.height = 62 * scale;
          disp.flash.alpha = (1 - o.hitAge / 0.16) * 0.34;
        }
        disp.slowed.visible = false;
        disp.reloadHalo.visible = false;
        disp.healHalo.visible = false;
        disp.healthBar.visible = false;
        const nameTex = this.nameTexture(o.name);
        if (nameTex) {
          if (disp.nameTex !== nameTex) {
            disp.name.texture = nameTex;
            disp.nameTex = nameTex;
          }
          const dropNameY = cy - cr * 0.72 - 24;
          disp.name.position.set(0, dropNameY);
          disp.name.visible = true;
        } else {
          disp.name.visible = false;
        }
        return;
      }
      disp.root.position.set(o.x, o.y);
      disp.avatar.position.set(0, 0);
      disp.avatar.rotation = o.ang;
      disp.avatar.scale.set(bounds.w / av.tex.width, bounds.h / av.tex.height);
      disp.parachute.visible = false;
    } else {
      disp.avatar.visible = false;
      disp.parachute.visible = false;
    }
    disp.flash.visible = o.hitAge >= 0 && o.hitAge < 0.16;
    if (disp.flash.visible) {
      disp.flash.position.set(0, 0);
      disp.flash.width = 62;
      disp.flash.height = 62;
      disp.flash.alpha = (1 - o.hitAge / 0.16) * 0.34;
    }
    disp.slowed.visible = o.slowed;
    if (o.reloadFrac > 0) {
      disp.reloadHalo.visible = true;
      this.drawHalo(disp.reloadHalo, o.reloadFrac, 0xffffff);
    } else {
      disp.reloadHalo.visible = false;
    }
    if (o.healFrac > 0) {
      disp.healHalo.visible = true;
      this.drawHalo(disp.healHalo, o.healFrac, 0x8ecc51);
    } else {
      disp.healHalo.visible = false;
    }
    const barTex = this.healthBarTexture(o.hpFrac, o.armorFrac, o.isSelf, o.ammoFrac, o.weapon > 0);
    if (barTex) {
      if (disp.healthTex !== barTex) {
        disp.healthBar.texture = barTex;
        disp.healthTex = barTex;
      }
      disp.healthBar.visible = true;
    } else {
      disp.healthBar.visible = false;
    }
    const nameTex = this.nameTexture(o.name);
    if (nameTex) {
      if (disp.nameTex !== nameTex) {
        disp.name.texture = nameTex;
        disp.nameTex = nameTex;
      }
      disp.name.position.set(0, -56);
      disp.name.visible = true;
    } else {
      disp.name.visible = false;
    }
  }

  private drawHalo(g: Graphics, frac: number, color: number): void {
    g.clear();
    g.circle(0, 0, 43).stroke({ width: 8, color: INK_HEX, alpha: 0.65 });
    const f = clamp(frac, 0, 1);
    const a0 = -Math.PI / 2;
    const a1 = a0 + TAU * f;
    g.moveTo(Math.cos(a0) * 43, Math.sin(a0) * 43).arc(0, 0, 43, a0, a1);
    g.stroke({ width: 5, color, cap: 'round' });
  }

  private updateForegroundVisibility(): void {
    for (let i = 0; i < this.wallSprites.length; i++) {
      const w = this.wallSprites[i]!;
      w.sprite.visible = this.rectInView(w.x, w.y, w.w, w.h, 20);
    }
    for (let i = 0; i < this.treeSprites.length; i++) {
      const t = this.treeSprites[i]!;
      t.sprite.visible = this.inView(t.x, t.y, 170);
    }
  }

  private updateStorm(
    view: WorldView, camX: number, camY: number, halfW: number, halfH: number, now: number,
  ): void {
    const g = this.stormGfx;
    if (!g) return;
    if (!view.showStorm) {
      g.visible = false;
      return;
    }
    g.visible = true;
    g.clear();
    const z = view.zone;
    const zr = Math.max(0.5, z.cr);
    const sl = z.cx - zr;
    const sr = z.cx + zr;
    const st = z.cy - zr;
    const sb = z.cy + zr;
    const vx0 = camX - halfW;
    const vx1 = camX + halfW;
    const vy0 = camY - halfH;
    const vy1 = camY + halfH;
    const ix0 = Math.max(vx0, sl);
    const ix1 = Math.min(vx1, sr);
    const iy0 = Math.max(vy0, st);
    const iy1 = Math.min(vy1, sb);
    if (iy0 > vy0) g.rect(vx0, vy0, vx1 - vx0, iy0 - vy0).fill({ color: 0xe81218, alpha: 0.24 });
    if (iy1 < vy1) g.rect(vx0, iy1, vx1 - vx0, vy1 - iy1).fill({ color: 0xe81218, alpha: 0.24 });
    if (iy1 > iy0) {
      if (ix0 > vx0) g.rect(vx0, iy0, ix0 - vx0, iy1 - iy0).fill({ color: 0xe81218, alpha: 0.24 });
      if (ix1 < vx1) g.rect(ix1, iy0, vx1 - ix1, iy1 - iy0).fill({ color: 0xe81218, alpha: 0.24 });
    }
    g.rect(sl, st, sr - sl, sb - st).stroke({ width: 10, color: INK_HEX, alpha: 0.55 });
    g.rect(sl, st, sr - sl, sb - st).stroke({ width: 4.5, color: 0xff5b5b });
    if (view.showZoneTarget && z.tr > 1) {
      const offset = REDUCED_MOTION ? 0 : (now / 45) % 32;
      addDashedLine(g, z.tx - z.tr, z.ty - z.tr, z.tx + z.tr, z.ty - z.tr, 18, 14, offset);
      addDashedLine(g, z.tx + z.tr, z.ty - z.tr, z.tx + z.tr, z.ty + z.tr, 18, 14, offset);
      addDashedLine(g, z.tx + z.tr, z.ty + z.tr, z.tx - z.tr, z.ty + z.tr, 18, 14, offset);
      addDashedLine(g, z.tx - z.tr, z.ty + z.tr, z.tx - z.tr, z.ty - z.tr, 18, 14, offset);
      g.stroke({ width: 3.4, color: 0xffffff, alpha: 0.78 });
    }
  }

  private updateFx(view: WorldView): void {
    const fx = this.fx;
    const renderNow = view.renderMs;

    // Bullets
    const bulletsLayer = this.bulletsLayer;
    if (bulletsLayer) {
      let used = 0;
      for (const b of fx.bullets.values()) {
        const age = renderNow - b.t0;
        if (age < 0) continue;
        const travelled = (age / 1000) * b.speed;
        if (travelled < b.skip) continue;
        const tex = this.bulletTexture(b.trail, b.width);
        if (!tex) continue;
        let sprite = this.bulletPool[used];
        if (!sprite) {
          sprite = new Sprite();
          sprite.anchor.set(0.5);
          this.bulletPool.push(sprite);
          bulletsLayer.addChild(sprite);
        }
        used++;
        const t = Math.max(0, Math.min(renderNow - b.t0, b.dieAt - b.t0)) / 1000;
        sprite.texture = tex;
        sprite.position.set(b.x + b.dx * b.speed * t, b.y + b.dy * b.speed * t);
        sprite.rotation = Math.atan2(b.dy, b.dx);
        sprite.width = b.trail * 2 + 6;
        sprite.height = b.width * 2 + 6;
        sprite.visible = true;
      }
      for (let i = used; i < this.bulletPool.length; i++) this.bulletPool[i]!.visible = false;
    }

    // Particles
    const particlesLayer = this.particlesLayer;
    const ptex = this.particleTex;
    if (particlesLayer && ptex) {
      let used = 0;
      const particles = fx.particles;
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i]!;
        const t = p.age / p.life;
        const alpha = Math.max(0, 1 - t);
        let sprite = this.particlePool[used];
        if (!sprite) {
          sprite = new Sprite();
          this.particlePool.push(sprite);
          particlesLayer.addChild(sprite);
        }
        used++;
        const parsed = parseColor(p.color);
        sprite.visible = true;
        sprite.position.set(p.x, p.y);
        sprite.tint = parsed.color;
        sprite.alpha = alpha * parsed.alpha;
        if (p.kind === 0) {
          const r = p.size * (1 - t * 0.5);
          sprite.texture = ptex.dot;
          sprite.anchor.set(0.5);
          sprite.rotation = 0;
          sprite.width = 2 * r;
          sprite.height = 2 * r;
        } else if (p.kind === 1) {
          sprite.texture = ptex.square;
          sprite.anchor.set(0.5);
          sprite.rotation = p.rot;
          sprite.width = p.size;
          sprite.height = p.size;
        } else if (p.kind === 2) {
          const rad = p.size + p.size * 1.9 * t;
          const lw = Math.max(1, 3 * (1 - t) + 0.6);
          sprite.texture = ptex.ring;
          sprite.anchor.set(0.5);
          sprite.rotation = 0;
          sprite.width = 2 * (rad + lw * 0.5);
          sprite.height = 2 * (rad + lw * 0.5);
        } else if (p.kind === 3) {
          const r = p.size * (1 - t * 0.45);
          sprite.texture = ptex.flash;
          sprite.anchor.set(0.5);
          sprite.rotation = 0;
          sprite.width = 2 * r * 1.9;
          sprite.height = 2 * r * 1.9;
        } else {
          const sp = Math.hypot(p.vx, p.vy);
          const len = Math.min(14, sp * 0.05 + 4);
          sprite.texture = ptex.streak;
          sprite.anchor.set(1, 0.5);
          sprite.rotation = sp > 1 ? Math.atan2(p.vy, p.vx) : 0;
          sprite.width = len;
          sprite.height = Math.max(1, p.size);
        }
      }
      for (let i = used; i < this.particlePool.length; i++) this.particlePool[i]!.visible = false;
    }

    // Floating combat text
    const floatersLayer = this.floatersLayer;
    if (floatersLayer) {
      let used = 0;
      const floaters = fx.floaters;
      for (let i = 0; i < floaters.length; i++) {
        const f = floaters[i]!;
        const tex = this.floaterTexture(f.text, f.color, f.size);
        if (!tex) continue;
        let sprite = this.floaterPool[used];
        if (!sprite) {
          sprite = new Sprite();
          sprite.anchor.set(0.5);
          this.floaterPool.push(sprite);
          floatersLayer.addChild(sprite);
        }
        used++;
        const t = f.age / f.life;
        const alpha = t < 0.65 ? 1 : 1 - (t - 0.65) / 0.35;
        const pop = t < 0.15 ? 0.75 + (t / 0.15) * 0.35 : 1;
        sprite.texture = tex;
        sprite.position.set(f.x, f.y - 34 * (1 - (1 - t) * (1 - t)));
        sprite.scale.set(pop);
        sprite.alpha = Math.max(0, alpha);
        sprite.visible = true;
      }
      for (let i = used; i < this.floaterPool.length; i++) this.floaterPool[i]!.visible = false;
    }
  }

  private updateScreenOverlays(view: WorldView): void {
    const ringG = this.aimRingGfx;
    if (ringG) {
      const ring = view.aimRing;
      if (!ring) {
        ringG.visible = false;
      } else {
        ringG.visible = true;
        ringG.clear();
        const frac = clamp(ring.frac, 0, 1);
        ringG.circle(ring.x, ring.y, 19).stroke({ width: 4.5, color: 0x000000, alpha: 0.32, cap: 'round' });
        if (frac > 0.001) {
          const a0 = -Math.PI / 2;
          ringG.moveTo(ring.x + Math.cos(a0) * 19, ring.y + Math.sin(a0) * 19)
            .arc(ring.x, ring.y, 19, a0, a0 + TAU * frac);
          ringG.stroke({ width: 4, color: 0xffd83a, cap: 'round' });
        }
      }
    }
    const hmG = this.hitmarkerGfx;
    if (hmG) {
      const hm = view.hitmarker;
      if (!hm || hm.age < 0 || hm.age >= 0.18) {
        hmG.visible = false;
      } else {
        hmG.visible = true;
        hmG.clear();
        const alpha = 1 - hm.age / 0.18;
        const r0 = 8 + hm.age * 24;
        const r1 = r0 + 8;
        for (const [sx, sy] of [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
          hmG.moveTo(hm.x + sx * r0, hm.y + sy * r0).lineTo(hm.x + sx * r1, hm.y + sy * r1);
        }
        hmG.stroke({ width: 2.6, color: 0xffffff, alpha, cap: 'round' });
      }
    }
  }

  // ================= Maps (minimap + drop map) =================

  private mapCacheFor(W: number, detailed: boolean): HTMLCanvasElement | null {
    const key = `${W}:${detailed ? 'drop' : 'mini'}`;
    const hit = this.mapCache.get(key);
    if (hit) return hit;
    if (typeof document === 'undefined') return null;
    const cache = document.createElement('canvas');
    cache.width = W;
    cache.height = W;
    const cctx = cache.getContext('2d');
    if (!cctx) return null;
    this.drawMapStatic(cctx, W, detailed);
    this.mapCache.set(key, cache);
    return cache;
  }

  /** Build the static minimap/drop-map cache during idle so opening the UI has no first-use spike. */
  prewarmMap(width: number, detailed: boolean): void {
    const W = Math.max(64, Math.round(width));
    this.mapCacheFor(W, detailed);
  }

  renderMap(canvas: HTMLCanvasElement, data: MapDraw): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const W = canvas.width;
    const scale = W / WORLD_W; // canvas px per world unit
    const u = 1 / scale; // world units per canvas pixel
    const detailed = data.mode === 'drop';
    // Static dark-olive map cached offscreen; per-frame only blits + zone/marks/marker/hover.
    const cache = this.mapCacheFor(W, detailed);
    if (!cache) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(cache, 0, 0);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    if (detailed) {
      ctx.save();
      rr(ctx, 0, 0, WORLD_W, WORLD_H, 280);
      ctx.clip();
    }

    const z = data.zone;
    // Outside-zone shade on the minimap (up to four filled rects around the safe square).
    if (z && data.showStorm) {
      const zr = Math.max(1, z.cr);
      const zl = z.cx - zr;
      const zr2 = z.cx + zr;
      const zt = z.cy - zr;
      const zb = z.cy + zr;
      const ly = Math.max(0, zt);
      const ry = Math.min(WORLD_H, zb);
      const lx = Math.max(0, zl);
      const rx = Math.min(WORLD_W, zr2);
      ctx.fillStyle = 'rgba(0, 0, 0, 0.22)';
      if (ly > 0) ctx.fillRect(0, 0, WORLD_W, Math.min(WORLD_H, ly));
      if (ry < WORLD_H) ctx.fillRect(0, Math.max(0, ry), WORLD_W, WORLD_H - Math.max(0, ry));
      if (ry > ly) {
        if (lx > 0) ctx.fillRect(0, ly, lx, ry - ly);
        if (rx < WORLD_W) ctx.fillRect(rx, ly, WORLD_W - rx, ry - ly);
      }
    }
    if (z) {
      // Foes minimap safe square: red #ff5b5b border
      const zr = Math.max(1, z.cr);
      ctx.strokeStyle = '#ff5b5b';
      ctx.lineWidth = (detailed ? 3.5 : 3) * u;
      ctx.strokeRect(z.cx - zr, z.cy - zr, zr * 2, zr * 2);
      if (data.showTarget && z.tr > 1) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = (detailed ? 2.8 : 2.4) * u;
        ctx.setLineDash([(detailed ? 10 : 6) * u, (detailed ? 8 : 5) * u]);
        ctx.strokeRect(z.tx - z.tr, z.ty - z.tr, z.tr * 2, z.tr * 2);
        ctx.setLineDash([]);
      }
    }

    // Player marks: red own dot (with heading), blue teammate dots on the minimap, and every
    // player dot on the detailed (drop) map.
    for (const m of data.marks) {
      if (!m.self) {
        if (detailed) {
          ctx.fillStyle = m.color;
          ctx.strokeStyle = INK;
          ctx.lineWidth = 2 * u;
          ctx.beginPath();
          ctx.arc(m.x, m.y, 5 * u, 0, TAU);
          ctx.fill();
          ctx.stroke();
        } else if (m.ally) {
          ctx.fillStyle = m.color;
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 2 * u;
          ctx.beginPath();
          ctx.arc(m.x, m.y, 6 * u, 0, TAU);
          ctx.fill();
          ctx.stroke();
        }
        continue;
      }
      if (!detailed) {
        // Ink halo + white ring keeps the red self dot legible against the red safe-square border.
        ctx.fillStyle = INK;
        ctx.beginPath();
        ctx.arc(m.x, m.y, 10.5 * u, 0, TAU);
        ctx.fill();
        ctx.fillStyle = '#ff5b5b';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.4 * u;
        ctx.beginPath();
        ctx.arc(m.x, m.y, 8 * u, 0, TAU);
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.fillStyle = '#ff5b5b';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 3 * u;
        ctx.beginPath();
        ctx.arc(m.x, m.y, 10 * u, 0, TAU);
        ctx.fill();
        ctx.stroke();
      }
      if (m.ang !== undefined) {
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.4 * u;
        ctx.beginPath();
        ctx.moveTo(m.x, m.y);
        ctx.lineTo(m.x + Math.cos(m.ang) * 15 * u, m.y + Math.sin(m.ang) * 15 * u);
        ctx.stroke();
      }
    }

    // Drop marker + hover
    if (data.marker) {
      const m = data.marker;
      const pulse = REDUCED_MOTION ? 0.5 : 0.5 + 0.5 * Math.sin(performance.now() / 180);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.lineWidth = (detailed ? 4 : 3) * u;
      ctx.beginPath();
      ctx.arc(m.x, m.y, (16 + pulse * 3) * u, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = '#ff5b5b';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = (detailed ? 3 : 2) * u;
      ctx.beginPath();
      ctx.arc(m.x, m.y, (7 + pulse * 1.5) * u, 0, TAU);
      ctx.fill();
      ctx.stroke();
    }
    if (data.hover && detailed) {
      const h = data.hover;
      ctx.strokeStyle = 'rgba(255, 255, 255, 1)';
      ctx.lineWidth = 3.4 * u;
      ctx.setLineDash([5 * u, 5 * u]);
      ctx.beginPath();
      ctx.arc(h.x, h.y, 30 * u, 0, TAU);
      ctx.stroke();
      ctx.setLineDash([]);
      const ht = 36 * u;
      ctx.beginPath();
      ctx.moveTo(h.x - ht, h.y);
      ctx.lineTo(h.x + ht, h.y);
      ctx.moveTo(h.x, h.y - ht);
      ctx.lineTo(h.x, h.y + ht);
      ctx.stroke();
    }
    if (detailed) ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }

  private drawHouseIcon(ctx: CanvasRenderingContext2D, x: number, y: number, size: number): void {
    // Foes-style white little house with a pointed roof
    const s = size;
    ctx.beginPath();
    ctx.moveTo(x - s * 0.5, y + s * 0.42);
    ctx.lineTo(x - s * 0.5, y - s * 0.12);
    ctx.lineTo(x - s * 0.06, y - s * 0.12);
    ctx.lineTo(x - s * 0.06, y - s * 0.48);
    ctx.lineTo(x + s * 0.1, y - s * 0.48);
    ctx.lineTo(x + s * 0.1, y - s * 0.12);
    ctx.lineTo(x + s * 0.5, y - s * 0.12);
    ctx.lineTo(x + s * 0.5, y + s * 0.42);
    ctx.lineTo(x + s * 0.24, y + s * 0.42);
    ctx.lineTo(x + s * 0.24, y + s * 0.14);
    ctx.lineTo(x - s * 0.02, y + s * 0.14);
    ctx.lineTo(x - s * 0.02, y + s * 0.42);
    ctx.closePath();
    ctx.fill();
  }

  private drawMapStatic(ctx: CanvasRenderingContext2D, W: number, detailed: boolean): void {
    const scale = W / WORLD_W;
    const u = 1 / scale;
    const map = this.map;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (detailed) {
      // Rounded map silhouette on the drop card: corners stay transparent.
      ctx.clearRect(0, 0, W, W);
    } else {
      ctx.fillStyle = '#3c4b3d';
      ctx.fillRect(0, 0, W, W);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    if (detailed) {
      ctx.save();
      rr(ctx, 0, 0, WORLD_W, WORLD_H, 280);
      ctx.clip();
    }

    // Island with four biome-tinted corner regions (TL snowy, TR autumn, BL valley, BR desert).
    ctx.save();
    rr(ctx, 0, 0, WORLD_W, WORLD_H, 280);
    ctx.clip();
    for (let b = 0; b < 4; b++) {
      ctx.fillStyle = BIOMES[b]!.ground;
      ctx.fillRect((b & 1) ? WORLD_W / 2 : 0, (b & 2) ? WORLD_H / 2 : 0, WORLD_W / 2, WORLD_H / 2);
    }
    ctx.restore();
    // city + base regions
    const city = map.city;
    ctx.fillStyle = 'rgba(105, 121, 73, 0.55)';
    rr(ctx, city.x, city.y, city.w, city.h, 30);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 3 * u;
    ctx.stroke();
    const base = map.base;
    ctx.fillStyle = 'rgba(117, 124, 88, 0.72)';
    ctx.fillRect(base.x, base.y, base.w, base.h);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.32)';
    ctx.lineWidth = 4 * u;
    ctx.strokeRect(base.x, base.y, base.w, base.h);

    // roads (darker bands)
    const rH = map.roads.horiz;
    const rV = map.roads.vert;
    ctx.fillStyle = '#34412a';
    ctx.fillRect(0, rH.y, WORLD_W, rH.h);
    ctx.fillRect(rV.x, 0, rV.w, WORLD_H);
    if (detailed) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
      ctx.lineWidth = 2.2 * u;
      ctx.setLineDash([22 * u, 22 * u]);
      ctx.beginPath();
      ctx.moveTo(0, WORLD_H / 2); ctx.lineTo(WORLD_W, WORLD_H / 2);
      ctx.moveTo(WORLD_W / 2, 0); ctx.lineTo(WORLD_W / 2, WORLD_H);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // ponds (biome-tinted)
    for (const p of map.ponds) {
      const bd = BIOMES[biomeAt(p.x, p.y)]!;
      ctx.fillStyle = bd.pondInner;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, TAU);
      ctx.fill();
      if (detailed) {
        ctx.strokeStyle = bd.pondOuter;
        ctx.lineWidth = 4 * u;
        ctx.stroke();
      }
    }

    // trees as tiny dark dots (drop map only, subtle)
    if (detailed) {
      // Drop map keeps a quiet forest hint; rock specks are dropped so house icons stand out.
      ctx.fillStyle = 'rgba(38, 54, 28, 0.45)';
      for (const t of map.trees) {
        ctx.beginPath();
        ctx.arc(t.x, t.y, 20, 0, TAU);
        ctx.fill();
      }
    }

    // Buildings as white Foes house icons (minimap icons clamped large enough to survive the 2x downscale)
    ctx.fillStyle = detailed ? 'rgba(255, 255, 255, 0.94)' : '#ffffff';
    for (const b of map.buildings) {
      const size = detailed
        ? clamp(Math.max(b.w, b.h) * 0.62, 26, 84)
        : clamp(Math.max(b.w, b.h) * scale * 1.15, 10, 18);
      this.drawHouseIcon(ctx, b.x + b.w / 2, b.y + b.h / 2, size);
    }
    if (detailed) ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
}

export interface MapMark {
  x: number;
  y: number;
  color: string;
  self?: boolean;
  ally?: boolean; // teammate dot, revealed on the minimap even outside the AOI
  ang?: number;
}

export interface MapDraw {
  mode: 'mini' | 'drop';
  zone: ZoneDraw | null;
  showStorm: boolean;
  showTarget: boolean;
  marks: MapMark[];
  marker: { x: number; y: number } | null;
  hover: { x: number; y: number } | null;
}
