// Deterministic movement + collision math shared by client prediction and server simulation.

import { WORLD_H, WORLD_W } from './config';

export const TAU = Math.PI * 2;
export const WORLD_PAD = 14;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CircleObs {
  x: number;
  y: number;
  r: number;
}

export interface Vec2 {
  x: number;
  y: number;
}

export function normAngle(a: number): number {
  a %= TAU;
  if (a > Math.PI) a -= TAU;
  else if (a < -Math.PI) a += TAU;
  return a;
}

export function angleDiff(a: number, b: number): number {
  return normAngle(a - b);
}

export function angleLerp(a: number, b: number, t: number): number {
  return a + angleDiff(b, a) * t;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Quantized input vector -> normalized direction (|v| <= 1). */
export function moveVec(mxq: number, myq: number): Vec2 {
  let mx = mxq / 127;
  let my = myq / 127;
  const len = Math.hypot(mx, my);
  if (len > 1) {
    mx /= len;
    my /= len;
  }
  return { x: mx, y: my };
}

/** True if a circle at (x, y) with the given radius overlaps any rect or circle obstacle. */
export function circleBlocked(x: number, y: number, radius: number, rects: readonly Rect[], circles: readonly CircleObs[]): boolean {
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    const cx = x < r.x ? r.x : x > r.x + r.w ? r.x + r.w : x;
    const cy = y < r.y ? r.y : y > r.y + r.h ? r.y + r.h : y;
    const dx = x - cx;
    const dy = y - cy;
    if (dx * dx + dy * dy < radius * radius) return true;
  }
  for (let i = 0; i < circles.length; i++) {
    const c = circles[i];
    const dx = x - c.x;
    const dy = y - c.y;
    const min = radius + c.r;
    if (dx * dx + dy * dy < min * min) return true;
  }
  return false;
}

/**
 * Integrate one step of actor motion, resolving collisions against axis-aligned rects
 * (building walls, crates) and circle obstacles (trees, rocks, ponds), then clamp to the
 * playable world square. Shared by client prediction and the authoritative server.
 */
export function stepActor(
  px: number, py: number, vx: number, vy: number, dt: number, radius: number,
  rects: readonly Rect[], circles: readonly CircleObs[], out: Vec2,
): Vec2 {
  let nx = px + vx * dt;
  let ny = py + vy * dt;
  const r2 = radius * radius;
  for (let iter = 0; iter < 2; iter++) {
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (nx + radius < r.x || nx - radius > r.x + r.w || ny + radius < r.y || ny - radius > r.y + r.h) continue;
      const cx = nx < r.x ? r.x : nx > r.x + r.w ? r.x + r.w : nx;
      const cy = ny < r.y ? r.y : ny > r.y + r.h ? r.y + r.h : ny;
      const dx = nx - cx;
      const dy = ny - cy;
      const d2 = dx * dx + dy * dy;
      if (d2 >= r2) continue;
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        const push = (radius - d) / d;
        nx += dx * push;
        ny += dy * push;
      } else {
        // Center is inside the rect: push out through the nearest face.
        const l = nx - r.x;
        const rr = r.x + r.w - nx;
        const t = ny - r.y;
        const b = r.y + r.h - ny;
        const m = Math.min(l, rr, t, b);
        if (m === l) nx = r.x - radius;
        else if (m === rr) nx = r.x + r.w + radius;
        else if (m === t) ny = r.y - radius;
        else ny = r.y + r.h + radius;
      }
    }
    for (let i = 0; i < circles.length; i++) {
      const c = circles[i];
      const dx = nx - c.x;
      const dy = ny - c.y;
      const minD = radius + c.r;
      if (dx > minD || dx < -minD || dy > minD || dy < -minD) continue;
      const d2 = dx * dx + dy * dy;
      if (d2 >= minD * minD) continue;
      if (d2 > 1e-8) {
        const d = Math.sqrt(d2);
        const push = (minD - d) / d;
        nx += dx * push;
        ny += dy * push;
      } else {
        nx += minD;
      }
    }
    const pad = radius + WORLD_PAD;
    if (nx < pad) nx = pad;
    else if (nx > WORLD_W - pad) nx = WORLD_W - pad;
    if (ny < pad) ny = pad;
    else if (ny > WORLD_H - pad) ny = WORLD_H - pad;
  }
  out.x = nx;
  out.y = ny;
  return out;
}

/**
 * Swept circle test for a projectile moving from A to B against a circle at C with radius r.
 * Returns the first hit parameter in [0, 1], or -1 if there is no hit.
 */
export function sweepCircle(
  ax: number, ay: number, bx: number, by: number, cx: number, cy: number, r: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const fx = ax - cx;
  const fy = ay - cy;
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return 0;
  const a = dx * dx + dy * dy;
  if (a < 1e-9) return -1;
  const b = 2 * (fx * dx + fy * dy);
  const disc = b * b - 4 * a * c;
  if (disc < 0) return -1;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t >= 0 && t <= 1 ? t : -1;
}

/**
 * Swept point test for a segment A->B against an axis-aligned rect (slab method).
 * Returns the entry parameter in [0, 1], or -1 when there is no intersection.
 */
export function sweepRect(ax: number, ay: number, bx: number, by: number, r: Rect): number {
  const dx = bx - ax;
  const dy = by - ay;
  let tmin = 0;
  let tmax = 1;
  if (Math.abs(dx) < 1e-9) {
    if (ax < r.x || ax > r.x + r.w) return -1;
  } else {
    let t1 = (r.x - ax) / dx;
    let t2 = (r.x + r.w - ax) / dx;
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  if (Math.abs(dy) < 1e-9) {
    if (ay < r.y || ay > r.y + r.h) return -1;
  } else {
    let t1 = (r.y - ay) / dy;
    let t2 = (r.y + r.h - ay) / dy;
    if (t1 > t2) { const s = t1; t1 = t2; t2 = s; }
    if (t1 > tmin) tmin = t1;
    if (t2 < tmax) tmax = t2;
    if (tmin > tmax) return -1;
  }
  return tmin;
}

/** Shortest distance from point P to segment AB (line of sight checks). */
export function pointSegmentDist(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 1e-9 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = ax + dx * t;
  const qy = ay + dy * t;
  return Math.hypot(px - qx, py - qy);
}
