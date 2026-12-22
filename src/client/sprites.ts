// Pre-rendered Foes-style sprites with one unified detail level: flat 2-3 tone fills, #454545 ink
// outlines, no gradients, noise or drop shadows. Simplified lobed canopies, faceted rocks, sparse
// flower/pod accents, bold loot icons, simplified vehicles and white HUD gun silhouettes.

import { LOOT, VEHICLE_BIKE } from '../shared/config';
import { makeBiomeProp, makeDecorSprite, type DecorSprite } from './biome-sprites';
import type { BiomeId } from '../shared/biomes';
import { drawGun, getGunSilhouette, gunHold } from './guns';
import { createCanvas, type SpriteImage } from './canvas-factory';

const INK = '#454545';
const SS = 2;

export function mkCanvas(w: number, h: number): { c: SpriteImage; x: CanvasRenderingContext2D } {
  return createCanvas(w, h);
}

function shadeHex(hex: string, f: number): string {
  const n = parseInt(hex.replace('#', ''), 16);
  return `rgb(${Math.round(((n >> 16) & 255) * f)}, ${Math.round(((n >> 8) & 255) * f)}, ${Math.round((n & 255) * f)})`;
}

// ---------- Loot icons (48x48 logical, thick dark-grey outlines) ----------

function drawLootIcon(x: CanvasRenderingContext2D, kind: number): void {
  x.save();
  x.translate(24, 24);
  x.lineJoin = 'round';
  x.lineCap = 'round';
  x.strokeStyle = INK;
  x.lineWidth = 3.0;
  if (kind === LOOT.AMMO_LIGHT || kind === LOOT.AMMO_HEAVY || kind === LOOT.AMMO_SHELLS) {
    if (kind === LOOT.AMMO_LIGHT) {
      // Light ammo: compact green box with three slim rounds.
      x.lineWidth = 3;
      x.fillStyle = '#7f9c5f';
      x.beginPath(); x.roundRect(-16, -11, 32, 25, 4); x.fill(); x.stroke();
      x.fillStyle = '#99b576';
      x.beginPath(); x.roundRect(-13, -15, 26, 8, 3); x.fill(); x.stroke();
      for (let i = -1; i <= 1; i++) {
        x.fillStyle = '#f0c75e';
        x.beginPath(); x.roundRect(i * 8 - 2.5, -2, 5, 12, 2); x.fill();
        x.lineWidth = 1.8; x.stroke();
        x.fillStyle = '#b98732';
        x.beginPath(); x.roundRect(i * 8 - 2.5, 5.5, 5, 3.6, 1.4); x.fill();
      }
    } else if (kind === LOOT.AMMO_HEAVY) {
      // Heavy ammo: slate box with two thick long rounds and copper base bands.
      x.lineWidth = 3;
      x.fillStyle = '#72808c';
      x.beginPath(); x.roundRect(-16, -8, 32, 23, 4); x.fill(); x.stroke();
      x.fillStyle = '#90a0ac';
      x.beginPath(); x.roundRect(-13, -12, 26, 8, 3); x.fill(); x.stroke();
      for (const sx of [-9.5, 1.5]) {
        x.fillStyle = '#f0c75e';
        x.beginPath(); x.roundRect(sx, -16, 8, 25, 2.2); x.fill();
        x.lineWidth = 2; x.stroke();
        x.fillStyle = '#bd763a';
        x.beginPath(); x.roundRect(sx + 0.4, 2.4, 7.2, 4.4, 1.2); x.fill();
      }
    } else {
      // Shells: low red-brown box with two tall shotgun shells poking above the rim.
      x.lineWidth = 3;
      x.fillStyle = '#a94d47';
      x.beginPath(); x.roundRect(-16, -1, 32, 17, 4); x.fill(); x.stroke();
      x.fillStyle = '#c7685f';
      x.beginPath(); x.roundRect(-16, -5, 32, 7, 3); x.fill(); x.stroke();
      for (const sx of [-9.5, 1.5]) {
        x.fillStyle = '#c15a4c';
        x.beginPath(); x.roundRect(sx, -18, 8, 24, 2.6); x.fill();
        x.lineWidth = 2.2; x.stroke();
        x.fillStyle = '#f0c75e';
        x.beginPath(); x.roundRect(sx + 0.3, 0, 7.4, 5.2, 1.3); x.fill();
        x.lineWidth = 1.6; x.stroke();
      }
    }
  } else if (kind === LOOT.STIM) {
    // Syringe / stim injector: teal body, white cap, amber window; scaled to fit the 48 px box.
    x.scale(0.92, 0.92);
    x.translate(-2, 0);
    x.rotate(-0.45);
    x.fillStyle = '#63b3c7';
    x.beginPath();
    x.roundRect(-15, -6, 25, 12, 3.5);
    x.fill();
    x.stroke();
    x.fillStyle = '#f0ede3';
    x.beginPath();
    x.roundRect(10, -5, 10, 10, 2.6);
    x.fill();
    x.stroke();
    x.fillStyle = '#e3b23c';
    x.beginPath();
    x.roundRect(-10, -3, 11, 6, 1.8);
    x.fill();
    x.fillStyle = '#ffffff';
    x.beginPath();
    x.roundRect(20, -1.6, 8, 3.2, 1.4);
    x.fill();
    x.stroke();
    x.fillStyle = '#63b3c7';
    x.beginPath();
    x.roundRect(-19, -3, 4, 11, 1.6);
    x.fill();
    x.stroke();
  } else if (kind === LOOT.MEDKIT) {
    // Full-square first-aid case with a teal heart (red cross on white is a protected emblem).
    x.fillStyle = '#e3dfd2';
    x.beginPath();
    x.roundRect(-9, -21.5, 18, 9, 3.5);
    x.fill();
    x.lineWidth = 2.6;
    x.stroke();
    x.fillStyle = '#f0ede3';
    x.beginPath();
    x.roundRect(-20, -17, 40, 37, 8);
    x.fill();
    x.lineWidth = 3;
    x.stroke();
    x.fillStyle = '#c9c2b2';
    x.beginPath();
    x.roundRect(-20, -17, 40, 10, 8);
    x.fill();
    x.lineWidth = 2.6;
    x.stroke();
    x.fillStyle = '#4fae86';
    x.beginPath();
    x.moveTo(0, 16.4);
    x.bezierCurveTo(-3.2, 13.7, -11.5, 7.9, -11.5, 2.5);
    x.bezierCurveTo(-11.5, -1.1, -8.8, -3.6, -5.5, -3.6);
    x.bezierCurveTo(-3.1, -3.6, -1.1, -2.3, 0, 0);
    x.bezierCurveTo(1.1, -2.3, 3.1, -3.6, 5.5, -3.6);
    x.bezierCurveTo(8.8, -3.6, 11.5, -1.1, 11.5, 2.5);
    x.bezierCurveTo(11.5, 7.9, 3.2, 13.7, 0, 16.4);
    x.closePath();
    x.fill();
    x.lineWidth = 2.8;
    x.stroke();
  } else if (kind === LOOT.REGEN) {
    // IV drip bag with a drop, refit inside the 48 px canvas.
    x.scale(0.86, 0.86);
    x.translate(0, -1);
    x.fillStyle = '#6bb5d2';
    x.beginPath();
    x.roundRect(-12, -17, 24, 27, 6);
    x.fill();
    x.stroke();
    x.fillStyle = '#f0ede3';
    x.beginPath();
    x.roundRect(-2, -10, 4, 11, 1.4);
    x.roundRect(-5, -7, 10, 4, 1.4);
    x.fill();
    x.fillStyle = '#f0ede3';
    x.beginPath();
    x.roundRect(-3.5, 10, 7, 5, 1.5);
    x.fill();
    x.stroke();
    x.fillStyle = '#6bb5d2';
    x.beginPath();
    x.moveTo(0, 15);
    x.bezierCurveTo(6, 21, 5, 27, 0, 27);
    x.bezierCurveTo(-5, 27, -6, 21, 0, 15);
    x.fill();
    x.stroke();
  } else if (kind === LOOT.BAG) {
    // Tan field backpack.
    x.fillStyle = '#b89862';
    x.beginPath();
    x.roundRect(-15, -12, 30, 28, 8);
    x.fill();
    x.stroke();
    x.fillStyle = '#d2b17a';
    x.beginPath();
    x.roundRect(-13, -14, 26, 13, 5);
    x.fill();
    x.stroke();
    x.fillStyle = '#8a6c44';
    x.beginPath();
    x.roundRect(-11, 4, 9, 10, 2.4);
    x.roundRect(2, 4, 9, 10, 2.4);
    x.fill();
    x.stroke();
    x.fillStyle = '#e3b23c';
    x.beginPath();
    x.roundRect(-3.6, 0, 7.2, 6.8, 2);
    x.fill();
    x.strokeStyle = INK;
    x.lineWidth = 2.2;
    x.stroke();
    x.strokeStyle = '#6b4f2f';
    x.lineWidth = 2.6;
    x.beginPath();
    x.moveTo(-8, -9);
    x.lineTo(-8, 2);
    x.moveTo(8, -9);
    x.lineTo(8, 2);
    x.stroke();
  } else if (kind === LOOT.ARMOR_T1 || kind === LOOT.ARMOR_T2 || kind === LOOT.ARMOR_T3) {
    const col = kind === LOOT.ARMOR_T1 ? '#a7a9ad' : kind === LOOT.ARMOR_T2 ? '#7e97ab' : '#5f7d9c';
    const trim = kind === LOOT.ARMOR_T1 ? '#d6d8da' : kind === LOOT.ARMOR_T2 ? '#b6c9d6' : '#e3b23c';
    x.fillStyle = col;
    x.beginPath();
    x.moveTo(-15, -13);
    x.quadraticCurveTo(-7, -16, 0, -9);
    x.quadraticCurveTo(7, -16, 15, -13);
    x.lineTo(16, 2);
    x.quadraticCurveTo(11, 8, 9, 15);
    x.lineTo(-9, 15);
    x.quadraticCurveTo(-11, 8, -16, 2);
    x.closePath();
    x.fill();
    x.stroke();
    x.fillStyle = shadeHex(col, 0.78);
    x.beginPath();
    x.moveTo(-11, -9);
    x.quadraticCurveTo(-6, -10, 0, -5);
    x.lineTo(0, 11);
    x.lineTo(-8, 11);
    x.quadraticCurveTo(-9, 6, -12, 1);
    x.closePath();
    x.fill();
    x.fillStyle = trim;
    const bars = kind === LOOT.ARMOR_T1 ? 1 : kind === LOOT.ARMOR_T2 ? 2 : 3;
    for (let i = 0; i < bars; i++) {
      x.beginPath();
      x.roundRect(3 + i * 4.4, 1, 3, 9, 1.2);
      x.fill();
    }
    x.fillStyle = trim;
    x.beginPath();
    x.roundRect(-10, -11, 20, 3.4, 1.6);
    x.fill();
  }
  x.restore();
}

// ---------- Cartoon vehicles ----------

/** Top-down vehicle pointing +x, drawn at player scale (a jeep is ~2 x 3 player diameters). */
function paintVehicleBody(ctx: CanvasRenderingContext2D, type: number): void {
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = INK;
  if (type === VEHICLE_BIKE) {
    // ---- Bike: 168 x 68 (2x the old 84 x 34 sprite), full-size driver stays at 1x on the seat.
    ctx.fillStyle = '#3f444a';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5.4;
    for (const wx of [-56, 54]) {
      ctx.beginPath();
      ctx.roundRect(wx - 20, -11, 40, 22, 9);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#8a8f94';
      ctx.beginPath();
      ctx.roundRect(wx - 10, -5.2, 20, 10.4, 4);
      ctx.fill();
      ctx.fillStyle = '#3f444a';
    }
    ctx.fillStyle = '#8195a6';
    ctx.beginPath();
    ctx.moveTo(-66, -12);
    ctx.lineTo(-8, -16);
    ctx.lineTo(56, -8);
    ctx.lineTo(56, 8);
    ctx.lineTo(-8, 16);
    ctx.lineTo(-66, 12);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#c9a26a';
    ctx.beginPath();
    ctx.roundRect(-6, -16, 36, 32, 9);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#5d4a38';
    ctx.beginPath();
    ctx.roundRect(-50, -18, 40, 36, 12);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 8.5;
    ctx.beginPath();
    ctx.moveTo(46, -36);
    ctx.lineTo(46, 36);
    ctx.stroke();
    ctx.fillStyle = '#c9a26a';
    for (const sy of [-36, 36]) {
      ctx.beginPath();
      ctx.roundRect(38, sy - 7, 16, 14, 6);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 4.6;
      ctx.stroke();
    }
    ctx.fillStyle = '#f4edcf';
    ctx.beginPath();
    ctx.arc(70, 0, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 4.6;
    ctx.stroke();
  } else {
    // ---- Open-top jeep ("car"): 216 x 144 px (1.5x the old 144 x 96) with a 1x driver on the seat.
    ctx.save();
    ctx.scale(1.5, 1.5);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 4.4;
    ctx.fillStyle = '#8296a8';
    ctx.beginPath();
    ctx.roundRect(-72, -48, 144, 96, 14);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#6b8094';
    ctx.beginPath();
    ctx.roundRect(20, -44, 46, 88, 8);
    ctx.fill();
    ctx.lineWidth = 3.2;
    ctx.stroke();
    ctx.fillStyle = '#3f444a';
    ctx.beginPath();
    ctx.roundRect(58, -30, 7, 60, 3);
    ctx.fill();
    ctx.fillStyle = '#f4edcf';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.6;
    for (const sy of [-34, 34]) {
      ctx.beginPath();
      ctx.arc(63, sy, 6.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.fillStyle = '#a8b2bb';
    ctx.beginPath();
    ctx.roundRect(67, -45, 7, 90, 3);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#4c5f6f';
    ctx.beginPath();
    ctx.roundRect(-44, -41, 62, 82, 6);
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#c9a26a';
    ctx.beginPath();
    ctx.roundRect(-39, -27, 52, 54, 10);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#a98552';
    ctx.beginPath();
    ctx.roundRect(-39, -23, 9, 46, 3.4);
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.strokeStyle = '#3a3f45';
    ctx.lineWidth = 3.8;
    ctx.beginPath();
    ctx.arc(14, 0, 8, -1.2, 1.2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(14, 0);
    ctx.lineTo(20, 0);
    ctx.stroke();
    ctx.fillStyle = '#bfe1ee';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.roundRect(15, -43, 9, 86, 3);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(-48, -42);
    ctx.lineTo(-48, 42);
    ctx.stroke();
    ctx.fillStyle = '#6b8094';
    ctx.beginPath();
    ctx.roundRect(-72, -42, 11, 84, 4);
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#3a3f45';
    ctx.beginPath();
    ctx.arc(-70, 0, 12, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#8a99a6';
    ctx.beginPath();
    ctx.arc(-70, 0, 4.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}

export interface VehicleSprite {
  c: SpriteImage;
  x0: number;
  y0: number;
  w: number;
  h: number;
}

const VEHICLE_BOUNDS: Record<number, { x0: number; y0: number; w: number; h: number }> = {
  [VEHICLE_BIKE]: { x0: -78, y0: -48, w: 160, h: 96 },
  1: { x0: -126, y0: -78, w: 242, h: 156 },
};
const vehicleCache = new Map<string, VehicleSprite>();

/** Cached vehicle body sprite in world units (origin at vehicle centre), pre-scaled to match backing. */
export function getVehicleSprite(type: number, scale = 2): VehicleSprite {
  const s = Math.max(1, Math.min(4, scale));
  const key = `${type}:${s}`;
  const hit = vehicleCache.get(key);
  if (hit) return hit;
  const b = VEHICLE_BOUNDS[type] ?? VEHICLE_BOUNDS[1]!;
  const { c, x } = mkCanvas(b.w * s, b.h * s);
  x.scale(s, s);
  x.translate(-b.x0, -b.y0);
  paintVehicleBody(x, type);
  const spr = { c, x0: b.x0, y0: b.y0, w: b.w, h: b.h };
  if (vehicleCache.size >= 24) vehicleCache.clear();
  vehicleCache.set(key, spr);
  return spr;
}

/** Fixed driver seat offset in vehicle-local world coordinates. */
export function vehicleDriverOffset(type: number): number {
  return type === VEHICLE_BIKE ? -10 : -19.5;
}

// ---------- Sprite cache ----------

export interface FloorGunSprite {
  c: SpriteImage;
  w: number; // world px (real in-hand gun size)
  h: number;
}

export interface Sprites {
  rocks: SpriteImage[][]; // [biome][variant] solid ground props (rocks / desert cactus)
  decor: DecorSprite[][]; // [biome * 4 + kind][variant] ground decoration sprites
  loot: SpriteImage[];
  gunLoot: FloorGunSprite[]; // indexed by gun id 1..8, drawn at the same scale as in-hand guns
}

export const EMPTY_SPRITES: Sprites = { rocks: [], decor: [], loot: [], gunLoot: [] };

// Gun-local bounding box of drawGun (incl. magazines and scopes), centred on the gun's visual
// centre (16, 5) so floor guns rotate around their middle.
const GUN_BOX = { cx: 16, cy: 5, w: 128, h: 50 };

function makeFloorGunSprite(gunId: number): FloorGunSprite {
  const scale = gunHold(gunId).scale;
  const w = GUN_BOX.w * scale;
  const h = GUN_BOX.h * scale;
  const { c, x } = mkCanvas(w * SS, h * SS);
  x.scale(SS, SS);
  x.translate(-(GUN_BOX.cx - GUN_BOX.w / 2) * scale, -(GUN_BOX.cy - GUN_BOX.h / 2) * scale);
  x.scale(scale, scale);
  drawGun(x, gunId, 1);
  return { c, w, h };
}

let cached: Sprites | null = null;

export function getSprites(): Sprites {
  if (cached) return cached;
  const biomes: BiomeId[] = [0, 1, 2, 3];
  const rocks = biomes.map((b) => [0, 1].map((v) => makeBiomeProp(b, v)));
  const decor: DecorSprite[][] = [];
  for (const b of biomes) for (let kind = 0; kind < 4; kind++) decor.push([0, 1].map((v) => makeDecorSprite(b, kind, v)));
  const loot: SpriteImage[] = new Array(LOOT.BAG + 1);
  for (let kind = LOOT.AMMO_LIGHT; kind <= LOOT.BAG; kind++) {
    const { c, x } = mkCanvas(48 * SS, 48 * SS);
    x.scale(SS, SS);
    drawLootIcon(x, kind);
    loot[kind] = c;
  }
  const gunLoot: FloorGunSprite[] = new Array(9);
  for (let gunId = 1; gunId <= 8; gunId++) gunLoot[gunId] = makeFloorGunSprite(gunId);
  cached = { rocks, decor, loot, gunLoot };
  return cached;
}

/** Cached white weapon silhouette canvas (fists / guns 1..8) at a square pixel size. */
export function getWeaponSilhouette(gunId: number, size: number): HTMLCanvasElement | null {
  return getGunSilhouette(gunId, size);
}

/** Paint a HUD weapon-slot canvas as a pure-white diagonal silhouette (Foes style). */
export function paintWeaponSlot(canvas: HTMLCanvasElement, gunId: number): void {
  const x = canvas.getContext('2d');
  if (!x) return;
  const spr = getGunSilhouette(gunId, canvas.width);
  x.clearRect(0, 0, canvas.width, canvas.height);
  if (spr) x.drawImage(spr, 0, 0);
}


/** Build the sprite set in a module worker with OffscreenCanvas when available; falls back sync. */
export function loadSpritesAsync(): Promise<Sprites> {
  if (typeof Worker === 'undefined') return Promise.resolve(getSprites());
  return new Promise((resolve) => {
    let settled = false;
    const finish = (sprites: Sprites): void => {
      if (settled) return;
      settled = true;
      worker.terminate();
      resolve(sprites);
    };
    let worker: Worker;
    try {
      worker = new Worker(new URL('./sprite-worker.ts', import.meta.url), { type: 'module' });
    } catch {
      resolve(getSprites());
      return;
    }
    worker.addEventListener('message', (ev: MessageEvent<Sprites>) => finish(ev.data));
    worker.addEventListener('error', () => {
      if (settled) return;
      settled = true;
      worker.terminate();
      resolve(getSprites());
    });
    worker.postMessage('build');
  });
}
