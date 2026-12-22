// Biome-specific sprites: small solid props (rocks / desert cactus) and pure visual ground
// decorations (4 kinds per biome, 2 variants each).

import { mulberry32 } from '../shared/mapgen';
import { BIOME_AUTUMN, BIOME_DESERT, BIOME_SNOW, BIOME_VALLEY, type BiomeId } from '../shared/biomes';
import { createCanvas, type SpriteImage } from './canvas-factory';

const INK = '#454545';
const SS = 2;

export interface DecorSprite {
  c: SpriteImage;
  w: number; // world px
  h: number; // world px
}

function mkCanvas(w: number, h: number): { c: SpriteImage; x: CanvasRenderingContext2D } {
  const { c, x } = createCanvas(w * SS, h * SS);
  x.scale(SS, SS);
  x.lineJoin = 'round';
  x.lineCap = 'round';
  return { c, x };
}

function blobPath(ctx: CanvasRenderingContext2D, rand: () => number, rx: number, ry: number, n = 9): void {
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    const rr = 0.86 + rand() * 0.26;
    pts.push([Math.cos(a) * rx * rr, Math.sin(a) * ry * rr]);
  }
  ctx.beginPath();
  const first = pts[0]!;
  const last = pts[n - 1]!;
  ctx.moveTo((last[0] + first[0]) / 2, (last[1] + first[1]) / 2);
  for (let i = 0; i < n; i++) {
    const cur = pts[i]!;
    const next = pts[(i + 1) % n]!;
    ctx.quadraticCurveTo(cur[0], cur[1], (cur[0] + next[0]) / 2, (cur[1] + next[1]) / 2);
  }
  ctx.closePath();
}

function leaf(ctx: CanvasRenderingContext2D, x: number, y: number, len: number, wid: number, ang: number, fill: string, lw = 2.2): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  ctx.beginPath();
  ctx.moveTo(-len / 2, 0);
  ctx.quadraticCurveTo(0, -wid, len / 2, 0);
  ctx.quadraticCurveTo(0, wid, -len / 2, 0);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  if (lw > 0) {
    ctx.strokeStyle = INK;
    ctx.lineWidth = lw;
    ctx.stroke();
  }
  ctx.restore();
}

function flower(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, petal: string, center = '#f0c75e', petals = 5): void {
  // Flat tiny rosette: no per-petal ink so small flowers read cleanly instead of as ink blobs.
  ctx.fillStyle = petal;
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2 - Math.PI / 2;
    ctx.beginPath();
    ctx.ellipse(x + Math.cos(a) * r * 0.78, y + Math.sin(a) * r * 0.78, r * 0.82, r * 0.82, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = center;
  ctx.beginPath();
  ctx.arc(x, y, r * 0.55, 0, Math.PI * 2);
  ctx.fill();
}

function tuft(ctx: CanvasRenderingContext2D, n: number, len: number, blade: string, dx = 5, width = 2.4): void {
  for (const pass of [0, 1]) {
    ctx.strokeStyle = pass === 0 ? INK : blade;
    ctx.lineWidth = pass === 0 ? width * 1.9 : width;
    const count = Math.max(1, n);
    for (let i = 0; i < count; i++) {
      const t = count === 1 ? 0 : i / (count - 1) - 0.5;
      const x = t * dx * count;
      const bend = t * 6 + (i % 2 === 0 ? -3 : 3);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.quadraticCurveTo(x + bend * 0.4, -len * 0.5, x + bend, -len);
      ctx.stroke();
    }
  }
}

function rockPath(ctx: CanvasRenderingContext2D, rand: () => number, R: number): void {
  const n = 7 + Math.floor(rand() * 2);
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (rand() - 0.5) * 0.32;
    const r = R * (0.82 + rand() * 0.26);
    pts.push([Math.cos(a) * r, Math.sin(a) * r * 0.92 - 2]);
  }
  ctx.beginPath();
  pts.forEach((p, i) => { if (i === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
  ctx.closePath();
}

function drawCactus(ctx: CanvasRenderingContext2D, variant: number): void {
  // Top-down cactus rosette: round central pad, radiating round side pads, ribs and spine dots.
  const main = '#4f8a55';
  const light = '#74ad6c';
  const dark = '#386a42';
  const pad = (px: number, py: number, rx: number, ry: number, rot: number): void => {
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(rot);
    ctx.fillStyle = main;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 4.4;
    ctx.beginPath();
    ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = light;
    ctx.beginPath();
    ctx.ellipse(-rx * 0.16, -ry * 0.16, rx * 0.52, ry * 0.52, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };
  const off = variant === 0 ? 0.38 : 0.78;
  const count = 5;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2 + off;
    const dist = 33;
    pad(Math.cos(a) * dist, Math.sin(a) * dist, 17, 14, a);
  }
  // Central round body, on top of the side pads.
  ctx.fillStyle = main;
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.ellipse(0, 0, 26, 24, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = light;
  ctx.beginPath();
  ctx.ellipse(-4, -3, 15, 13, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = dark;
  ctx.lineWidth = 2.3;
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 6, Math.sin(a) * 6);
    ctx.lineTo(Math.cos(a) * 21, Math.sin(a) * 21);
    ctx.stroke();
  }
  ctx.fillStyle = '#eee5b8';
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2 + 0.1;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * 23, Math.sin(a) * 23, 1.6, 0, Math.PI * 2);
    ctx.fill();
  }
  // Top-down blooms on the crown.
  flower(ctx, 0, 0, 5.2, variant === 0 ? '#e58aa3' : '#f0a7b9');
  if (variant === 1) flower(ctx, 12, 9, 3.5, '#f7d57e');
}

export function makeBiomeProp(biome: BiomeId, variant: number): SpriteImage {
  const size = 128;
  const { c, x } = mkCanvas(size, size);
  x.translate(size / 2, size / 2);
  if (biome === BIOME_DESERT) {
    drawCactus(x, variant);
    return c;
  }
  const palettes: Record<number, [string, string, string, string]> = {
    [BIOME_SNOW]: ['#b1bec6', '#e9f3f6', '#8798a2', '#ffffff'],
    [BIOME_AUTUMN]: ['#a38766', '#cfb38a', '#7d6750', '#c9763a'],
    [BIOME_VALLEY]: ['#a6a69a', '#d3d0c3', '#7e7d72', '#6f9a57'],
  };
  const [base, light, dark, accent] = palettes[biome] ?? palettes[BIOME_VALLEY]!;
  const rand = mulberry32(0x40cc + biome * 731 + variant * 131);
  const R = 34 + rand() * 5;
  x.fillStyle = base;
  rockPath(x, rand, R);
  x.fill();
  x.save();
  rockPath(x, mulberry32(0x40cc + biome * 731 + variant * 131), R);
  x.clip();
  x.fillStyle = light;
  x.beginPath();
  x.ellipse(-10, -13, 24, 16, -0.4, 0, Math.PI * 2);
  x.fill();
  x.fillStyle = dark;
  x.beginPath();
  x.ellipse(12, 17, 28, 16, 0.3, 0, Math.PI * 2);
  x.fill();
  if (biome === BIOME_SNOW) {
    x.fillStyle = accent;
    x.beginPath();
    x.ellipse(-8, -22, 24, 11, -0.25, 0, Math.PI * 2);
    x.fill();
    x.beginPath();
    x.ellipse(-26, 4, 10, 7, 0.2, 0, Math.PI * 2);
    x.fill();
  } else if (biome === BIOME_AUTUMN) {
    x.fillStyle = accent;
    x.beginPath();
    x.ellipse(-16, -18, 13, 8, -0.4, 0, Math.PI * 2);
    x.fill();
  } else {
    x.fillStyle = accent;
    x.beginPath();
    x.ellipse(-16, -18, 16, 9, -0.3, 0, Math.PI * 2);
    x.fill();
  }
  x.restore();
  // Stroke the outline after the clipped colour patches so they never overwrite the ink border.
  rockPath(x, mulberry32(0x40cc + biome * 731 + variant * 131), R);
  x.strokeStyle = INK;
  x.lineWidth = 5.2;
  x.stroke();
  if (biome === BIOME_VALLEY) {
    x.fillStyle = '#e9d36f';
    x.strokeStyle = INK;
    x.lineWidth = 1.4;
    for (const [fx, fy] of [[-20, -20], [-10, -25], [-26, -10]] as const) {
      x.beginPath();
      x.arc(fx, fy, 2.3, 0, Math.PI * 2);
      x.fill();
      x.stroke();
    }
  }
  return c;
}

function flatPuddle(ctx: CanvasRenderingContext2D, seed: number, rx: number, ry: number): void {
  // Flat translucent blue blob: no ink rim, highlight or ripple lines.
  ctx.fillStyle = 'rgba(78, 142, 204, 0.38)';
  blobPath(ctx, mulberry32(seed), rx, ry, 11);
  ctx.fill();
  ctx.fillStyle = 'rgba(132, 190, 232, 0.24)';
  blobPath(ctx, mulberry32(seed + 5), rx * 0.72, ry * 0.68, 10);
  ctx.fill();
}

function crackedEarth(ctx: CanvasRenderingContext2D, seed: number, rx: number, ry: number): void {
  // Dry desert ground: a darker baked patch split by cracks, no water tones.
  const rand = mulberry32(seed);
  ctx.fillStyle = '#bfa05f';
  blobPath(ctx, rand, rx, ry, 10);
  ctx.fill();
  ctx.strokeStyle = '#8c703e';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  for (const [px, py, ang, len] of [[-rx * 0.42, -ry * 0.1, 0.3, rx * 0.5], [0, -ry * 0.35, 1.1, ry * 0.55], [rx * 0.18, 0.02, -0.4, rx * 0.45], [-rx * 0.05, ry * 0.28, 0.7, ry * 0.35], [rx * 0.4, -ry * 0.15, -1.0, ry * 0.4]] as const) {
    ctx.moveTo(px, py);
    ctx.lineTo(px + Math.cos(ang) * len, py + Math.sin(ang) * len);
  }
  ctx.stroke();
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(0, -ry * 0.35); ctx.lineTo(rx * 0.12, -ry * 0.1); ctx.lineTo(rx * 0.18, 0.02);
  ctx.moveTo(-rx * 0.42, -ry * 0.1); ctx.lineTo(-rx * 0.12, 0.04);
  ctx.stroke();
}

const DECOR_SIZE: [number, number][][] = [
  [[74, 44], [76, 50], [34, 38], [30, 26]], // snow: drift, ice puddle, frost tuft, snowberries
  [[60, 42], [76, 48], [46, 30], [46, 34]], // autumn: leaf pile, mud puddle, fallen leaves, mushrooms
  [[54, 40], [76, 48], [34, 38], [46, 30]], // valley: flower patch, clear puddle, grass tuft, petals
  [[82, 52], [76, 48], [42, 30], [40, 40]], // desert: sand dune, cracked earth, pebbles, dry scrub
];

export function makeDecorSprite(biome: BiomeId, kind: number, variant: number): DecorSprite {
  const [w, h] = DECOR_SIZE[biome]![kind]!;
  const { c, x } = mkCanvas(w, h);
  x.translate(w / 2, h / 2);
  const seed = 0xd00 + biome * 97 + kind * 31 + variant * 7;
  if (kind === 1) {
    if (biome === BIOME_DESERT) {
      crackedEarth(x, seed, w * 0.42, h * 0.34);
      return { c, w, h };
    }
    flatPuddle(x, seed, w * 0.43, h * 0.34);
    return { c, w, h };
  }
  if (biome === BIOME_SNOW) {
    if (kind === 0) { // snow drift
      x.fillStyle = '#eaf4f6';
      blobPath(x, mulberry32(seed), w * 0.42, h * 0.32, 8);
      x.fill();
      x.strokeStyle = INK;
      x.lineWidth = 3;
      x.stroke();
      x.fillStyle = '#ffffff';
      blobPath(x, mulberry32(seed + 5), w * 0.26, h * 0.18, 7);
      x.fill();
    } else if (kind === 2) { // frost tuft
      tuft(x, 3, 15, '#cfe9ea', 5, 2.4);
    } else { // snowberries
      x.strokeStyle = '#5b7b68';
      x.lineWidth = 2.6;
      x.beginPath();
      x.moveTo(0, h * 0.28); x.lineTo(0, -h * 0.1); x.lineTo(-w * 0.16, -h * 0.2);
      x.moveTo(0, -h * 0.04); x.lineTo(w * 0.16, -h * 0.18);
      x.stroke();
      x.fillStyle = '#d24f4f';
      x.strokeStyle = INK;
      x.lineWidth = 1.8;
      for (const [bx, by] of [[-w * 0.17, -h * 0.22], [w * 0.16, -h * 0.2], [-w * 0.02, -h * 0.26]] as const) {
        x.beginPath(); x.arc(bx, by, 4.2, 0, Math.PI * 2); x.fill(); x.stroke();
      }
      x.fillStyle = '#ffffff';
      x.beginPath(); x.ellipse(0, h * 0.25, 9, 4, 0, 0, Math.PI * 2); x.fill();
    }
  } else if (biome === BIOME_AUTUMN) {
    if (kind === 0) { // leaf pile
      const rand = mulberry32(seed);
      x.fillStyle = '#7d4b2b';
      blobPath(x, rand, w * 0.4, h * 0.3, 9);
      x.fill();
      x.strokeStyle = INK;
      x.lineWidth = 3;
      x.stroke();
      const cols = ['#d9823a', '#b9562e', '#e6ad4d', '#a8442b', '#ce6f36'];
      for (let i = 0; i < 7; i++) {
        leaf(x, (rand() - 0.5) * w * 0.52, (rand() - 0.5) * h * 0.32, 13, 6.5, rand() * Math.PI, cols[i % cols.length]!, 2);
      }
    } else if (kind === 2) { // fallen leaves
      leaf(x, -w * 0.22, -h * 0.1, 15, 7, 0.5, '#d9823a', 2);
      leaf(x, w * 0.15, -h * 0.18, 14, 7, -0.7, '#c7542e', 2);
      leaf(x, w * 0.03, h * 0.18, 13, 6, 1.2, '#e6ad4d', 2);
    } else { // mushrooms
      const shroom = (sx: number, sy: number, sc: number, cap: string): void => {
        x.fillStyle = '#f0e2c4';
        x.strokeStyle = INK;
        x.lineWidth = 2.4;
        x.beginPath(); x.roundRect(sx - 3.4 * sc, sy - 1 * sc, 6.8 * sc, 12 * sc, 2.5 * sc); x.fill(); x.stroke();
        x.fillStyle = cap;
        x.beginPath(); x.ellipse(sx, sy - 3 * sc, 12 * sc, 8.5 * sc, 0, Math.PI, Math.PI * 2); x.closePath(); x.fill(); x.stroke();
        x.fillStyle = '#fbf3dd';
        for (const [dx, dy] of [[-4, -6], [3, -8], [5, -4]] as const) {
          x.beginPath(); x.arc(sx + dx * sc, sy + dy * sc, 1.7 * sc, 0, Math.PI * 2); x.fill();
        }
      };
      shroom(-w * 0.18, h * 0.1, 1, '#c9583a');
      shroom(w * 0.18, h * 0.18, 0.72, '#d97945');
    }
  } else if (biome === BIOME_VALLEY) {
    if (kind === 0) { // flower patch
      for (const [lx, ly, a] of [[-w * 0.25, h * 0.14, 0.4], [w * 0.22, h * 0.16, -0.5], [0, h * 0.2, 0.1]] as const) {
        leaf(x, lx, ly, 17, 7, a, '#5b8a48', 2);
      }
      flower(x, -w * 0.2, -h * 0.12, 4.6, '#f2a0bd');
      flower(x, w * 0.16, -h * 0.16, 4.4, '#9ec9ea');
      flower(x, w * 0.16, h * 0.08, 4.2, '#f5e6a5');
    } else if (kind === 2) { // lush grass tuft
      tuft(x, 3, 15, '#4c6b3f', 5, 2.4);
    } else { // petals
      for (const [px, py, a, col] of [[-w * 0.24, -h * 0.14, 0.4, '#f4b1c8'], [w * 0.08, -h * 0.2, -0.3, '#fbe0e9'], [w * 0.24, h * 0.06, 0.9, '#f4b1c8'], [-w * 0.1, h * 0.18, -0.8, '#fbe0e9'], [0, -h * 0.02, 0.1, '#f4b1c8']] as const) {
        leaf(x, px, py, 10, 5, a, col, 0);
      }
      leaf(x, -w * 0.06, -h * 0.02, 16, 7, 0.3, '#6f9a57', 0);
    }
  } else { // desert
    if (kind === 0) { // sand dune
      const rand = mulberry32(seed);
      x.fillStyle = '#e7cf89';
      blobPath(x, rand, w * 0.44, h * 0.34, 9);
      x.fill();
      x.strokeStyle = '#b99b56';
      x.lineWidth = 3;
      x.stroke();
      x.strokeStyle = '#f4e3ae';
      x.lineWidth = 4;
      x.beginPath();
      x.moveTo(-w * 0.26, -h * 0.02);
      x.quadraticCurveTo(-w * 0.06, -h * 0.2, w * 0.18, -h * 0.06);
      x.moveTo(-w * 0.18, h * 0.12);
      x.quadraticCurveTo(w * 0.02, 0, w * 0.24, h * 0.12);
      x.stroke();
    } else if (kind === 2) { // pebbles
      for (const [px, py, pr, col] of [[-w * 0.22, h * 0.04, 7, '#a98e5a'], [w * 0.12, -h * 0.08, 8.5, '#c2a76f'], [w * 0.2, h * 0.14, 5.5, '#8f784b']] as const) {
        x.fillStyle = col;
        x.strokeStyle = INK;
        x.lineWidth = 2.4;
        x.beginPath();
        x.ellipse(px, py, pr, pr * 0.72, 0.3, 0, Math.PI * 2);
        x.fill();
        x.stroke();
        x.fillStyle = '#e8d39d';
        x.beginPath();
        x.ellipse(px - pr * 0.25, py - pr * 0.2, pr * 0.38, pr * 0.26, 0.3, 0, Math.PI * 2);
        x.fill();
      }
    } else { // dry scrub
      tuft(x, 4, 16, '#b9a25a', 5, 2.4);
      x.fillStyle = '#e8d79f';
      x.strokeStyle = INK;
      x.lineWidth = 1.6;
      for (const [sx, sy] of [[-9, -10], [4, -14], [11, -5]] as const) {
        x.beginPath(); x.arc(sx, sy, 2.2, 0, Math.PI * 2); x.fill(); x.stroke();
      }
    }
  }
  return { c, w, h };
}
