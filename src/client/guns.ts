// Chunky top-down Foes-style gun drawings shared by the world avatar, loot icons and HUD slots.
// Bold simple silhouettes (each gun is 4-8 big readable shapes), thick #454545 outlines, flat
// 2-3 tone fills. Micro-detail is deliberately left out: in-world guns are small on screen.

import { PLAYER_R } from '../shared/config';
import type { SoundId } from './audio';

const INK = '#454545';

/** Draw a flat, top-down cartoon gun pointing right (+x), seen from directly above. */
export function drawGun(ctx: CanvasRenderingContext2D, gunId: number, scale = 1): void {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const outline = (w = 3.0) => { ctx.lineWidth = w; ctx.strokeStyle = INK; ctx.stroke(); };
  const box = (x: number, y: number, w: number, h: number, fill: string, r = 2.6, stroke = true) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, Math.min(r, Math.min(w, h) / 2));
    ctx.fill();
    if (stroke) outline();
  };
  const poly = (pts: number[][], fill: string, stroke = true) => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) outline();
  };
  const circle = (x: number, y: number, r: number, fill: string, stroke = true, lw = 2.2) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    if (stroke) outline(lw);
  };
  switch (gunId) {
    case 1: { // Glock-18: compact two-tone pistol
      box(-14, -6, 12, 12, '#565d64', 3); // rear frame
      box(-12, -5.5, 31, 11, '#8d949b', 3); // slide
      box(-11, -5.2, 6, 10.4, '#6f777f', 2.2, false); // serration block
      box(17, -3.2, 8, 6.4, '#6a7178', 2.2); // muzzle
      circle(5, 0, 1.9, '#d9a441', false); // gold pin
      break;
    }
    case 2: { // MP9: stubby SMG with folded stock and side magazine
      box(-30, -4.5, 14, 9, '#4f565e', 2.8); // folded stock
      box(-19, -7, 29, 14, '#7c858e', 3.4); // receiver
      box(9, -5, 14, 10, '#5f6871', 2.8); // shroud
      circle(16.5, 0, 3.1, '#3f464d', true, 2.4); // bore
      box(22, -3, 7.5, 6, '#3c434a', 2); // muzzle
      poly([[-4, 5], [7, 5], [8, 20], [-3, 20]], '#3c434a'); // magazine
      break;
    }
    case 3: { // Nova: pump shotgun, steel barrel over tube, wood stock and pump
      poly([[-12, -7], [-37, -9], [-41, 9], [-12, 7]], '#9a6238'); // wooden stock
      box(-12, -8, 21, 16, '#7b838b', 3.2); // receiver
      box(8, -5, 48, 5.6, '#a7aeb5', 2.4); // barrel
      box(8, 1, 41, 5.2, '#7b838b', 2.2); // mag tube
      box(54, -7, 9, 14, '#5e666e', 2.8); // muzzle block
      box(13, -9, 20, 18, '#b06f3f', 4); // pump fore-end
      box(22, -9, 2.6, 18, '#7d4e2c', 0.9, false); // pump groove
      break;
    }
    case 4: { // AK-47: wood stock & handguard, curved magazine
      poly([[-14, -6.5], [-39, -8], [-42, 8.5], [-14, 6.5]], '#9a6238'); // wooden stock
      poly([[-2, 5.5], [9, 5.5], [15, 21], [3, 22]], '#6c757d'); // curved magazine
      box(-15, -7, 30, 14, '#6c757d', 3.4); // receiver
      box(13, -6.4, 23, 12.8, '#a86a3c', 3.4); // handguard
      box(35, -3.2, 20, 6.4, '#8b949c', 2.4); // barrel
      box(30, -7.5, 7, 15, '#5f676f', 2.4); // gas block
      box(54, -5, 8, 10, '#4c545c', 2.4); // muzzle brake
      break;
    }
    case 5: { // AWP: long olive sniper with a big scope
      poly([[-14, -6], [-40, -8], [-42, 8.5], [-14, 6.5]], '#71805a'); // olive stock
      box(-15, -6, 33, 12, '#5d6b4b', 3.2); // receiver
      box(17, -3.2, 50, 6.4, '#8b949c', 2.6); // barrel
      box(61, -6, 11, 12, '#4c545c', 2.8); // muzzle brake
      box(-16, -6, 12, 12, '#434b52', 4); // scope eyepiece
      box(-6, -5, 29, 10, '#626b74', 4); // scope tube
      box(21, -8.5, 14, 17, '#434b52', 5); // objective bell
      circle(29, 0, 5.2, '#bfe1ee', true, 2.2); // lens
      circle(6, 10.5, 4, '#8b949c'); // bolt knob
      break;
    }
    case 6: { // Desert Eagle: wide silver hand cannon with gold accents
      box(-18, -7.5, 17, 15, '#4c535a', 3.6); // backstrap / grip frame
      box(-7, -7, 31, 14, '#b9bfc4', 3.2); // slide
      box(-4, -5, 24, 10, '#d9dde0', 2.4, false); // bright slide top
      box(22, -3.6, 8, 7.2, '#7d858d', 2.2); // muzzle
      box(-15, 3.2, 11, 3.2, '#e3b23c', 1.2); // gold accent strip
      circle(-6, 0, 2.6, '#e3b23c', true, 1.8); // gold emblem
      break;
    }
    case 7: { // M4A4: collapsible stock, railed handguard, straight magazine
      poly([[-38, -5.5], [-16, -7], [-16, 7], [-36, 8.5], [-39, 4], [-39, -3]], '#646c74'); // stock
      box(-16, -7, 30, 14, '#7b848e', 3.4); // receiver
      box(1, 5.5, 11, 15, '#67707a', 2.6); // magazine
      box(13, -6.4, 27, 12.8, '#6f7882', 3.4); // handguard
      box(30, -6.4, 3, 12.8, '#545d66', 0.9, false); // handguard cut
      box(39, -3.2, 23, 6.4, '#929aa2', 2.4); // barrel
      box(62, -4.8, 9, 9.6, '#4c545c', 2.6); // flash hider
      break;
    }
    case 8: { // P90: rounded bullpup shell with top magazine and teal accents
      box(-30, -9.5, 8, 19, '#4c545c', 2.8); // butt pad
      box(-26, -11.5, 50, 23, '#75828e', 10); // shell
      box(-15, -6, 31, 12, '#5b6874', 3.6); // top-mounted magazine
      poly([[-25, -10], [-5, -10], [-5, -7.4], [-25, -7.4]], '#6aa9c4', false); // teal accents
      poly([[-25, 10], [-5, 10], [-5, 7.4], [-25, 7.4]], '#6aa9c4', false);
      box(22, -5.6, 8, 11.2, '#4c545c', 2.8); // barrel shroud
      box(29, -3.2, 8, 6.4, '#3f464d', 2.2); // muzzle
      break;
    }
  }
  ctx.restore();
}

/**
 * How the avatar holds each gun (avatar space: faces +x, the character's right side is +y).
 * tx/ty place the gun origin slightly to the right of the body; grip/fore are gun-local x where
 * the right hand (handle) and left hand (further forward along the barrel/fore-end) sit.
 */
export interface GunHold {
  scale: number;
  tx: number;
  ty: number;
  grip: number;
  fore: number;
  handY?: number; // right-hand offset from the gun axis (+ = outer right side)
  foreY?: number; // left-hand offset from the gun axis (- = inner left side)
}

/** One registry per gun id: hold pose, muzzle tip, shot sound, flash colour and recoil kick. */
export interface GunPresentation {
  hold: GunHold;
  muzzleTip: number; // gun-local x of the muzzle tip (end of the longest forward part in drawGun)
  sfx: SoundId;
  flash: string;
  kick: number;
}

export const GUN_PRESENTATION: Record<number, GunPresentation> = {
  1: { hold: { scale: 1.5, tx: 38, ty: 15, grip: -9, fore: -1.5, handY: 5.5, foreY: -5 }, muzzleTip: 25, sfx: 'pistol', flash: '#ffb43a', kick: 0.6 },
  2: { hold: { scale: 1.2, tx: 34, ty: 14, grip: -6, fore: 14, handY: 4.5, foreY: -5.5 }, muzzleTip: 30, sfx: 'smg', flash: '#ffb43a', kick: 0.5 },
  3: { hold: { scale: 1.05, tx: 36, ty: 12.5, grip: -6, fore: 21, handY: 6, foreY: -5 }, muzzleTip: 63, sfx: 'shotgun', flash: '#ffb43a', kick: 1.6 },
  4: { hold: { scale: 1.12, tx: 36, ty: 13, grip: -5, fore: 24, handY: 6, foreY: -5 }, muzzleTip: 62, sfx: 'ar', flash: '#ffb43a', kick: 1.0 },
  5: { hold: { scale: 1.0, tx: 37, ty: 12.5, grip: -7, fore: 22, handY: 6, foreY: -5 }, muzzleTip: 73, sfx: 'sniper', flash: '#ffb43a', kick: 2.3 },
  6: { hold: { scale: 1.4, tx: 37, ty: 15, grip: -10, fore: -2, handY: 6, foreY: -5 }, muzzleTip: 30, sfx: 'deagle', flash: '#ffb43a', kick: 1.4 },
  7: { hold: { scale: 1.05, tx: 36, ty: 13, grip: -6, fore: 26, handY: 6, foreY: -5 }, muzzleTip: 71, sfx: 'm4', flash: '#ffb43a', kick: 0.8 },
  8: { hold: { scale: 1.2, tx: 33, ty: 14, grip: -5, fore: 22, handY: 6, foreY: -6 }, muzzleTip: 37, sfx: 'p90', flash: '#ffb43a', kick: 0.5 },
};

export function gunHold(gunId: number): GunHold {
  return GUN_PRESENTATION[gunId]?.hold ?? GUN_PRESENTATION[4]!.hold;
}

export function gunSfx(gunId: number): SoundId | null {
  return GUN_PRESENTATION[gunId]?.sfx ?? null;
}

export function gunShotStyle(gunId: number): { flash: string; kick: number } {
  return GUN_PRESENTATION[gunId] ?? GUN_PRESENTATION[4]!;
}

/** Avatar-space distance from the soldier's centre to the gun muzzle tip (for muzzle flash). */
export function gunMuzzleDist(gunId: number): number {
  const p = GUN_PRESENTATION[gunId];
  if (!p) return PLAYER_R + 8;
  return p.hold.tx + p.muzzleTip * p.hold.scale;
}

/** Extra distance a tracer flies from the server spawn point before it clears the drawn muzzle. */
export function gunMuzzleLead(gunId: number): number {
  return Math.max(0, gunMuzzleDist(gunId) - (PLAYER_R + 8));
}

/** Hand-drawn side-profile HUD silhouettes for the guns whose top-down trace reads as a blob. */
function drawHandSilhouette(ctx: CanvasRenderingContext2D, gunId: number, size: number): boolean {
  if (gunId !== 1 && gunId !== 2 && gunId !== 6 && gunId !== 8) return false;
  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.rotate(-Math.PI / 4);
  const u = size / 160;
  ctx.scale(u, u);
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  const shape = (path: () => void, lw = 5): void => {
    ctx.beginPath();
    path();
    ctx.fill();
    ctx.lineWidth = lw;
    ctx.stroke();
  };
  const rrect = (x: number, y: number, w: number, h: number, r: number, lw = 5): void => shape(() => ctx.roundRect(x, y, w, h, r), lw);
  const poly = (pts: number[][], lw = 5): void => shape(() => {
    ctx.moveTo(pts[0]![0]!, pts[0]![1]!);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i]![0]!, pts[i]![1]!);
    ctx.closePath();
  }, lw);
  const punch = (x: number, y: number, w: number, h: number, r: number): void => {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fillStyle = '#000';
    ctx.fill();
    ctx.restore();
  };
  if (gunId === 1) {
    // Glock-18: compact pistol — slide, short muzzle step, angled grip, trigger guard hole.
    rrect(-32, -18, 64, 16, 4);
    rrect(28, -15, 13, 10, 3);
    rrect(-24, -4, 37, 7, 2.5);
    poly([[-1, 1], [20, 1], [10, 34], [-10, 36]]);
    punch(8, 4, 15, 9, 4);
    rrect(15, 3, 3.4, 9, 1.5, 0);
  } else if (gunId === 6) {
    // Desert Eagle: heavier, longer slide and grip, bigger muzzle block.
    rrect(-36, -23, 76, 21, 4);
    rrect(-30, -27, 52, 6, 2.5);
    rrect(36, -19, 18, 14, 3);
    rrect(-26, -4, 37, 8, 2.5);
    poly([[-2, 1], [25, 1], [14, 42], [-10, 43]]);
    punch(10, 6, 19, 12, 5);
    rrect(17, 4, 3.6, 11, 1.5, 0);
  } else if (gunId === 2) {
    // MP9: stubby SMG — rear stock stub, receiver, shroud, muzzle, magazine and foregrip.
    rrect(-20, -25, 30, 6, 2);
    poly([[-34, -19], [-52, -12], [-49, 1], [-34, -4]]);
    rrect(-34, -20, 66, 22, 4);
    rrect(28, -15, 30, 12, 3);
    rrect(54, -13, 10, 8, 2);
    poly([[-1, 0], [15, 0], [10, 37], [-4, 37]]);
    rrect(24, -1, 10, 21, 4, 4);
    punch(8, 3, 13, 9, 4);
    rrect(14, 2, 3.2, 9, 1.5, 0);
  } else {
    // P90: bullpup slab — butt pad, rounded shell, top magazine hump, barrel and thumbhole.
    rrect(-50, -18, 12, 36, 4);
    rrect(-40, -19, 76, 38, 14);
    rrect(-18, -28, 36, 12, 5);
    rrect(30, -9, 24, 12, 4);
    rrect(52, -7, 9, 10, 2.5);
    punch(-26, 3, 22, 9, 4.5);
    rrect(-8, 1, 3.4, 11, 1.5, 0);
  }
  ctx.restore();
  return true;
}

const silhouetteCache = new Map<string, HTMLCanvasElement>();

/** Cached white silhouette icon for HUD weapon slots / kill feed. */
export function getGunSilhouette(gunId: number, size: number): HTMLCanvasElement | null {
  if (gunId < 0 || gunId > 8) return null;
  const key = `${gunId}:${size}`;
  const hit = silhouetteCache.get(key);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const x = canvas.getContext('2d');
  if (!x) return null;
  paintGunSilhouette(x, gunId, size);
  if (silhouetteCache.size >= 32) silhouetteCache.clear();
  silhouetteCache.set(key, canvas);
  return canvas;
}

function paintGunSilhouette(ctx: CanvasRenderingContext2D, gunId: number, size: number): void {
  ctx.save();
  ctx.clearRect(0, 0, size, size);
  if (gunId === 0) {
    // Fists: a chunky white clenched fist — four knuckles, a thumb folded across the front
    // (separated by a cut gap so it reads as a thumb) and a cuff centred under the palm.
    ctx.translate(size / 2, size / 2 + 2);
    ctx.rotate(-Math.PI / 4);
    ctx.scale(0.82, 0.82);
    ctx.fillStyle = '#ffffff';
    ctx.lineJoin = 'round';
    const u = size / 100;
    const rect = (px: number, py: number, w: number, h: number, r: number): void => {
      ctx.beginPath();
      ctx.roundRect(px * u, py * u, w * u, h * u, r * u);
      ctx.fill();
    };
    rect(-24, -22, 46, 42, 14); // palm
    for (let i = 0; i < 4; i++) rect(-23 + i * 11.5, -33, 9.5, 20, 4); // knuckles
    rect(-16, 14, 28, 26, 7); // cuff
    const thumb = (): void => {
      ctx.beginPath();
      ctx.roundRect(-34 * u, -9 * u, 26 * u, 16 * u, 8 * u);
    };
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 4 * u;
    thumb();
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = '#ffffff';
    thumb();
    ctx.fill();
    ctx.restore();
    return;
  }
  if (drawHandSilhouette(ctx, gunId, size)) {
    ctx.restore();
    return;
  }
  // Draw the coloured gun into an offscreen canvas, then tint the whole silhouette white.
  const tmp = document.createElement('canvas');
  tmp.width = size * 2;
  tmp.height = size * 2;
  const tctx = tmp.getContext('2d');
  if (!tctx) { ctx.restore(); return; }
  tctx.save();
  tctx.scale(2, 2);
  tctx.translate(size / 2, size / 2);
  tctx.rotate(-Math.PI / 4);
  tctx.scale(size / 132, size / 132);
  tctx.translate(-14, 0);
  drawGun(tctx, gunId, 1);
  tctx.globalCompositeOperation = 'source-in';
  tctx.setTransform(1, 0, 0, 1, 0, 0);
  tctx.fillStyle = '#ffffff';
  tctx.fillRect(0, 0, tmp.width, tmp.height);
  tctx.restore();
  ctx.drawImage(tmp, 0, 0, size, size);
  ctx.restore();
}
