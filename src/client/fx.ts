// Visual effects: yellow bullet tracers, particles, floating text.
// Bullets live on the server render timeline (the same clock remote actors are drawn on), so what
// you see hit or miss lines up with the server's own hit tests.

import { GUNS } from '../shared/config';
import { bulletReachTime } from '../shared/interp';
import { uqAng } from '../shared/protocol';
import { gunMuzzleDist, gunMuzzleLead, gunShotStyle } from './guns';

export interface BulletVis {
  id: number; // server projectile id (sh event i + pellet index)
  x: number;
  y: number;
  dx: number;
  dy: number;
  speed: number;
  t0: number; // render-timeline ms when the bullet is at (x, y)
  dieAt: number; // render-timeline ms when it expires at max range
  skip: number; // px the tracer flies (hidden) before it clears the drawn gun muzzle
  color: string;
  trail: number;
  width: number;
}

export interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  color: string;
  kind: number; // 0 dot, 1 square chip, 2 ring, 3 flash, 4 streak
  rot: number;
  vr: number;
  drag: number;
}

export interface Floater {
  x: number;
  y: number;
  text: string;
  color: string;
  age: number;
  life: number;
  size: number;
}

export interface ShotEvent {
  i: number;
  o: number;
  w: number;
  x: number;
  y: number;
  a: number[];
  q: number;
}

// Bullets are flat pills: solid yellow fill, orange outline. Their size comes from the gun stats:
// thickness from damage-per-range (high damage + short range = fat pill, low damage + long range =
// thin pill; shotgun pellets count together) and length from muzzle speed (faster = longer pill).
export const BULLET_FILL = '#ffd83a';
export const BULLET_OUTLINE = '#ff8a1f';
/** Pill size for a gun: `half` = half-thickness (px), `len` = capsule length (px). */
export function gunBulletDims(gunId: number): { len: number; half: number } {
  const g = GUNS[gunId] ?? GUNS[4]!;
  // Count pellets by sqrt so a multi-pellet volley fans out as readable pills, not one slab.
  const density = (g.dmg * Math.sqrt(g.pellets)) / g.range;
  const half = Math.min(6.8, Math.max(3.8, 2.8 + 16 * Math.pow(density, 0.68)));
  const len = 14 + g.speed * 0.0095;
  return { len, half };
}

export function hexToRgba(hex: string, a: number): string {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

// Cached particle/bullet bitmaps now live in the PixiJS renderer; Fx owns only simulation state.

interface ScheduledFx { at: number; fn: () => void }

export class Fx {
  bullets = new Map<number, BulletVis>();
  private scheduled: ScheduledFx[] = [];
  private ready: ScheduledFx[] = [];
  private bulletPool: BulletVis[] = [];
  private particlePool: Particle[] = [];
  particles: Particle[] = [];
  floaters: Floater[] = [];
  hitFlashes = new Map<number, number>();
  remoteSwings = new Map<number, number>();
  remoteSwingRight = new Map<number, boolean>(); // hand used by each remote actor's latest swing
  private remoteNextRight = new Map<number, boolean>();
  private localShots = new Map<number, number[]>(); // command seq -> temporary tracer bullet ids
  private nextTempBullet = -1;
  shake = 0;

  clear(): void {
    this.bullets.clear();
    this.bulletPool.length = 0;
    this.scheduled.length = 0;
    this.ready.length = 0;
    this.particles.length = 0;
    this.particlePool.length = 0;
    this.floaters.length = 0;
    this.hitFlashes.clear();
    this.remoteSwings.clear();
    this.remoteSwingRight.clear();
    this.remoteNextRight.clear();
    this.localShots.clear();
    this.nextTempBullet = -1;
    this.shake = 0;
  }

  /** Restart remote punch alternation at the right hand (new match / reconnect). */
  resetPunchHands(): void {
    this.remoteSwingRight.clear();
    this.remoteNextRight.clear();
  }

  /** Run `fn` once when the render clock (server timeline ms) reaches `at`. */
  scheduleAt(at: number, fn: () => void): void {
    this.scheduled.push({ at, fn });
    if (this.scheduled.length > 256) this.scheduled.splice(0, 64);
  }

  /** Remember when (render-timeline ms) a remote actor threw a fist swing and which hand. */
  onSwing(actorId: number, at: number): void {
    const right = this.remoteNextRight.get(actorId) ?? true; // every actor starts with the right hand
    this.remoteNextRight.set(actorId, !right);
    this.remoteSwingRight.set(actorId, right);
    this.remoteSwings.set(actorId, at);
    if (this.remoteSwings.size > 80) {
      const cutoff = at - 500;
      for (const [id, t] of this.remoteSwings) {
        if (t < cutoff) {
          this.remoteSwings.delete(id);
          this.remoteSwingRight.delete(id);
          this.remoteNextRight.delete(id);
        }
      }
    }
  }

  private makeBullet(id: number, gunId: number, x: number, y: number, ang: number, t0: number): BulletVis {
    const def = GUNS[gunId] ?? GUNS[1]!;
    const dims = gunBulletDims(gunId);
    const speed = def.speed;
    const b = this.bulletPool.pop();
    if (b) {
      b.id = id; b.x = x; b.y = y; b.dx = Math.cos(ang); b.dy = Math.sin(ang); b.speed = speed;
      b.skip = gunMuzzleLead(gunId); b.t0 = t0; b.dieAt = t0 + (def.range / speed) * 1000;
      b.color = BULLET_FILL; b.trail = dims.len; b.width = dims.half;
      return b;
    }
    return {
      id, x, y, dx: Math.cos(ang), dy: Math.sin(ang), speed, skip: gunMuzzleLead(gunId),
      t0, dieAt: t0 + (def.range / speed) * 1000, color: BULLET_FILL, trail: dims.len, width: dims.half,
    };
  }

  private dropBullet(id: number, b: BulletVis): void {
    if (this.bullets.get(id) !== b) return;
    this.bullets.delete(id);
    if (this.bulletPool.length < 64) this.bulletPool.push(b);
  }

  /** Own click: instant muzzle flash + kick + local tracers on the render timeline. */
  localShot(gunId: number, x: number, y: number, ang: number, seq: number, renderMs: number): void {
    const def = GUNS[gunId];
    if (!def) return;
    this.muzzle(x, y, ang, gunId);
    this.shake = Math.max(this.shake, gunShotStyle(gunId).kick * 1.4);
    const n = Math.max(1, def.pellets);
    const ids: number[] = [];
    for (let k = 0; k < n; k++) {
      // Single-pellet shots follow the crosshair exactly; shotgun pellets fan visibly.
      const pa = n > 1 ? ang + (Math.random() * 2 - 1) * def.spread : ang;
      const id = this.nextTempBullet--;
      this.bullets.set(id, this.makeBullet(id, gunId, x, y, pa, renderMs));
      ids.push(id);
    }
    this.localShots.set(seq, ids);
    if (this.localShots.size > 32) {
      const oldest = this.localShots.keys().next().value;
      if (oldest !== undefined) this.localShots.delete(oldest);
    }
  }

  /** Bind an authoritative own-shot echo to the already-drawn local tracer (returns false if none). */
  adoptLocalShot(seq: number, ev: ShotEvent): boolean {
    const ids = this.localShots.get(seq);
    if (!ids) return false;
    this.localShots.delete(seq);
    const n = Math.min(ids.length, ev.a.length);
    for (let k = 0; k < n; k++) {
      const tempId = ids[k]!;
      const b = this.bullets.get(tempId);
      if (!b) continue;
      this.bullets.delete(tempId);
      const serverId = ev.i + k;
      if (!this.bullets.has(serverId)) {
        b.id = serverId;
        this.bullets.set(serverId, b);
      }
    }
    return true;
  }

  /** Drop a rejected local prediction's temporary tracers (ack arrived without a `sh` echo). */
  cancelLocalShot(seq: number): void {
    const ids = this.localShots.get(seq);
    if (!ids) return;
    this.localShots.delete(seq);
    for (const id of ids) this.bullets.delete(id);
  }

  /**
   * Server shoot event: spawn every pellet on the server render timeline at the authoritative
   * spawn point and angle. `t0` is one tick before the event's tick, so the tick of travel the
   * server already simulated lines up with that tick's snapshot.
   */
  onServerShot(ev: ShotEvent, myId: number, t0: number): void {
    if (!GUNS[ev.w]) return;
    for (let k = 0; k < ev.a.length; k++) {
      const id = ev.i + k;
      if (!this.bullets.has(id)) this.bullets.set(id, this.makeBullet(id, ev.w, ev.x, ev.y, uqAng(ev.a[k]), t0));
    }
    if (ev.o !== myId) {
      const flashAng = uqAng(ev.a[0] ?? 0);
      const md = gunMuzzleDist(ev.w);
      this.scheduleAt(t0, () => this.muzzle(ev.x + Math.cos(flashAng) * md, ev.y + Math.sin(flashAng) * md, flashAng, ev.w));
    }
  }

  /** Authoritative impact/expiry: keep the tracer flying until the render clock reaches the hit. */
  onProjectileGone(serverId: number, impactX: number, impactY: number, renderNow: number): void {
    const b = this.bullets.get(serverId);
    if (!b) return;
    const tHit = bulletReachTime(b.t0, b.x, b.y, b.speed, impactX, impactY, b.dieAt);
    const fire = (): void => {
      if (this.bullets.get(serverId) !== b) return;
      this.dropBullet(serverId, b);
      this.impact(impactX, impactY, b.color);
    };
    if (renderNow >= tHit) fire();
    else this.scheduleAt(tHit, fire);
  }

  bulletPos(b: BulletVis, renderMs: number): { x: number; y: number } {
    const t = Math.max(0, Math.min(renderMs - b.t0, b.dieAt - b.t0)) / 1000;
    return { x: b.x + b.dx * b.speed * t, y: b.y + b.dy * b.speed * t };
  }

  // ---------- Spawners ----------

  addParticle(x: number, y: number, vx: number, vy: number, life: number, size: number, color: string, kind: number, rot = 0, vr = 0, drag = 2.5): void {
    if (this.particles.length > 420) {
      for (let i = 0; i < 40 && this.particles.length > 0; i++) {
        const old = this.particles.shift();
        if (old) this.particlePool.push(old);
      }
    }
    const p = this.particlePool.pop();
    if (p) {
      p.x = x; p.y = y; p.vx = vx; p.vy = vy; p.age = 0; p.life = life; p.size = size;
      p.color = color; p.kind = kind; p.rot = rot; p.vr = vr; p.drag = drag;
      this.particles.push(p);
      return;
    }
    this.particles.push({ x, y, vx, vy, age: 0, life, size, color, kind, rot, vr, drag });
  }

  muzzle(x: number, y: number, ang: number, gunId: number): void {
    const st = gunShotStyle(gunId);
    const def = GUNS[gunId];
    const mx = x + Math.cos(ang) * 4;
    const my = y + Math.sin(ang) * 4;
    const flashSize = def ? 8 + 0.13 * def.dmg + (def.pellets > 1 ? 6 : 0) : 12;
    this.addParticle(mx, my, Math.cos(ang) * 40, Math.sin(ang) * 40, 0.06, flashSize, st.flash, 3, 0, 0, 1);
    for (let i = 0; i < 2; i++) {
      const a = ang + (Math.random() - 0.5) * 0.7;
      const sp = 90 + Math.random() * 120;
      this.addParticle(mx, my, Math.cos(a) * sp, Math.sin(a) * sp, 0.12 + Math.random() * 0.08, 2, BULLET_FILL, 4, a, 0, 4);
    }
  }

  impact(x: number, y: number, color: string): void {
    for (let i = 0; i < 4; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 40 + Math.random() * 110;
      this.addParticle(x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.16 + Math.random() * 0.16, 2.2 + Math.random() * 1.6, color, 4, a, 0, 5);
    }
    this.addParticle(x, y, 0, 0, 0.2, 3, 'rgba(255, 242, 170, 0.7)', 2, 0, 0, 1);
  }

  hitSpark(x: number, y: number, color: string): void {
    for (let i = 0; i < 3; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 50 + Math.random() * 90;
      this.addParticle(x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.2, 3, color, 0, 0, 0, 5);
    }
  }

  chipBurst(x: number, y: number, color: string, count = 5, power = 90): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = power * (0.4 + Math.random() * 0.8);
      this.addParticle(x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.3 + Math.random() * 0.25, 2.4 + Math.random() * 2.4, color, 1, Math.random() * 6, (Math.random() - 0.5) * 12, 4);
    }
  }

  dustPuff(x: number, y: number, color = 'rgba(240,230,200,0.7)', count = 4): void {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 20 + Math.random() * 45;
      this.addParticle(x, y, Math.cos(a) * sp, Math.sin(a) * sp, 0.28 + Math.random() * 0.2, 3 + Math.random() * 3, color, 0, 0, 0, 4);
    }
  }

  ring(x: number, y: number, color: string, size = 16, life = 0.3): void {
    this.addParticle(x, y, 0, 0, life, size, color, 2, 0, 0, 1);
  }

  floatText(text: string, x: number, y: number, color = '#fffdf4', size = 16, life = 0.85): void {
    if (this.floaters.length > 40) this.floaters.shift();
    this.floaters.push({ x: x + (Math.random() - 0.5) * 12, y, text, color, age: 0, life, size });
  }

  /** Mark an actor as hit at render-timeline ms `at` (flashes when the render clock gets there). */
  hitFlash(id: number, at: number): void {
    this.hitFlashes.set(id, at);
    if (this.hitFlashes.size > 80) {
      const cutoff = at - 500;
      for (const [k, t] of this.hitFlashes) if (t < cutoff) this.hitFlashes.delete(k);
    }
  }

  // ---------- Update ----------

  private flushScheduled(renderNow: number): void {
    const scheduled = this.scheduled;
    if (scheduled.length === 0) return;
    let due = false;
    for (let i = 0; i < scheduled.length; i++) {
      if (scheduled[i]!.at <= renderNow) { due = true; break; }
    }
    if (!due) return;
    const ready = this.ready;
    ready.length = 0;
    let n = scheduled.length;
    for (let i = 0; i < n;) {
      const s = scheduled[i]!;
      if (s.at <= renderNow) {
        ready.push(s);
        scheduled[i] = scheduled[--n]!;
      } else {
        i++;
      }
    }
    scheduled.length = n;
    ready.sort((a, b) => a.at - b.at);
    for (let i = 0; i < ready.length; i++) ready[i]!.fn();
    ready.length = 0;
  }

  update(dt: number, renderNow: number): void {
    this.flushScheduled(renderNow);
    // Expire bullets that reached max range without a px event (on the render timeline).
    for (const b of this.bullets.values()) {
      if (renderNow >= b.dieAt) {
        const t = Math.max(0, b.dieAt - b.t0) / 1000;
        const x = b.x + b.dx * b.speed * t;
        const y = b.y + b.dy * b.speed * t;
        this.dropBullet(b.id, b);
        this.dustPuff(x, y, hexToRgba(b.color, 0.6), 2);
      }
    }
    // Particles: pooled slots, swap-remove without splice shifting.
    const particles = this.particles;
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i]!;
      p.age += dt;
      if (p.age >= p.life) {
        particles[i] = particles[particles.length - 1]!;
        particles.pop();
        if (this.particlePool.length < 512) this.particlePool.push(p);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.rot += p.vr * dt;
      const k = Math.exp(-p.drag * dt);
      p.vx *= k;
      p.vy *= k;
    }
    const floaters = this.floaters;
    for (let i = floaters.length - 1; i >= 0; i--) {
      const f = floaters[i]!;
      f.age += dt;
      if (f.age >= f.life) {
        floaters[i] = floaters[floaters.length - 1]!;
        floaters.pop();
      }
    }
    this.shake = Math.max(0, this.shake - dt * 22);
  }
}
