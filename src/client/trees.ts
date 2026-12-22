// Top-down Foes-style tree canopies for the eight regional tree variants.

import { mulberry32 } from '../shared/mapgen';

const INK = '#454545';
type TreePalette = readonly [string, string, string];

export const TREE_PALETTES: Record<number, TreePalette> = {
  2: ['#b3763f', '#cf975a', '#e6b97a'], // Amber Bloom
  5: ['#b55f7c', '#d9839f', '#f0b3c8'], // Cherry Blossom
  6: ['#983f2d', '#c15a38', '#e28752'], // Maple Ember
  8: ['#3f7a4e', '#589a62', '#86bd82'], // Island Palm
  10: ['#456a38', '#5d8248', '#7a9c5f'], // Valley Oak
  11: ['#36566a', '#4d788c', '#a7ced9'], // Frost Spruce
  12: ['#84742e', '#ad9640', '#d4bd5c'], // Golden Ginkgo
  13: ['#2f5a52', '#477a70', '#f4fbfa'], // Snowcap Pine
};

function starPath(ctx: CanvasRenderingContext2D, pts: { x: number; y: number }[]): void {
  ctx.beginPath();
  for (let i = 0; i < pts.length; i++) {
    if (i === 0) ctx.moveTo(pts[i].x, pts[i].y);
    else ctx.lineTo(pts[i].x, pts[i].y);
  }
  ctx.closePath();
}

function leafStar(rand: () => number, cx: number, cy: number, outer: number, inner: number, lobes: number, jitter = 0.07): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i < lobes * 2; i++) {
    const a = (i / (lobes * 2)) * Math.PI * 2 - Math.PI / 2 + (rand() - 0.5) * 0.12;
    const r = (i % 2 === 0 ? outer : inner) * (1 + (rand() - 0.5) * jitter);
    pts.push({ x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r });
  }
  return pts;
}

function cloudPath(ctx: CanvasRenderingContext2D, rand: () => number, cx: number, cy: number, outer: number, inner: number, lobes: number): void {
  // Rounded scalloped canopy: bulging outer arcs between inner notches.
  ctx.beginPath();
  const n = lobes;
  for (let i = 0; i < n; i++) {
    const a0 = (i / n) * Math.PI * 2 - Math.PI / 2;
    const a1 = ((i + 1) / n) * Math.PI * 2 - Math.PI / 2;
    const m = (a0 + a1) / 2;
    const r = outer * (0.94 + rand() * 0.1);
    const x0 = cx + Math.cos(a0) * inner;
    const y0 = cy + Math.sin(a0) * inner;
    const x1 = cx + Math.cos(a1) * inner;
    const y1 = cy + Math.sin(a1) * inner;
    const cxp = cx + Math.cos(m) * r * 1.24;
    const cyp = cy + Math.sin(m) * r * 1.24;
    if (i === 0) ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(cxp, cyp, x1, y1);
  }
  ctx.closePath();
}

function paintLayer(
  ctx: CanvasRenderingContext2D, cx: number, cy: number, fill: string, lw: number, outline: boolean, draw: () => void,
): void {
  ctx.save();
  ctx.translate(cx, cy);
  draw();
  ctx.fillStyle = fill;
  ctx.fill();
  if (outline) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = lw;
    ctx.stroke();
  }
  ctx.restore();
}

function paintStarLayers(
  ctx: CanvasRenderingContext2D, cx: number, cy: number, cols: readonly string[], seedBase: number, outer: number, inner: number,
  lobes: number, jitter: number, rotations: readonly number[] = [0, 0, 0],
): void {
  const scales = [1, 0.72, 0.44];
  for (let i = 0; i < 3; i++) {
    const sc = scales[i]!;
    paintLayer(ctx, cx, cy, cols[i]!, 6.4, i === 0, () => {
      if (rotations[i]) ctx.rotate(rotations[i]!);
      starPath(ctx, leafStar(mulberry32(seedBase + i * 17 + Math.round(sc * 100)), 0, 0, outer * sc, inner * sc, lobes, jitter));
    });
  }
}

function paintCloudLayers(
  ctx: CanvasRenderingContext2D, cx: number, cy: number, cols: readonly string[], seedBase: number, outer: number, inner: number,
  lobes: number, options: { sx?: number; sy?: number; rotations?: readonly number[] } = {},
): void {
  const scales = [1, 0.72, 0.44];
  for (let i = 0; i < 3; i++) {
    const sc = scales[i]!;
    paintLayer(ctx, cx, cy, cols[i]!, 6.4, i === 0, () => {
      if (options.sx || options.sy) ctx.scale(options.sx ?? 1, options.sy ?? 1);
      if (options.rotations?.[i]) ctx.rotate(options.rotations[i]!);
      cloudPath(ctx, mulberry32(seedBase + i * 19 + Math.round(sc * 100)), 0, 0, outer * sc, inner * sc, lobes);
    });
  }
}

function drawBlossom(ctx: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  // Tiny flat rosette: no per-petal ink so it stays readable at small sizes.
  ctx.fillStyle = '#ffe1eb';
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 - Math.PI / 2;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * r * 0.78, y + Math.sin(a) * r * 0.78, r * 0.82, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#f2c14e';
  ctx.beginPath();
  ctx.arc(x, y, r * 0.55, 0, Math.PI * 2);
  ctx.fill();
}

function paintPalm(ctx: CanvasRenderingContext2D, cx: number, cy: number, cols: readonly [string, string, string]): void {
  const rng = mulberry32(0x9a71);
  const fronds = 7;
  for (let i = 0; i < fronds; i++) {
    const a = (i / fronds) * Math.PI * 2 + 0.28 + (rng() - 0.5) * 0.12;
    const len = 98 * (0.88 + rng() * 0.14);
    const width = 27 * (0.88 + rng() * 0.2);
    const tx = Math.cos(a) * len;
    const ty = Math.sin(a) * len;
    const px = -Math.sin(a);
    const py = Math.cos(a);
    const mx1 = Math.cos(a) * len * 0.42 + px * width;
    const my1 = Math.sin(a) * len * 0.42 + py * width;
    const mx2 = Math.cos(a) * len * 0.78 + px * width * 0.62;
    const my2 = Math.sin(a) * len * 0.78 + py * width * 0.62;
    const nx1 = Math.cos(a) * len * 0.42 - px * width;
    const ny1 = Math.sin(a) * len * 0.42 - py * width;
    const nx2 = Math.cos(a) * len * 0.78 - px * width * 0.62;
    const ny2 = Math.sin(a) * len * 0.78 - py * width * 0.62;
    paintLayer(ctx, cx, cy, i % 2 === 0 ? cols[0] : cols[1], 5.4, true, () => {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(mx1, my1, tx, ty);
      ctx.quadraticCurveTo(mx2, my2, tx, ty);
      ctx.quadraticCurveTo(nx2, ny2, tx, ty);
      ctx.quadraticCurveTo(nx1, ny1, 0, 0);
      ctx.closePath();
    });
  }
  paintLayer(ctx, cx, cy, cols[2], 5, true, () => {
    cloudPath(ctx, mulberry32(0x9a72), 0, 0, 21, 16, 7);
  });
}

/**
 * Paint one tree sprite in a `size × size` coordinate space (centred horizontally, canopy centre
 * slightly below middle to match the in-game renderer anchor). `variant` is a TREE_PALETTES key.
 */
export function paintTree(ctx: CanvasRenderingContext2D, variant: number, size = 260): void {
  const cx = size / 2;
  const cy = size / 2 + 6;
  ctx.save();
  ctx.lineJoin = 'round';

  const cols = TREE_PALETTES[variant] ?? TREE_PALETTES[2]!;

  if (variant === 2) {
    // Shipped amber canopy: rounded scallops (kept bit-for-bit with the game sprite).
    const drawLayer = (scale: number, fill: string, lw: number, outline: boolean): void => {
      ctx.save();
      ctx.translate(cx, cy);
      cloudPath(ctx, mulberry32(0x51 + variant * 7 + Math.round(scale * 100)), 0, 0, 96 * scale, 78 * scale, 8);
      ctx.fillStyle = fill;
      ctx.fill();
      if (outline) {
        ctx.strokeStyle = INK;
        ctx.lineWidth = lw;
        ctx.stroke();
      }
      ctx.restore();
    };
    drawLayer(1, cols[0], 6.4, true);
    drawLayer(0.72, cols[1], 0, false);
    drawLayer(0.44, cols[2], 0, false);
    ctx.restore();
    return;
  }

  switch (variant) {
    case 5: { // Cherry Blossom
      paintCloudLayers(ctx, cx, cy, cols, 0xc50, 98, 76, 7, { rotations: [0, 0.12, -0.12] });
      const blossoms: [number, number, number][] = [
        [-36, -28, 5.2], [12, -40, 4.6], [42, -6, 5.4], [28, 30, 4.8], [-16, 34, 5], [-54, 8, 4.4], [-4, -4, 4.2],
      ];
      for (const [bx, by, br] of blossoms) drawBlossom(ctx, cx + bx, cy + by, br);
      break;
    }
    case 6: // Maple Ember
      paintStarLayers(ctx, cx, cy, cols, 0xa60, 102, 64, 10, 0.08, [0, 0.14, -0.14]);
      break;
    case 8: // Island Palm
      paintPalm(ctx, cx, cy, cols);
      break;
    case 10: // Valley Oak
      paintCloudLayers(ctx, cx, cy, cols, 0xb0, 98, 77, 8);
      break;
    case 11: { // Frost Spruce
      paintStarLayers(ctx, cx, cy, cols, 0xf10, 103, 64, 11, 0.05, [0, -0.12, 0.12]);
      // Small pale frost clusters on the light crown.
      const frost = mulberry32(0xf19);
      ctx.fillStyle = '#e2f3f8';
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2 + 0.3;
        const r = 12 + frost() * 12;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 3.4 + frost() * 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    case 12: // Golden Ginkgo
      paintStarLayers(ctx, cx, cy, cols, 0x610, 100, 84, 12, 0.05, [0, 0.08, -0.08]);
      break;
    case 13: { // Snowcap Pine
      paintStarLayers(ctx, cx, cy, cols, 0x513, 102, 64, 11, 0.05, [0, 0.15, -0.15]);
      const snow = mulberry32(0x514);
      ctx.fillStyle = '#ffffff';
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2 + 0.2;
        const r = 34 + snow() * 18;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r, 5 + snow() * 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
      break;
    }
    default:
      paintStarLayers(ctx, cx, cy, cols, 0x31, 100, 78, 9, 0.07);
  }
  ctx.restore();
}
