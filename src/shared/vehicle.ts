// Deterministic top-down vehicle physics shared by the authoritative server and client prediction.

import { VEHICLES } from './config';
import { clamp, normAngle, stepActor, sweepRect, type CircleObs, type Rect, type Vec2 } from './physics';

export interface VehicleKinematics {
  x: number;
  y: number;
  ang: number;
  speed: number;
}

/**
 * Advance one simulation step of a bike / jeep. `throttle` > 0 accelerates forward, < 0 brakes
 * then reverses; `steer` > 0 turns right. Mutates `v` in place (x, y, ang, speed).
 */
export function stepVehicle(
  v: VehicleKinematics, throttleIn: number, steerIn: number, dt: number, type: number,
  rects: readonly Rect[], circles: readonly CircleObs[], out: Vec2,
): void {
  const st = VEHICLES[type] ?? VEHICLES[0];
  const thr = clamp(throttleIn, -1, 1);
  if (thr > 0.05) {
    v.speed = Math.min(st.maxSpeed, v.speed + (v.speed < 0 ? st.brake : st.accel) * thr * dt);
  } else if (thr < -0.05) {
    v.speed = Math.max(-st.maxSpeed * 0.42, v.speed - (v.speed > 0 ? st.brake : st.accel) * (-thr) * dt);
  } else {
    v.speed *= Math.exp(-st.drag * 0.55 * dt);
  }
  if (Math.abs(v.speed) < 4) v.speed = 0;
  const steer = clamp(steerIn, -1, 1);
  const turnScale = Math.min(1, Math.abs(v.speed) / 150) + (v.speed !== 0 ? 0.12 : 0);
  v.ang = normAngle(v.ang + steer * st.turn * (v.speed < 0 ? -1 : 1) * turnScale * dt);
  const px = v.x;
  const py = v.y;
  stepActor(px, py, Math.cos(v.ang) * v.speed, Math.sin(v.ang) * v.speed, dt, st.radius, rects, circles, out);
  const expected = Math.abs(v.speed) * dt;
  const moved = Math.hypot(out.x - px, out.y - py);
  if (expected > 0.5 && moved < expected * 0.55) v.speed *= 0.72; // bumped a wall / tree
  v.x = out.x;
  v.y = out.y;
}

/**
 * Oriented-box hitbox contact between a vehicle and a world point (px, py). `dist` is the distance
 * from the point to the vehicle's rectangle (0 when inside); (nx, ny) is the outward contact normal
 * in world space (for a point inside the box, the shallowest-axis push-out direction).
 */
export function vehicleBoxContact(
  type: number, v: { x: number; y: number; ang: number }, px: number, py: number,
): { dist: number; nx: number; ny: number } {
  const st = VEHICLES[type] ?? VEHICLES[0];
  const c = Math.cos(v.ang);
  const s = Math.sin(v.ang);
  const dx = px - v.x;
  const dy = py - v.y;
  const lx = dx * c + dy * s; // forward along the heading
  const ly = -dx * s + dy * c; // right of the heading
  const cx = clamp(lx, -st.halfL, st.halfL);
  const cy = clamp(ly, -st.halfW, st.halfW);
  let nlx = lx - cx;
  let nly = ly - cy;
  let dist = Math.hypot(nlx, nly);
  if (dist < 1e-6) {
    const penX = st.halfL - Math.abs(lx);
    const penY = st.halfW - Math.abs(ly);
    if (penX <= penY) { nlx = lx >= 0 ? 1 : -1; nly = 0; } else { nlx = 0; nly = ly >= 0 ? 1 : -1; }
    dist = 0;
  } else {
    nlx /= dist;
    nly /= dist;
  }
  return { dist, nx: nlx * c - nly * s, ny: nlx * s + nly * c };
}

/** Distance from a world point to a vehicle's oriented hitbox (0 when inside). */
export function vehicleBoxDist(type: number, v: { x: number; y: number; ang: number }, px: number, py: number): number {
  return vehicleBoxContact(type, v, px, py).dist;
}

/** Swept segment (ax,ay)->(bx,by) against a vehicle's oriented hitbox; returns t in [0,1] or -1. */
export function sweepVehicleBox(
  type: number, v: { x: number; y: number; ang: number }, ax: number, ay: number, bx: number, by: number,
): number {
  const st = VEHICLES[type] ?? VEHICLES[0];
  const c = Math.cos(v.ang);
  const s = Math.sin(v.ang);
  const dax = ax - v.x;
  const day = ay - v.y;
  const dbx = bx - v.x;
  const dby = by - v.y;
  return sweepRect(
    dax * c + day * s, -dax * s + day * c,
    dbx * c + dby * s, -dbx * s + dby * c,
    { x: -st.halfL, y: -st.halfW, w: st.halfL * 2, h: st.halfW * 2 },
  );
}

/** Outward push needed to keep a circle (player) out of a vehicle's oriented box. */
export function pushCircleOutOfVehicleBox(
  type: number, v: { x: number; y: number; ang: number }, px: number, py: number, radius: number,
): { nx: number; ny: number; overlap: number } {
  const st = VEHICLES[type] ?? VEHICLES[0];
  const c = Math.cos(v.ang);
  const s = Math.sin(v.ang);
  const dx = px - v.x;
  const dy = py - v.y;
  const lx = dx * c + dy * s;
  const ly = -dx * s + dy * c;
  const qx = clamp(lx, -st.halfL, st.halfL);
  const qy = clamp(ly, -st.halfW, st.halfW);
  let nlx = lx - qx;
  let nly = ly - qy;
  const dist = Math.hypot(nlx, nly);
  if (dist >= radius) return { nx: 0, ny: 0, overlap: 0 };
  let overlap: number;
  if (dist > 1e-6) {
    nlx /= dist;
    nly /= dist;
    overlap = radius - dist;
  } else {
    const penX = st.halfL - Math.abs(lx);
    const penY = st.halfW - Math.abs(ly);
    if (penX <= penY) { nlx = lx >= 0 ? 1 : -1; nly = 0; overlap = penX + radius; }
    else { nlx = 0; nly = ly >= 0 ? 1 : -1; overlap = penY + radius; }
  }
  return { nx: nlx * c - nly * s, ny: nlx * s + nly * c, overlap };
}

/** Minimum translation vector between two overlapping vehicle oriented boxes (normal A -> B). */
export function vehicleBoxesOverlap(
  typeA: number, a: { x: number; y: number; ang: number },
  typeB: number, b: { x: number; y: number; ang: number },
): { nx: number; ny: number; overlap: number } | null {
  const sa = VEHICLES[typeA] ?? VEHICLES[0];
  const sb = VEHICLES[typeB] ?? VEHICLES[0];
  const ca = Math.cos(a.ang), sna = Math.sin(a.ang);
  const cb = Math.cos(b.ang), snb = Math.sin(b.ang);
  const axes: [number, number][] = [
    [ca, sna], [-sna, ca],
    [cb, snb], [-snb, cb],
  ];
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  let best = Infinity;
  let bnx = 0;
  let bny = 0;
  for (const [ux, uy] of axes) {
    const ra = Math.abs(ux * ca + uy * sna) * sa.halfL + Math.abs(-ux * sna + uy * ca) * sa.halfW;
    const rb = Math.abs(ux * cb + uy * snb) * sb.halfL + Math.abs(-ux * snb + uy * cb) * sb.halfW;
    const d = dx * ux + dy * uy;
    const overlap = ra + rb - Math.abs(d);
    if (overlap <= 0) return null;
    if (overlap < best) {
      best = overlap;
      const sign = d >= 0 ? 1 : -1;
      bnx = ux * sign;
      bny = uy * sign;
    }
  }
  return { nx: bnx, ny: bny, overlap: best };
}
