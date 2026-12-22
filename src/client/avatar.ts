// Foes-style top-down chibi fighter shared by the world renderer and the skin preview.
// Layered like the real thing: support (left) arm -> gun -> trigger (right) arm/hand -> bare round
// head with face skin tone, big cartoon eyes and nose -> costume headgear. There is no torso
// plate behind the head: the head is the whole body silhouette. The gun rides on the character's
// right side (+y) with the right hand on the handle and the left hand further forward under the
// barrel. Fist swings alternate hands, starting from the right.
// Bold #454545 outlines, flat 2-3 tone fills.

import { GUNS } from '../shared/config';
import { BODY_SKINS, GLOVES, SKIN_COLORS, type Skin } from '../shared/skin';
import { drawCostume } from './costumes';
import { drawGun, gunHold } from './guns';

export const AVATAR_INK = '#454545';

export interface AvatarLook {
  skin: Skin;
  weapon: number; // 0 fists or gun id
  swingAge: number; // seconds since last fist swing (>= 0.2 means idle)
  punchRight?: boolean; // which hand throws the current swing (true = right; first punch defaults right)
}

const HEAD_R = 30;
// Costumes that cover the whole face and draw their own eyes/mask.
const FACE_HIDDEN = new Set(['Ghost', 'Hazmat', 'Shinobi', 'Shaman', 'Luchador', 'Scarecrow', 'Mummy', 'Yeti', 'Astronaut', 'Android']);

const shadeCache = new Map<string, string>();
function shade(hex: string, factor: number): string {
  const key = `${hex}:${factor}`;
  const cached = shadeCache.get(key);
  if (cached !== undefined) return cached;
  const h = hex.charAt(0) === '#' ? hex.slice(1) : hex;
  const n = parseInt(h, 16);
  const r = Math.max(0, Math.min(255, Math.round(((n >> 16) & 255) * factor)));
  const g = Math.max(0, Math.min(255, Math.round(((n >> 8) & 255) * factor)));
  const b = Math.max(0, Math.min(255, Math.round((n & 255) * factor)));
  const out = `rgb(${r}, ${g}, ${b})`;
  if (shadeCache.size > 512) shadeCache.clear();
  shadeCache.set(key, out);
  return out;
}

function drawArm(ctx: CanvasRenderingContext2D, side: number, hx: number, hy: number, armShade: string, gloveCol: string): void {
  const sy = side * 25;
  ctx.strokeStyle = AVATAR_INK;
  ctx.lineWidth = 14.5;
  ctx.beginPath();
  ctx.moveTo(-2, sy);
  ctx.lineTo(hx, hy);
  ctx.stroke();
  ctx.strokeStyle = armShade;
  ctx.lineWidth = 8.8;
  ctx.beginPath();
  ctx.moveTo(-2, sy);
  ctx.lineTo(hx, hy);
  ctx.stroke();
  ctx.fillStyle = gloveCol;
  ctx.strokeStyle = AVATAR_INK;
  ctx.lineWidth = 2.8;
  ctx.beginPath();
  ctx.arc(hx, hy, 7, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

/** Draw one Foes-style fighter centred at (0,0) facing +x. Caller rotates / scales. */
export function drawAvatarLocal(ctx: CanvasRenderingContext2D, o: AvatarLook): void {
  const skinCol = SKIN_COLORS[o.skin[0] % SKIN_COLORS.length].color;
  const gloveOpt = GLOVES[o.skin[1] % GLOVES.length];
  const gloveCol = gloveOpt.color === 'transparent' ? skinCol : gloveOpt.color; // None inherits the skin tone
  const body = o.skin[2] % BODY_SKINS.length;
  const armCol = BODY_SKINS[body].armColor ?? skinCol; // covered costumes override bare-arm skin tone
  const hasGun = o.weapon >= 1 && o.weapon <= GUNS.length - 1 && !!GUNS[o.weapon];
  const swing = o.swingAge >= 0 && o.swingAge < 0.18 ? Math.sin((o.swingAge / 0.18) * Math.PI) : 0;
  const faceHidden = FACE_HIDDEN.has(BODY_SKINS[body].name);
  // Full-face masks that don't draw their own face get a dark fabric base instead of letting
  // the selected skin tone leak through gaps (Shinobi's eye slit intentionally shows skin).
  const maskBase = faceHidden && BODY_SKINS[body].name !== 'Shinobi';
  const headCol = maskBase ? '#3a3d42' : skinCol;
  const headShade = maskBase ? '#2f3237' : shade(skinCol, 0.92);

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // --- Gun + arms under the head: forearms (skin tone on open costumes, sleeve colour on covered
  // ones) with glove hands and the barrel peek out from beneath the silhouette. Right hand grips
  // the handle; left hand holds further forward.
  const skinShade = shade(skinCol, 0.92);
  const armShade = shade(armCol, 0.92);
  const browCol = shade(skinCol, 0.58);
  const punchRight = o.punchRight !== false;
  if (hasGun) {
    const hold = gunHold(o.weapon);
    // Left (support) arm sits beneath the gun; the gun overlays it, then the right hand grips
    // the handle on top of the gun.
    drawArm(ctx, -1, hold.tx + hold.fore * hold.scale, hold.ty + (hold.foreY ?? -5), armShade, gloveCol);
    ctx.save();
    ctx.translate(hold.tx, hold.ty);
    ctx.scale(hold.scale, hold.scale);
    drawGun(ctx, o.weapon, 1);
    ctx.restore();
    drawArm(ctx, 1, hold.tx + hold.grip * hold.scale, hold.ty + (hold.handY ?? 6), armShade, gloveCol);
  } else if (swing > 0.02) {
    if (punchRight) {
      drawArm(ctx, -1, 33 + swing * 4, -17, armShade, gloveCol);
      drawArm(ctx, 1, 42 + swing * 20, 14 - swing * 4, armShade, gloveCol);
    } else {
      drawArm(ctx, 1, 33 + swing * 4, 17, armShade, gloveCol);
      drawArm(ctx, -1, 42 + swing * 20, -(14 - swing * 4), armShade, gloveCol);
    }
  } else {
    drawArm(ctx, 1, 36, 16, armShade, gloveCol);
    drawArm(ctx, -1, 36, -16, armShade, gloveCol);
  }

  // --- Head (big round top-down face): the whole body silhouette (no torso plate behind it)
  ctx.fillStyle = headCol;
  ctx.strokeStyle = AVATAR_INK;
  ctx.lineWidth = 3.6;
  ctx.beginPath();
  ctx.arc(0, 0, HEAD_R, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  // Subtle two-tone shading crescent, derived from the face skin tone (or dark mask base)
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, HEAD_R - 1.8, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = headShade;
  ctx.beginPath();
  ctx.arc(-5, 5, HEAD_R, 0, Math.PI * 2);
  ctx.rect(-40, -40, 80, 80);
  ctx.fill('evenodd');
  ctx.restore();

  if (!faceHidden) {
    // Face: big cartoon eyes, brows, nose
    for (let side = 0; side < 2; side++) {
      const sy = side === 0 ? -1 : 1;
      ctx.strokeStyle = browCol;
      ctx.lineWidth = 3.4;
      ctx.beginPath();
      ctx.moveTo(11, sy * 17.2);
      ctx.lineTo(20.5, sy * 14.6);
      ctx.stroke();
      ctx.fillStyle = '#fafafa';
      ctx.strokeStyle = AVATAR_INK;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.ellipse(17, sy * 10, 5.6, 6.4, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#2f3038';
      ctx.beginPath();
      ctx.arc(19.4, sy * 10, 2.7, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(20.3, sy * 10 - 1, 1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = skinShade;
    ctx.strokeStyle = AVATAR_INK;
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(29.2, 0, 3.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }

  // --- Headgear on top
  drawCostume(ctx, body, skinCol);

  // Punch arc stays above the body so the swing reads clearly.
  if (!hasGun && swing > 0.02) {
    ctx.strokeStyle = `rgba(255,255,255,${0.42 * swing})`;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.arc(0, 0, 51 + swing * 12, -0.7, 0.7);
    ctx.stroke();
  }
}

/** Paint the landing-page character preview on the white menu card. */
export function paintSkinPreview(canvas: HTMLCanvasElement, skin: Skin, cssSize: number, maxDpr = 2): void {
  const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
  const size = Math.round(cssSize * dpr);
  if (canvas.width !== size || canvas.height !== size) {
    canvas.width = size;
    canvas.height = size;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.scale(dpr, dpr);
  // Soft grassy disc so the character pops on the white card
  const cx = cssSize / 2;
  const cy = cssSize / 2 + cssSize * 0.02;
  ctx.fillStyle = '#e8efe0';
  ctx.beginPath();
  ctx.arc(cx, cy, cssSize * 0.44, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(69, 69, 69, 0.12)';
  ctx.lineWidth = 2;
  ctx.stroke();
  const scale = cssSize / 118;
  ctx.translate(cx - 4 * scale, cy + 4 * scale);
  ctx.scale(scale, scale);
  ctx.rotate(-0.62);
  drawAvatarLocal(ctx, { skin, weapon: 0, swingAge: 99, punchRight: true });
  ctx.restore();
}
