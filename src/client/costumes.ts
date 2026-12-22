// Costume headgear drawings, one per BODY_SKINS entry (same order as src/shared/skin.ts).
// Top-down chibi style: flat 2-3 tone fills with #454545 ink outlines. `skinCol` is the
// selected face tone (used for the Shinobi eye slit).

const INK = '#454545';
const TAU = Math.PI * 2;

function inkPath(ctx: CanvasRenderingContext2D, fill: string, lw = 3.2): void {
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = lw;
  ctx.stroke();
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string, lw = 3): void {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  inkPath(ctx, fill, lw);
}

function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string, lw = 2.8): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  inkPath(ctx, fill, lw);
}

/** Back-of-head sector (closed across at x = r*cos(open)); leaves the face wedge open. */
function backDome(
  ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, open: number, fill: string, lw = 3.3,
): void {
  ctx.beginPath();
  ctx.arc(cx, cy, r, open, TAU - open);
  ctx.closePath();
  inkPath(ctx, fill, lw);
}

function arcStroke(
  ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, a0: number, a1: number, color: string, width: number, ink = 0, anticlockwise = false,
): void {
  const draw = (c: string, w: number): void => {
    ctx.beginPath();
    ctx.arc(cx, cy, r, a0, a1, anticlockwise);
    ctx.strokeStyle = c;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.stroke();
  };
  if (ink > 0) draw(INK, width + ink * 2);
  draw(color, width);
}

function line(
  ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[], color: string, width: number, ink = 0, close = false,
): void {
  const draw = (c: string, w: number): void => {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    if (close) ctx.closePath();
    ctx.strokeStyle = c;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  };
  if (ink > 0) draw(INK, width + ink * 2);
  draw(color, width);
}

function ellipsePath(ctx: CanvasRenderingContext2D, x: number, y: number, rx: number, ry: number, rot = 0): void {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, rot, 0, TAU);
}

function feather(
  ctx: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, width: number, color: string, lw = 2.6,
): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  ctx.save();
  ctx.translate(x0, y0);
  ctx.rotate(Math.atan2(dy, dx));
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(len * 0.42, -width, len, 0);
  ctx.quadraticCurveTo(len * 0.42, width, 0, 0);
  ctx.closePath();
  inkPath(ctx, color, lw);
  ctx.beginPath();
  ctx.moveTo(4, 0);
  ctx.lineTo(len - 4, 0);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 1.6;
  ctx.stroke();
  ctx.restore();
}

function flower(ctx: CanvasRenderingContext2D, cx: number, cy: number, petal: string): void {
  for (let k = 0; k < 5; k++) {
    const a = -Math.PI / 2 + (k * TAU) / 5;
    disc(ctx, cx + Math.cos(a) * 3.3, cy + Math.sin(a) * 3.3, 2.9, petal, 1.7);
  }
  disc(ctx, cx, cy, 2.2, '#e0b23f', 1.6);
}

function shakoPath(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.arc(-1, 0, 31.5, 1.26, TAU - 1.26);
  ctx.closePath();
}

// Helpers for the legacy body-skin headgears, kept pixel-compatible with the old avatar.
function hatBack(ctx: CanvasRenderingContext2D, radius: number, fill: string, open = 1.22): void {
  backDome(ctx, 0, 0, radius, open, fill, 3.2);
}

function hatRim(ctx: CanvasRenderingContext2D, radius: number, color: string, open = 1.0, width = 2.4): void {
  arcStroke(ctx, 0, 0, radius, open + 0.06, TAU - open - 0.06, color, width);
}

function star(ctx: CanvasRenderingContext2D, cx: number, cy: number, outer: number, inner: number, points = 5): void {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? outer : inner;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

export type CostumeDrawer = (ctx: CanvasRenderingContext2D, skinCol: string) => void;

const DRAWERS: Record<string, CostumeDrawer> = {
  valkyrie: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Braids trailing behind the helm
      for (const sy of [-1, 1]) {
        for (let k = 0; k < 3; k++) {
          disc(ctx, -33 - k * 4.6, sy * (10 + k * 2.7), 4.9 - k * 0.55, k === 1 ? '#c9ad78' : '#d9c08c', 2.3);
        }
      }
      // Steel helm shell
      backDome(ctx, -1, 0, 31.5, 1.24, '#8b97a3', 3.4);
      arcStroke(ctx, -1, 0, 27.4, 1.34, TAU - 1.34, '#6f7c86', 4.6);
      // Rivets
      for (const [x, y] of [[-15, -17], [-15, 17], [-25, -8], [-25, 8]] as const) disc(ctx, x, y, 1.7, '#6f7c86', 1.5);
      // Wings mounted on the temples, sweeping back over the helm rim
      for (const sy of [-1, 1]) {
        ctx.save(); ctx.scale(1, sy);
        ctx.beginPath();
        ctx.moveTo(0, 20.5);
        ctx.quadraticCurveTo(-11, 22, -27, 35.5);
        ctx.quadraticCurveTo(-21, 29.5, -17, 29.0);
        ctx.quadraticCurveTo(-25, 29.0, -32, 25.0);
        ctx.quadraticCurveTo(-24, 23.8, -16, 23.5);
        ctx.quadraticCurveTo(-22, 21.5, -26, 17.0);
        ctx.quadraticCurveTo(-12, 19.5, 0, 24.5);
        ctx.closePath();
        inkPath(ctx, '#e3ddca', 2.9);
        line(ctx, [{ x: -5, y: 23 }, { x: -24, y: 31.8 }], '#c2b9a3', 1.8);
        line(ctx, [{ x: -6, y: 23.5 }, { x: -25.5, y: 24.8 }], '#c2b9a3', 1.8);
        line(ctx, [{ x: -6, y: 22.8 }, { x: -20, y: 19.3 }], '#c2b9a3', 1.8);
        ctx.restore();
      }
      // Gold wing mounts on top
      for (const sy of [-1, 1]) disc(ctx, -3, sy * 24.3, 4.5, '#d9aa45', 2.3);
      // Slim nasal bar
      rr(ctx, 11.5, -2.6, 13.5, 5.2, 2.6, '#8b97a3', 2.3);
      ctx.restore();
    },
  gladiator: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Bronze dome
      backDome(ctx, -1, 0, 31.5, 1.26, '#b98542', 3.4);
      arcStroke(ctx, -1, 0, 27.6, 1.32, TAU - 1.32, '#d9aa45', 4.2);
      // Rivets
      for (const a of [1.75, 2.35, 2.95, 3.55, 4.15, 4.55]) {
        disc(ctx, -1 + Math.cos(a) * 22.5, Math.sin(a) * 22.5, 1.8, '#8a622f', 1.5);
      }
      // Cheek guards
      for (const sy of [-1, 1]) {
        ctx.save(); ctx.scale(1, sy);
        ctx.beginPath();
        ctx.moveTo(8, 19.5);
        ctx.lineTo(23, 21.5);
        ctx.quadraticCurveTo(28, 24.5, 24, 29);
        ctx.lineTo(9, 29.5);
        ctx.quadraticCurveTo(5, 25, 8, 19.5);
        ctx.closePath();
        inkPath(ctx, '#a9793b', 2.8);
        line(ctx, [{ x: 10, y: 24.5 }, { x: 23, y: 25.4 }], '#8a622f', 1.8);
        disc(ctx, 20.5, 24.8, 1.7, '#d9aa45', 1.3);
        ctx.restore();
      }
      // Crimson plume front-to-back over the crown
      ctx.beginPath();
      ctx.moveTo(7, -4.4);
      ctx.bezierCurveTo(-6, -7.4, -26, -6.4, -37, 0);
      ctx.bezierCurveTo(-26, 6.4, -6, 7.4, 7, 4.4);
      ctx.quadraticCurveTo(11.5, 0, 7, -4.4);
      ctx.closePath();
      inkPath(ctx, '#c14a3a', 2.8);
      line(ctx, [{ x: 4, y: 0 }, { x: -30, y: 0 }], '#9a352f', 2.0);
      for (const x of [-4, -13, -22]) {
        line(ctx, [{ x, y: -4.6 }, { x: x - 4, y: 0 }], '#9a352f', 1.7);
        line(ctx, [{ x, y: 4.6 }, { x: x - 4, y: 0 }], '#9a352f', 1.7);
      }
      ctx.restore();
    },
  mummy: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Head wrap
      disc(ctx, 0, 0, 31.5, '#e6dcc4', 3.5);
      ctx.save();
      ctx.beginPath(); ctx.arc(0, 0, 30, 0, TAU); ctx.clip();
      // Overlapping linen bands
      const bands: [string, number, number][] = [
        ['#c2b497', -20, 8], ['#d5c9ae', -10, 6.5], ['#c2b497', 1, 7], ['#d5c9ae', 11, 6.5], ['#c2b497', 21, 8],
      ];
      for (const [col, y, w] of bands) {
        ctx.beginPath();
        ctx.moveTo(-36, y + 4);
        ctx.quadraticCurveTo(0, y - 12, 36, y - 4);
        ctx.strokeStyle = col; ctx.lineWidth = w; ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-36, y + 4 + w / 2);
        ctx.quadraticCurveTo(0, y - 12 + w / 2, 36, y - 4 + w / 2);
        ctx.strokeStyle = '#a99b80'; ctx.lineWidth = 1.5; ctx.stroke();
      }
      // Stray wrap ends at the back
      line(ctx, [{ x: -28, y: 6 }, { x: -35, y: 11 }, { x: -33, y: 16 }], '#c2b497', 4.6, 2.2);
      ctx.restore();
      ctx.beginPath(); ctx.arc(0, 0, 31.5, 0, TAU); ctx.strokeStyle = INK; ctx.lineWidth = 3.5; ctx.stroke();
      // Curved gold face band
      ctx.beginPath();
      ctx.moveTo(16, -19.5);
      ctx.quadraticCurveTo(11.5, 0, 16, 19.5);
      ctx.lineTo(22.6, 19.5);
      ctx.quadraticCurveTo(25.8, 0, 22.6, -19.5);
      ctx.closePath();
      inkPath(ctx, '#d4aa45', 2.9);
      // Eye holes
      for (const sy of [-1, 1]) {
        ellipsePath(ctx, 19.6, sy * 10.2, 3.9, 4.8);
        inkPath(ctx, '#2e2f33', 1.9);
        disc(ctx, 20.4, sy * 9.6, 1.2, '#efe3b8', 0.01);
      }
      ctx.restore();
    },
  luchador: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Fan crest behind the head
      const hubX = -5;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(hubX, 0);
      ctx.arc(hubX, 0, 42, 2.02, TAU - 2.02);
      ctx.closePath();
      const fan = new Path2D();
      fan.moveTo(hubX, 0);
      fan.arc(hubX, 0, 42, 2.02, TAU - 2.02);
      fan.closePath();
      ctx.fillStyle = '#efe3b8'; ctx.fill();
      ctx.strokeStyle = INK; ctx.lineWidth = 3.2; ctx.stroke();
      ctx.save(); ctx.clip(fan);
      for (let i = 0; i < 9; i++) {
        const a = 2.02 + (i * (TAU - 4.04)) / 8;
        ctx.beginPath();
        ctx.moveTo(hubX, 0);
        ctx.lineTo(hubX + Math.cos(a) * 44, Math.sin(a) * 44);
        ctx.strokeStyle = i % 2 === 0 ? '#b8433c' : '#2f8f8a';
        ctx.lineWidth = 5.2;
        ctx.stroke();
      }
      ctx.restore();
      for (let i = 0; i <= 8; i++) {
        const a = 2.02 + (i * (TAU - 4.04)) / 8;
        disc(ctx, hubX + Math.cos(a) * 38.4, Math.sin(a) * 38.4, 2.1, '#d9aa45', 1.5);
      }
      ctx.restore();
      // Mask
      disc(ctx, 0, 0, 31.5, '#2f8f8a', 3.6);
      // Crimson brow V
      ctx.beginPath();
      ctx.moveTo(22, 0); ctx.lineTo(12, -10.5); ctx.lineTo(1, 0); ctx.lineTo(12, 10.5); ctx.closePath();
      inkPath(ctx, '#b8433c', 2.5);
      disc(ctx, 12, 0, 2.7, '#d9aa45', 1.7);
      // Side trim dots
      for (const sy of [-1, 1]) {
        for (const [x, y] of [[-6, 26], [-17, 22], [-24, 12]] as const) disc(ctx, x, sy * y, 2.2, '#efe3b8', 1.6);
      }
      // Cream eye cut-outs with pupils
      for (const sy of [-1, 1]) {
        ellipsePath(ctx, 17.2, sy * 10, 7.2, 7.6);
        inkPath(ctx, '#efe3b8', 2.6);
        disc(ctx, 19.5, sy * 10, 3.1, '#2f3038', 0.01);
        disc(ctx, 20.4, sy * 10 - 1, 1.1, '#ffffff', 0.01);
      }
      // Stitched mouth
      ctx.beginPath();
      ctx.moveTo(24, -7); ctx.quadraticCurveTo(28.8, 0, 24, 7);
      ctx.strokeStyle = INK; ctx.lineWidth = 2.8; ctx.stroke();
      for (const sy of [-4.4, -1.5, 1.5, 4.4]) {
        const xm = 24 + 2.7 * (1 - Math.abs(sy) / 8.2);
        line(ctx, [{ x: xm - 1.7, y: sy - 1.6 }, { x: xm + 1.7, y: sy + 1.6 }], INK, 1.9);
      }
      ctx.restore();
    },
  astronaut: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Hoses behind
      for (const sy of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(-10, sy * 29);
        ctx.bezierCurveTo(-22, sy * 39, -33, sy * 36, -36, sy * 25);
        ctx.strokeStyle = INK; ctx.lineWidth = 7.2; ctx.lineCap = 'round'; ctx.stroke();
        ctx.strokeStyle = '#343a41'; ctx.lineWidth = 3.6; ctx.stroke();
      }
      // Shell
      ctx.beginPath(); ctx.arc(0, 0, 34, 0, TAU); ctx.fillStyle = '#f1eee6'; ctx.fill();
      ctx.save(); ctx.clip();
      arcStroke(ctx, 0, 0, 30.4, 1.36, TAU - 1.36, '#b8433c', 6.4);
      ctx.restore();
      ctx.beginPath(); ctx.arc(0, 0, 34, 0, TAU); ctx.strokeStyle = INK; ctx.lineWidth = 3.7; ctx.stroke();
      // Seam ring
      arcStroke(ctx, 0, 0, 27.2, 1.2, TAU - 1.2, '#c9c5b8', 2.1);
      // Gold visor wedge
      ctx.beginPath();
      ctx.moveTo(1, 0);
      ctx.arc(1, 0, 25.5, -0.95, 0.95);
      ctx.closePath();
      inkPath(ctx, '#d9aa45', 3.1);
      arcStroke(ctx, 1, 0, 19.5, -0.8, 0.8, '#b98a35', 3.8);
      disc(ctx, 1, 0, 3.2, '#b98a35', 2.0);
      // Hose ports
      for (const sy of [-1, 1]) {
        disc(ctx, -5, sy * 30.5, 6.2, '#343a41', 2.8);
        disc(ctx, -5, sy * 30.5, 2.4, '#8891a0', 1.6);
      }
      ctx.restore();
    },
  miner: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Leather ear pads
      for (const sy of [-1, 1]) {
        rr(ctx, -14, sy === 1 ? 25 : -40, 22, 15, 7, '#5a4634', 2.8);
      }
      // Cap
      backDome(ctx, -1, 0, 31.5, 1.26, '#3a3d42', 3.4);
      arcStroke(ctx, -1, 0, 27.8, 1.32, TAU - 1.32, '#2b2e32', 4.8);
      // Seams
      arcStroke(ctx, -1, 0, 17.5, 1.72, 2.75, '#2b2e32', 2.2);
      arcStroke(ctx, -1, 0, 17.5, 3.53, 4.56, '#2b2e32', 2.2);
      arcStroke(ctx, -1, 0, 9.5, 1.55, 4.73, '#2b2e32', 2.2);
      // Soot smudges
      ellipsePath(ctx, -17, -7, 5.2, 3.2, 0.5); ctx.fillStyle = '#2f3237'; ctx.fill();
      ellipsePath(ctx, -22, 10, 3.6, 2.6, -0.4); ctx.fill();
      // Brass lamp bracket + lamp
      rr(ctx, 1, -4.6, 9, 9.2, 2.5, '#b58a35', 2.2);
      disc(ctx, 10, 0, 7.6, '#d1a244', 2.8);
      disc(ctx, 11.2, 0, 4.7, '#efe3b8', 2.1);
      // Bandana over nose and mouth
      ctx.beginPath();
      ctx.moveTo(23.5, -12.2);
      ctx.bezierCurveTo(29, -10.5, 33, -5, 35, 0);
      ctx.bezierCurveTo(33, 5, 29, 10.5, 23.5, 12.2);
      ctx.quadraticCurveTo(25.6, 0, 23.5, -12.2);
      ctx.closePath();
      inkPath(ctx, '#8f3f36', 2.8);
      line(ctx, [{ x: 26.5, y: -7 }, { x: 27.2, y: -2 }, { x: 26.6, y: 3 }, { x: 27.4, y: 8 }], '#712e28', 1.8);
      ctx.restore();
    },
  hussar: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Shako shell
      shakoPath(ctx); inkPath(ctx, '#243c5e', 3.5);
      // Crimson band + gold braids
      arcStroke(ctx, -1, 0, 27.2, 1.5, TAU - 1.5, '#a13f36', 4.6);
      arcStroke(ctx, -1, 0, 21.5, 1.62, TAU - 1.62, '#d9aa45', 3.0, 1.8);
      arcStroke(ctx, -1, 0, 15.0, 1.78, TAU - 1.78, '#d9aa45', 2.6, 1.6);
      for (const sy of [-1, 1]) disc(ctx, 1.5, sy * 20.4, 3.0, '#d9aa45', 1.8);
      // Gold front plate
      rr(ctx, -4, -8.5, 14, 17, 3, '#d9aa45', 2.6);
      ctx.beginPath(); ctx.moveTo(3, -4.8); ctx.lineTo(6.6, 0); ctx.lineTo(3, 4.8); ctx.lineTo(-0.6, 0); ctx.closePath();
      inkPath(ctx, '#e9dfc6', 1.9);
      // Sweeping cream plume (top side)
      ctx.beginPath();
      ctx.moveTo(1, -18);
      ctx.bezierCurveTo(-7, -33, -21, -41, -32, -37);
      ctx.bezierCurveTo(-27, -32, -20, -28, -11, -23);
      ctx.bezierCurveTo(-17, -27, -22, -30, -25, -31);
      ctx.bezierCurveTo(-18, -30, -9, -26, -3, -20);
      ctx.closePath();
      inkPath(ctx, '#e9dfc6', 2.8);
      line(ctx, [{ x: -5, y: -23 }, { x: -24, y: -35 }], '#c6b89b', 1.8);
      line(ctx, [{ x: -7, y: -25 }, { x: -18, y: -31 }], '#c6b89b', 1.8);
      ctx.restore();
    },
  berserker: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Fur ruff behind
      for (let i = 0; i < 7; i++) {
        const a = 1.6 + (i * (TAU - 3.2)) / 6;
        disc(ctx, -12 + Math.cos(a) * 27, Math.sin(a) * 27, 9, '#3a3835', 2.8);
      }
      ellipsePath(ctx, -12, 0, 23, 32); inkPath(ctx, '#3a3835', 3.2);
      arcStroke(ctx, -12, 0, 19, 1.85, 2.5, '#56524f', 2.6);
      arcStroke(ctx, -12, 0, 19, 3.78, 4.43, '#56524f', 2.6);
      arcStroke(ctx, -12, 0, 24, 2.75, 3.53, '#56524f', 2.6);
      arcStroke(ctx, -12, 0, 25.5, 1.45, 1.95, '#56524f', 2.4);
      arcStroke(ctx, -12, 0, 25.5, 4.33, 4.83, '#56524f', 2.4);
      // Iron helm
      backDome(ctx, -1, 0, 31.5, 1.26, '#5a5e66', 3.5);
      arcStroke(ctx, -1, 0, 27.8, 1.32, TAU - 1.32, '#44474d', 5.0);
      // Crown ridge
      rr(ctx, -28, -3.4, 33, 6.8, 3.4, '#6d727c', 2.3);
      // Rivets
      for (const a of [1.95, 2.6, 3.14, 3.68, 4.33]) disc(ctx, -1 + Math.cos(a) * 22.8, Math.sin(a) * 22.8, 2.0, '#44474d', 1.6);
      // Nasal bar
      rr(ctx, 8, -2.8, 17, 5.6, 2.8, '#5a5e66', 2.4);
      // Big curved bone horns on top of the helm edges
      for (const sy of [-1, 1]) {
        ctx.save(); ctx.scale(1, sy);
        ctx.beginPath();
        ctx.moveTo(1, 24);
        ctx.bezierCurveTo(11, 30, 12, 41, 1, 46.5);
        ctx.bezierCurveTo(4, 40, 2, 32, -6, 27);
        ctx.closePath();
        inkPath(ctx, '#e3d7b8', 3.2);
        line(ctx, [{ x: 1, y: 29 }, { x: 4, y: 35 }, { x: 2.5, y: 41 }], '#c9bb9a', 2.1);
        line(ctx, [{ x: -2, y: 28.5 }, { x: 6, y: 35 }], '#c9bb9a', 1.8);
        ctx.restore();
      }
      ctx.restore();
    },
  scarecrow: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Straw tufts behind
      for (const a of [1.62, 1.98, 2.35, 2.74, 3.12, 3.5, 3.88, 4.25, 4.62]) {
        const c = Math.cos(a); const s = Math.sin(a);
        ctx.beginPath();
        ctx.moveTo(c * 22, s * 22);
        ctx.lineTo(c * 41 - s * 4, s * 41 + c * 4);
        ctx.lineTo(c * 43 + s * 4, s * 43 - c * 4);
        ctx.lineTo(c * 25, s * 25);
        ctx.closePath();
        inkPath(ctx, '#e0c36a', 2.3);
      }
      // Sack hood
      disc(ctx, 0, 0, 31.5, '#c9a56d', 3.6);
      ctx.save();
      ctx.beginPath(); ctx.arc(0, 0, 29.5, 0, TAU); ctx.clip();
      // Burlap weave strokes
      for (const [x, y] of [[-18, -14], [-10, -19], [-21, 2], [-17, 15], [-6, 18], [2, -17], [-4, 4]] as const) {
        line(ctx, [{ x: x - 4, y }, { x: x + 4, y }], '#ad8b56', 1.7);
        line(ctx, [{ x, y: y - 4 }, { x, y: y + 4 }], '#ad8b56', 1.7);
      }
      ctx.restore();
      // Crimson repair patch + stitches
      ctx.save(); ctx.translate(-11, 14); ctx.rotate(-0.25);
      rr(ctx, -5.2, -5.2, 10.4, 10.4, 1.2, '#8f3f36', 2.1);
      line(ctx, [{ x: -6.8, y: -2.5 }, { x: 6.8, y: -2.5 }], '#e6dcc4', 1.5);
      line(ctx, [{ x: -6.8, y: 2.5 }, { x: 6.8, y: 2.5 }], '#e6dcc4', 1.5);
      ctx.restore();
      // X eyes
      for (const sy of [-1, 1]) {
        line(ctx, [{ x: 12.2, y: sy * 10 - 5.6 }, { x: 21.6, y: sy * 10 + 5.6 }], INK, 4.0);
        line(ctx, [{ x: 12.2, y: sy * 10 + 5.6 }, { x: 21.6, y: sy * 10 - 5.6 }], INK, 4.0);
      }
      // Stitched mouth
      ctx.beginPath(); ctx.moveTo(24, -7.5); ctx.quadraticCurveTo(28.6, 0, 24, 7.5);
      ctx.strokeStyle = INK; ctx.lineWidth = 2.8; ctx.stroke();
      for (const sy of [-4.4, -1.5, 1.5, 4.4]) {
        const xm = 24 + 2.6 * (1 - Math.abs(sy) / 8.4);
        line(ctx, [{ x: xm - 1.5, y: sy - 1.7 }, { x: xm + 1.5, y: sy + 1.7 }], INK, 1.9);
      }
      // Rope neck seam + knot
      arcStroke(ctx, -1, 0, 28.2, 1.78, TAU - 1.78, '#b08a52', 3.2, 1.7);
      disc(ctx, -30, 0, 4.8, '#b08a52', 2.4);
      line(ctx, [{ x: -32, y: 2 }, { x: -37, y: 8 }], '#b08a52', 3.0, 1.8);
      line(ctx, [{ x: -33, y: -1 }, { x: -39, y: -5 }], '#b08a52', 3.0, 1.8);
      ctx.restore();
    },
  yeti: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Fluffy scalloped ruff
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        disc(ctx, Math.cos(a) * 31, Math.sin(a) * 31, 9.4, '#eef1ee', 3.0);
      }
      disc(ctx, 0, 0, 31, '#eef1ee', 3.2);
      // Fur shadow curls
      for (const [a0, a1, r] of [[1.45, 2.05, 25], [2.2, 2.8, 27], [2.95, 3.55, 25], [3.7, 4.3, 27], [4.45, 5.0, 25]] as const) {
        arcStroke(ctx, 0, 0, r, a0, a1, '#c8d3d6', 2.7);
      }
      // Round ear nubs sitting outside the fur ruff
      for (const sy of [-1, 1]) {
        disc(ctx, -8, sy * 37, 9.2, '#eef1ee', 3.0);
        disc(ctx, -8, sy * 37, 4.4, '#c8d3d6', 1.9);
      }
      // Goggle strap around the crown
      arcStroke(ctx, 0, 0, 30.2, 0.95, TAU - 0.95, '#6f5138', 3.4, 2.0);
      // Brass goggles
      for (const sy of [-1, 1]) disc(ctx, 16, sy * 10.5, 10, '#c9a13f', 3.0);
      rr(ctx, 11.5, -3.5, 9, 7, 3.5, '#c9a13f', 2.4);
      for (const sy of [-1, 1]) disc(ctx, 16, sy * 10.5, 6.6, '#7fc4cf', 2.3);
      ctx.restore();
    },
  chef: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Base band behind the head
      backDome(ctx, -1, 0, 30.5, 1.28, '#f4f0e4', 3.2);
      // Puffy crown puffs
      for (const [x, y, r] of [[-15, -21, 12.5], [-15, 21, 12.5], [-28, 0, 13.5], [-22, -11, 11], [-22, 11, 11]] as const) {
        disc(ctx, x, y, r, '#f4f0e4', 3.0);
      }
      ellipsePath(ctx, -11, 0, 20.5, 23); inkPath(ctx, '#f4f0e4', 3.1);
      // Pleat creases
      arcStroke(ctx, -11, 0, 15.5, 2.1, 2.85, '#d8d0be', 2.4);
      arcStroke(ctx, -11, 0, 15.5, 3.43, 4.18, '#d8d0be', 2.4);
      arcStroke(ctx, -11, 0, 9.5, 1.95, 4.33, '#d8d0be', 2.2);
      // Crimson neckerchief knot + tails
      ctx.save(); ctx.translate(-3, 29); ctx.rotate(0.16);
      ctx.beginPath(); ctx.moveTo(-1, 1); ctx.lineTo(-9, 8); ctx.lineTo(-3, 9.5); ctx.closePath(); inkPath(ctx, '#b53d35', 2.3);
      ctx.beginPath(); ctx.moveTo(1, 2); ctx.lineTo(-2, 10.5); ctx.lineTo(4.5, 8.5); ctx.closePath(); inkPath(ctx, '#b53d35', 2.3);
      disc(ctx, 0, 0, 5.2, '#b53d35', 2.6);
      ctx.restore();
      ctx.restore();
    },
  beekeeper: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Coiled straw skep
      backDome(ctx, -1, 0, 32, 1.28, '#d9b96a', 3.4);
      for (const [r, col, w] of [[27, '#b08e45', 3.0], [20, '#b08e45', 2.8], [13, '#b08e45', 2.6]] as const) {
        arcStroke(ctx, -1, 0, r, 1.38, TAU - 1.38, col, w);
      }
      arcStroke(ctx, -1, 0, 30.2, 1.46, TAU - 1.46, '#e0a52f', 3.8);
      // Skep top notch + honey dots
      for (const a of [1.75, 2.3, 2.9, 3.38, 3.98, 4.53]) {
        disc(ctx, -1 + Math.cos(a) * 23.5, Math.sin(a) * 23.5, 1.6, '#e0a52f', 0.01);
      }
      // Mesh veil over the face wedge: tint + fine diamond lattice
      const veilPath = new Path2D();
      veilPath.moveTo(0, 0);
      veilPath.arc(0, 0, 31.5, -1.22, 1.22);
      veilPath.closePath();
      ctx.fillStyle = 'rgba(76, 74, 67, 0.14)';
      ctx.fill(veilPath);
      ctx.save();
      ctx.clip(veilPath);
      ctx.strokeStyle = 'rgba(46, 45, 40, 0.38)';
      ctx.lineWidth = 1.15;
      for (let off = -66; off <= 66; off += 6.4) {
        ctx.beginPath(); ctx.moveTo(-2, off - 34); ctx.lineTo(38, off + 34); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-2, off + 34); ctx.lineTo(38, off - 34); ctx.stroke();
      }
      ctx.restore();
      arcStroke(ctx, 0, 0, 31.6, -1.22, 1.22, '#4c4a43', 3.2, 2.2);
      ctx.restore();
    },
  shinobi: (ctx, skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Flowing headband tails behind
      ctx.beginPath();
      ctx.moveTo(-20, 2);
      ctx.bezierCurveTo(-28, 6, -36, 13, -43, 11);
      ctx.lineTo(-38, 6); ctx.lineTo(-44, 3);
      ctx.bezierCurveTo(-35, 1, -27, -2, -20, -3);
      ctx.closePath(); inkPath(ctx, '#9a3f38', 2.8);
      ctx.beginPath();
      ctx.moveTo(-20, -2);
      ctx.bezierCurveTo(-29, -8, -37, -15, -43, -19);
      ctx.lineTo(-39, -12); ctx.lineTo(-45, -11);
      ctx.bezierCurveTo(-36, -6, -28, 0, -20, 4);
      ctx.closePath(); inkPath(ctx, '#9a3f38', 2.8);
      line(ctx, [{ x: -24, y: 0 }, { x: -37, y: 8 }], '#7d2f2a', 1.7);
      line(ctx, [{ x: -24, y: -1 }, { x: -37, y: -13 }], '#7d2f2a', 1.7);
      // Hood
      disc(ctx, 0, 0, 31.5, '#343c5c', 3.5);
      // Wrap folds
      arcStroke(ctx, 0, 0, 25.2, 1.55, 2.35, '#23283d', 2.5);
      arcStroke(ctx, 0, 0, 25.2, 2.75, 3.6, '#23283d', 2.5);
      arcStroke(ctx, 0, 0, 25.2, 4.0, 4.78, '#23283d', 2.5);
      arcStroke(ctx, -1, 0, 17.5, 2.1, 3.2, '#23283d', 2.2);
      // Headband knot at the back
      disc(ctx, -27.5, 0, 4.8, '#9a3f38', 2.4);
      // Eye slit with eyes
      ctx.save();
      ctx.beginPath(); ctx.arc(0, 0, 30.4, 0, TAU); ctx.clip();
      rr(ctx, 8, -20, 18, 40, 9, skinCol, 2.8);
      ctx.restore();
      for (const sy of [-1, 1]) {
        ellipsePath(ctx, 17, sy * 10, 5.6, 6.4); inkPath(ctx, '#fafafa', 2.6);
        disc(ctx, 19.4, sy * 10, 2.7, '#2f3038', 0.01);
        disc(ctx, 20.3, sy * 10 - 1, 1.0, '#ffffff', 0.01);
      }
      // Steel forehead plate
      rr(ctx, -3.5, -7, 11.5, 14, 3.2, '#8891a0', 2.4);
      for (const sy of [-1, 1]) disc(ctx, 2, sy * 4, 1.3, '#5e6675', 1.2);
      ctx.restore();
    },
  monk: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Dark cord behind beads
      arcStroke(ctx, -1, 0, 24.2, 1.28, TAU - 1.28, '#4a3424', 2.8);
      // Chunky prayer beads
      const n = 12;
      for (let i = 0; i < n; i++) {
        const a = 1.32 + (i * (TAU - 2.64)) / (n - 1);
        const x = -1 + Math.cos(a) * 24.2;
        const y = Math.sin(a) * 24.2;
        disc(ctx, x, y, 4.5, i % 2 === 0 ? '#6b4a32' : '#9a6a45', 2.4);
      }
      // Tassel knots at the ends
      for (const sy of [-1, 1]) {
        const x = -1 + Math.cos(1.32) * 24.2;
        const y = sy * Math.sin(1.32) * 24.2;
        line(ctx, [{ x, y }, { x: x - 3, y: y + sy * 5.5 }], '#a13f36', 2.4, 1.8);
      }
      // Tilaka: painted crimson diamond along the brow centre with a gold dot
      ctx.beginPath();
      ctx.moveTo(4.5, 0); ctx.lineTo(11.5, -3.3); ctx.lineTo(18.5, 0); ctx.lineTo(11.5, 3.3); ctx.closePath();
      inkPath(ctx, '#a13f36', 1.9);
      disc(ctx, 21.2, 0, 2.1, '#d9aa45', 1.6);
      ctx.restore();
    },
  jester: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Collar lobes behind
      for (let i = 0; i < 7; i++) {
        const a = 1.55 + (i * (TAU - 3.1)) / 6;
        disc(ctx, Math.cos(a) * 33, Math.sin(a) * 33, 8.3, '#e6dcc4', 2.8);
      }
      // Cap base
      backDome(ctx, -1, 0, 31.5, 1.26, '#2f8f8a', 3.4);
      arcStroke(ctx, -1, 0, 26.8, 1.5, TAU - 1.5, '#c9584a', 4.8);
      // Cream diamonds along the band
      for (const a of [1.9, 2.65, 3.14, 3.63, 4.38]) disc(ctx, -1 + Math.cos(a) * 26.8, Math.sin(a) * 26.8, 2.2, '#efe3b8', 1.6);
      // Horns on top of the cap base (teal top, coral bottom) with checks + bells
      for (const sy of [1, -1]) {
        const fill = sy === 1 ? '#c9584a' : '#2f8f8a';
        ctx.save();
        ctx.scale(1, sy);
        const horn = new Path2D();
        horn.moveTo(-14, -22);
        horn.bezierCurveTo(-24, -34, -16, -47, -1, -45.5);
        horn.bezierCurveTo(-8, -40, -8, -31, -3, -24);
        horn.closePath();
        ctx.fillStyle = fill; ctx.fill(horn);
        ctx.strokeStyle = INK; ctx.lineWidth = 3.2; ctx.stroke(horn);
        ctx.save(); ctx.clip(horn);
        for (const [dx, dy, s] of [[-14, -30, 4.6], [-10, -38, 4.0], [-6, -25.5, 3.2]] as const) {
          ctx.save(); ctx.translate(dx, dy); ctx.rotate(0.78);
          ctx.fillStyle = '#efe3b8'; ctx.fillRect(-s / 2, -s / 2, s, s);
          ctx.restore();
        }
        ctx.restore();
        ctx.strokeStyle = INK; ctx.lineWidth = 3.2; ctx.stroke(horn);
        // Gold button at the horn root
        disc(ctx, -15, -23, 2.6, '#d9aa45', 1.8);
        ctx.restore();
        // Bell at the horn tip
        disc(ctx, -1, sy * 45.5, 5.3, '#d9aa45', 2.6);
        line(ctx, [{ x: -4, y: sy * 45.5 }, { x: 2, y: sy * 45.5 }], INK, 1.6);
      }
      ctx.restore();
    },
  royalguard: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Fluffy fur bumps around the back
      for (let i = 0; i < 8; i++) {
        const a = 1.45 + (i * (TAU - 2.9)) / 7;
        disc(ctx, -13 + Math.cos(a) * 27, Math.sin(a) * 33, 8.6, '#2d2c30', 2.8);
      }
      ellipsePath(ctx, -13, 0, 24, 33); inkPath(ctx, '#2d2c30', 3.6);
      // Fur tuft highlights
      arcStroke(ctx, -13, 0, 18.5, 1.75, 2.35, '#45434a', 2.5);
      arcStroke(ctx, -13, 0, 19.5, 2.75, 3.35, '#45434a', 2.5);
      arcStroke(ctx, -13, 0, 18.5, 3.8, 4.4, '#45434a', 2.5);
      arcStroke(ctx, -13, 0, 24.5, 1.95, 2.55, '#45434a', 2.3);
      arcStroke(ctx, -13, 0, 24.5, 3.65, 4.25, '#45434a', 2.3);
      // Gold bead chain around the back
      arcStroke(ctx, -10, 0, 22.5, 1.55, TAU - 1.55, INK, 2.2);
      for (let i = 0; i < 9; i++) {
        const a = 1.55 + (i * (TAU - 3.1)) / 8;
        disc(ctx, -10 + Math.cos(a) * 22.5, Math.sin(a) * 22.5, 3.1, '#d9aa45', 2.0);
      }
      // Crimson plume swept up
      ctx.beginPath();
      ctx.moveTo(-4, -21);
      ctx.bezierCurveTo(-6, -32, -15, -41, -26, -39);
      ctx.bezierCurveTo(-22, -33, -17, -27, -12, -20);
      ctx.closePath();
      inkPath(ctx, '#c14a3a', 2.8);
      line(ctx, [{ x: -8, y: -25 }, { x: -21, y: -35 }], '#9a352f', 1.9);
      line(ctx, [{ x: -9, y: -22 }, { x: -17, y: -29 }], '#9a352f', 1.7);
      ctx.restore();
    },
  trapper: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Ringed tail behind
      ctx.save();
      ctx.translate(-19, 4); ctx.rotate(2.25);
      const tail = new Path2D();
      tail.moveTo(0, -7.5);
      tail.bezierCurveTo(10, -10, 24, -8, 31, -1);
      tail.bezierCurveTo(34, 2, 33, 6, 28, 7.5);
      tail.bezierCurveTo(20, 9, 9, 9, 0, 7.5);
      tail.closePath();
      ctx.fillStyle = '#7a5a3f'; ctx.fill(tail);
      ctx.save(); ctx.clip(tail);
      for (const [x, w, col] of [[4, 5, '#3a2e25'], [11, 4.6, '#b39a72'], [17.5, 4.4, '#3a2e25'], [24, 4, '#b39a72'], [29.5, 3.6, '#3a2e25']] as const) {
        ctx.fillStyle = col; ctx.fillRect(x - w / 2, -12, w, 24);
      }
      ctx.restore();
      ctx.strokeStyle = INK; ctx.lineWidth = 3.0; ctx.stroke(tail);
      ctx.restore();
      // Fur bumps then cap dome
      for (let i = 0; i < 7; i++) {
        const a = 1.2 + (i * (TAU - 2.4)) / 6;
        disc(ctx, -1 + Math.cos(a) * 29.5, Math.sin(a) * 29.5, 7.1, '#7a5a3f', 2.8);
      }
      backDome(ctx, -1, 0, 31.5, 1.27, '#7a5a3f', 3.4);
      // Fur tufts
      arcStroke(ctx, -1, 0, 22.5, 1.6, 2.25, '#5a3f2d', 2.5);
      arcStroke(ctx, -1, 0, 21.5, 2.6, 3.25, '#9c7a58', 2.3);
      arcStroke(ctx, -1, 0, 22.5, 3.75, 4.4, '#5a3f2d', 2.5);
      arcStroke(ctx, -1, 0, 26, 2.85, 3.4, '#5a3f2d', 2.3);
      // Leather band along the rim
      arcStroke(ctx, -1, 0, 29.2, 1.32, TAU - 1.32, '#5a3f2d', 4.4);
      // Leather ear flaps + brass buckles
      for (const sy of [-1, 1]) {
        rr(ctx, -15, sy === 1 ? 23 : -37, 19, 14, 7, '#5a3f2d', 2.8);
        rr(ctx, -8, sy === 1 ? 28.5 : -33.5, 6.5, 4.6, 1.2, '#c9a13f', 1.8);
      }
      // Brass diamond buckle on the crown
      ctx.beginPath(); ctx.moveTo(-8, -5.2); ctx.lineTo(-2.6, 0); ctx.lineTo(-8, 5.2); ctx.lineTo(-13.4, 0); ctx.closePath();
      inkPath(ctx, '#c9a13f', 2.3);
      disc(ctx, -8, 0, 1.5, '#5a3f2d', 0.01);
      ctx.restore();
    },
  shaman: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Dangling feathers behind the mask
      for (const sy of [-1, 1]) {
        feather(ctx, -15, sy * 23, -34, sy * 31, 7.2, '#c9973a', 2.6);
        feather(ctx, -9, sy * 26, -32, sy * 36, 7.2, '#2f7a76', 2.6);
        feather(ctx, -20, sy * 17, -35, sy * 21, 6.2, '#c9973a', 2.5);
      }
      // Skull + short muzzle
      disc(ctx, 0, 0, 31.5, '#e6dcc4', 3.5);
      ellipsePath(ctx, 33.5, 0, 8.2, 6.8); inkPath(ctx, '#e6dcc4', 3.0);
      ellipsePath(ctx, 37.2, 0, 1.4, 2.3); inkPath(ctx, '#2e2f33', 1.4);
      // Hollow sockets
      for (const sy of [-1, 1]) {
        ctx.save(); ctx.translate(15.5, sy * 10.8); ctx.rotate(sy * 0.22);
        ellipsePath(ctx, 0, 0, 6.9, 8.1); inkPath(ctx, '#2e2f33', 2.8);
        ctx.restore();
      }
      // Skull cracks
      line(ctx, [{ x: 7, y: -21 }, { x: 2, y: -25 }, { x: 3, y: -28 }], '#b8ab90', 1.9);
      line(ctx, [{ x: 1, y: 17 }, { x: -3, y: 21 }], '#b8ab90', 1.8);
      // Painted mark on the brow
      line(ctx, [{ x: 4.5, y: -4.2 }, { x: 8.8, y: 0 }, { x: 4.5, y: 4.2 }], '#8f3f36', 2.4);
      disc(ctx, 1.2, 0, 1.5, '#2f7a76', 0.01);
      // Branching antlers mounted on top of the crown
      for (const sy of [-1, 1]) {
        ctx.save(); ctx.scale(1, sy);
        line(ctx, [{ x: -4, y: 24 }, { x: -11, y: 31 }, { x: -19, y: 40 }], '#b59a6c', 5.4, 2.3);
        line(ctx, [{ x: -11, y: 31 }, { x: -3, y: 36 }, { x: 2, y: 42 }], '#b59a6c', 4.4, 2.1);
        line(ctx, [{ x: -15, y: 35 }, { x: -19, y: 41 }], '#b59a6c', 3.8, 1.9);
        disc(ctx, -4, 24, 3.6, '#b59a6c', 2.0);
        ctx.restore();
      }
      ctx.restore();
    },
  android: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Antenna behind the shell
      line(ctx, [{ x: -12, y: -27 }, { x: -20, y: -38 }], '#c14a3a', 2.8, 2.7);
      disc(ctx, -21, -39.5, 4.9, '#c14a3a', 2.6);
      // Boxy shell
      rr(ctx, -32, -30, 64, 60, 18, '#9ba7b0', 3.8);
      // Inset back panel + vents + screws
      rr(ctx, -26, -16, 26, 32, 8, '#b4bec6', 2.2);
      for (const y of [-6, 0, 6]) line(ctx, [{ x: -21.5, y }, { x: -8, y }], '#6f7c86', 2.7);
      for (const sy of [-1, 1]) disc(ctx, -21, sy * 23, 2.2, '#6f7c86', 1.7);
      // Side bolt discs
      for (const sy of [-1, 1]) {
        disc(ctx, -4, sy * 30, 6.4, '#6f7c86', 2.8);
        disc(ctx, -4, sy * 30, 2.3, '#343a41', 0.01);
      }
      // Charcoal face plate
      rr(ctx, 4, -21, 22, 42, 9, '#343a41', 3.0);
      // Visor slot + amber LED slit
      rr(ctx, 8, -16, 9, 32, 4.5, '#1c2025', 2.3);
      rr(ctx, 10.6, -12, 3.9, 24, 1.9, '#e4aa3f', 1.8);
      // Speaker grille plate
      rr(ctx, 18.2, -9, 6.6, 18, 2.4, '#6f7c86', 2.1);
      for (const y of [-4, 0, 4]) line(ctx, [{ x: 19.8, y }, { x: 23.2, y }], INK, 1.6);
      ctx.restore();
    },
  gardener: (ctx, _skinCol) => {
      ctx.save(); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      // Wide brim
      backDome(ctx, -1, 0, 41, 1.32, '#d9bf7a', 3.6);
      // Weave rings + radial ticks
      arcStroke(ctx, -1, 0, 34, 1.38, TAU - 1.38, '#b99c55', 2.4);
      arcStroke(ctx, -1, 0, 27, 1.38, TAU - 1.38, '#b99c55', 2.2);
      for (let i = 0; i <= 12; i++) {
        const a = 1.48 + (i * (TAU - 2.96)) / 12;
        line(ctx, [{ x: -1 + Math.cos(a) * 36.5, y: Math.sin(a) * 36.5 }, { x: -1 + Math.cos(a) * 40, y: Math.sin(a) * 40 }], '#b99c55', 2.0);
      }
      // Crown
      backDome(ctx, -4, 0, 24, 1.34, '#e3cb8a', 3.2);
      // Visible crimson hat band inside the wreath
      arcStroke(ctx, -4, 0, 18.6, 1.44, TAU - 1.44, '#9a3f38', 3.8);
      // Crown weave rings + centre button
      arcStroke(ctx, -4, 0, 12.6, 1.5, TAU - 1.5, '#c9ad68', 2.1);
      arcStroke(ctx, -4, 0, 7.0, 1.5, TAU - 1.5, '#c9ad68', 1.9);
      disc(ctx, -4, 0, 2.6, '#c9ad68', 0.01);
      // Leaves + flowers around the crown
      for (let i = 0; i < 5; i++) {
        const a = 1.62 + (i * (TAU - 3.24)) / 4;
        const x = -4 + Math.cos(a) * 21.8;
        const y = Math.sin(a) * 21.8;
        ctx.save(); ctx.translate(x, y); ctx.rotate(a + Math.PI / 2);
        ellipsePath(ctx, 0, 0, 5.6, 2.8); inkPath(ctx, '#6f8a51', 1.8);
        ctx.restore();
      }
      for (let i = 0; i < 5; i++) {
        const a = 1.88 + (i * (TAU - 3.76)) / 4;
        const x = -4 + Math.cos(a) * 23.6;
        const y = Math.sin(a) * 23.6;
        flower(ctx, x, y, i % 2 === 0 ? '#f0e8d0' : '#d4664f');
      }
      ctx.restore();
    },
  recruit: (ctx, _skinCol) => {
      // Recruit: khaki field cap with a dark band and top button.
      hatBack(ctx, 32, '#8a7a52');
      hatRim(ctx, 26.5, '#5f5237', 1.22, 5);
      ctx.fillStyle = '#6e5a3c';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(-2, 0, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
  },
  scout: (ctx, _skinCol) => {
      // Scout: olive ushanka with folded cuff and ear flaps.
      hatBack(ctx, 33, '#6f8a51');
      hatRim(ctx, 27.5, '#9ab77a', 1.22, 6);
      for (const sy of [-1, 1]) {
        ctx.save();
        ctx.translate(-8, sy * 27);
        ctx.rotate(sy * 0.32);
        ctx.fillStyle = '#5f7a44';
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.roundRect(-10, -6, 20, 12, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#d9e3c1';
        ctx.beginPath();
        ctx.roundRect(-3, -3.6, 8, 7.2, 2.4);
        ctx.fill();
        ctx.restore();
      }
  },
  raider: (ctx, _skinCol) => {
      // Raider: dark hair + crimson bandana with knot tails at the back.
      hatBack(ctx, 31.5, '#4a3d32', 1.2);
      ctx.fillStyle = '#b54d3f';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(-14, -33.5, 22, 67, 9);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#e9d9c0';
      for (const dy of [-11, 9]) {
        ctx.beginPath();
        ctx.arc(-3, dy, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      // Knot + tails
      ctx.fillStyle = '#a44438';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.8;
      ctx.beginPath();
      ctx.arc(-25, -17, 5.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-27, -19);
      ctx.lineTo(-43, -27);
      ctx.lineTo(-36, -14);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(-25, -13);
      ctx.lineTo(-39, -5);
      ctx.lineTo(-31, -20);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
  },
  sentinel: (ctx, _skinCol) => {
      // Sentinel: slate combat helmet with star emblem and rim highlight.
      hatBack(ctx, 34, '#76748c');
      hatRim(ctx, 28, '#5b5874', 1.22, 5.5);
      ctx.fillStyle = '#f0e8c8';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.2;
      star(ctx, -4, -6, 8.5, 3.8);
      ctx.fill();
      ctx.stroke();
      for (const sy of [-1, 1]) {
        ctx.fillStyle = '#5b5874';
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(-10, sy * 23, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
  },
  ghost: (ctx, _skinCol) => {
      // Ghost: dark hood with a pale skull mask and hollow sockets.
      hatBack(ctx, 35, '#3c404b', 1.18);
      hatRim(ctx, 29, '#2c3039', 1.18, 4);
      // White skull faceplate
      ctx.fillStyle = '#efede3';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(2, -20, 27, 40, 13);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#2e3138';
      for (const sy of [-1, 1]) {
        ctx.beginPath();
        ctx.ellipse(13, sy * 10, 6.2, 6.8, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#fafafa';
      for (const sy of [-1, 1]) {
        ctx.beginPath();
        ctx.arc(15, sy * 10, 2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#2e3138';
      ctx.beginPath();
      ctx.moveTo(25, -3.5);
      ctx.lineTo(30, 0);
      ctx.lineTo(25, 3.5);
      ctx.closePath();
      ctx.fill();
      for (let i = -1; i <= 1; i++) {
        ctx.fillRect(19 + i * 3.2, 12, 1.8, 5);
      }
  },
  hazmat: (ctx, _skinCol) => {
      // Hazmat: mustard hood, black twin-lens respirator and filter snout.
      hatBack(ctx, 32, '#b3aa5d', 1.22);
      hatRim(ctx, 26.5, '#8a8242', 1.22, 4.5);
      for (const sy of [-1, 1]) {
        ctx.fillStyle = '#343a41';
        ctx.strokeStyle = INK;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(15, sy * 10.5, 8.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#6b7882';
        ctx.beginPath();
        ctx.arc(17, sy * 10.5, 3.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#4b4f55';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.roundRect(22, -8, 14, 16, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#8a9198';
      ctx.beginPath();
      ctx.roundRect(29, -5.6, 4, 11.2, 2);
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2;
      ctx.stroke();
  },
  recon: (ctx, _skinCol) => {
      // Recon: wide boonie hat with band and leafy tufts.
      hatBack(ctx, 39, '#7d7052', 1.14);
      hatBack(ctx, 29.5, '#988a66', 1.22);
      hatRim(ctx, 25.5, '#6c5f43', 1.22, 5);
      const leaves = [
        [-24, -14, 0.5], [-27, 2, -0.4], [-20, 15, 0.2], [-12, -25, 0.8],
      ] as const;
      for (const [lx, ly, rot] of leaves) {
        ctx.save();
        ctx.translate(lx, ly);
        ctx.rotate(rot);
        ctx.fillStyle = '#6f8a51';
        ctx.strokeStyle = INK;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.ellipse(0, 0, 8.6, 4.4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      ctx.fillStyle = '#4a4f3b';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(2, -22, 4.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
  },
  juggernaut: (ctx, _skinCol) => {
      // Juggernaut: heavy slate helmet, rivets and a gold vision crest.
      hatBack(ctx, 36, '#5a5e6c', 1.22);
      hatRim(ctx, 29.5, '#3f434f', 1.22, 6);
      ctx.fillStyle = '#7f8494';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.roundRect(-27, -5, 22, 10, 5);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#e3b23c';
      ctx.beginPath();
      ctx.roundRect(-9, -34, 9, 68, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#5a5e6c';
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.2;
      for (const [rx, ry] of [[-20, -19], [-20, 19], [-6, -27], [-6, 27]] as const) {
        ctx.beginPath();
        ctx.arc(rx, ry, 2.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
  },
};

export const COSTUME_DRAWERS: CostumeDrawer[] = [
  DRAWERS.recruit,
  DRAWERS.scout,
  DRAWERS.raider,
  DRAWERS.sentinel,
  DRAWERS.recon,
  DRAWERS.ghost,
  DRAWERS.juggernaut,
  DRAWERS.hazmat,
  DRAWERS.trapper,
  DRAWERS.miner,
  DRAWERS.hussar,
  DRAWERS.royalguard,
  DRAWERS.shinobi,
  DRAWERS.monk,
  DRAWERS.berserker,
  DRAWERS.valkyrie,
  DRAWERS.gladiator,
  DRAWERS.shaman,
  DRAWERS.luchador,
  DRAWERS.scarecrow,
  DRAWERS.mummy,
  DRAWERS.yeti,
  DRAWERS.jester,
  DRAWERS.chef,
  DRAWERS.beekeeper,
  DRAWERS.gardener,
  DRAWERS.astronaut,
  DRAWERS.android,
];

export function drawCostume(ctx: CanvasRenderingContext2D, costume: number, skinCol: string): void {
  const draw = COSTUME_DRAWERS[((costume % COSTUME_DRAWERS.length) + COSTUME_DRAWERS.length) % COSTUME_DRAWERS.length];
  if (!draw) return;
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  draw(ctx, skinCol);
  ctx.restore();
}
