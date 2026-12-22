// Bot AI: perception, combat positioning, looting, healing, zone rotation and late-game hunting.

import {
  AMMO_CAP, ARMOR_DEFS, BASE_SPEED, BOT_TUNING, FISTS, GUNS, GUN_COUNT, GUN_SLOTS_DEFAULT, GUN_SLOTS_MAX, LOOT, MAX_ARMOR,
  PLAYER_R, SPRINT_MUL, ST_ACTIVE, TICK_MS, WORLD_H, WORLD_W, footSpeedMul, healLocksActions, stepStamina, type AmmoKey,
} from '../shared/config';
import { clamp, stepActor } from '../shared/physics';
import type { GameMap } from '../shared/mapgen';
import type { WalkGrid } from './path';
import { BM_FIGHT, BM_IDLE, BM_LOOT, BM_ROAM, type Actor, type BotBrain, type Loot, type ZoneView } from './types';

function ammoKey(kind: number): AmmoKey {
  return kind === LOOT.AMMO_LIGHT ? 'light' : kind === LOOT.AMMO_HEAVY ? 'heavy' : 'shells';
}

export function gunTier(id: number): number {
  return GUNS[id]?.tier ?? 0;
}

function randRange(lo: number, hi: number): number {
  return lo + Math.random() * (hi - lo);
}

export function newBotBrain(time: number): BotBrain {
  return {
    mode: BM_IDLE, thinkAt: time + 200 + Math.random() * 400, targetLoot: 0, goalX: 0, goalY: 0, goalUntil: 0,
    hasGoal: false, path: [], pathIdx: 0, pathAt: 0, enemyId: 0, reactAt: 0, aimErr: 0, strafe: 1, strafeAt: 0,
    wantMoveX: 0, wantMoveY: 0, sprint: false, wantFire: false, lastX: 0, lastY: 0, stuckAt: 0, sideUntil: 0, sideX: 0, sideY: 0,
    burstUntil: 0, pauseUntil: 0, lastEnemyAt: -1e9, hitById: 0, hitAt: -1e9, trackId: 0, trackT: [], trackX: [], trackY: [],
  };
}

export interface BotWorld {
  readonly actors: Map<number, Actor>;
  readonly loot: Map<number, Loot>;
  readonly map: GameMap;
  readonly walk: WalkGrid;
  readonly time: number;
  readonly matchStartedAt: number;
  readonly zoneView: ZoneView;
  countAlive(): number;
  getReserve(a: Actor, ammo: AmmoKey): number;
  areTeammates(a: Actor | null | undefined, b: Actor | null | undefined): boolean;
  losClear(ax: number, ay: number, bx: number, by: number): boolean;
  slowMul(a: Actor): number;
  performAttack(a: Actor, ang: number, seq: number, t: number): void;
  tryHeal(a: Actor, item: number): void;
  startReload(a: Actor): void;
  pickupWeapon(a: Actor, l: Loot, human: boolean): void;
  cancelHeal(a: Actor, includeRegen?: boolean): void;
  cancelReload(a: Actor): void;
  decayKnockback(a: Actor, dt: number): void;
  recordError(kind: 'bot_error', err: unknown): void;
}

export class BotAI {
  private tmp = { x: 0, y: 0 };

  constructor(private w: BotWorld) {}

  tickBots(): void {
    for (const a of this.w.actors.values()) {
      if (!a.brain || a.state !== ST_ACTIVE) continue;
      try {
        this.tickBot(a, a.brain);
      } catch (err) {
        // One bot's bad decision must never stall the room tick (which would also skip
        // world updates and snapshots for every human in the match).
        const b = a.brain;
        b.path = [];
        b.pathIdx = 0;
        b.hasGoal = false;
        b.mode = BM_IDLE;
        b.thinkAt = this.w.time + 600;
        b.wantMoveX = 0;
        b.wantMoveY = 0;
        b.wantFire = false;
        this.w.recordError('bot_error', err);
      }
    }
  }

  botBestSlot(a: Actor): number {
    let best = 0;
    let bestScore = 0;
    const maxSlots = a.hasBag ? GUN_SLOTS_MAX : GUN_SLOTS_DEFAULT;
    for (let s = 1; s <= maxSlots; s++) {
      const g = a.guns[s - 1];
      if (!g) continue;
      const def = GUNS[g];
      if (!def) continue;
      if (a.mags[s - 1] <= 0 && this.w.getReserve(a, def.ammo) <= 0) continue;
      const score = gunTier(g) - (a.mags[s - 1] <= 0 ? 0.4 : 0);
      if (score > bestScore) { bestScore = score; best = s; }
    }
    return best;
  }

  tickBot(a: Actor, b: BotBrain): void {
    const dt = TICK_MS / 1000;
    if (healLocksActions(a.healType)) {
      // Don't stand still through a cast while an enemy walks up: abort and react instead.
      let threat = false;
      for (const q of this.w.actors.values()) {
        if (q.id === a.id || q.state !== ST_ACTIVE || q.invulnerable) continue;
        const dx = q.x - a.x;
        const dy = q.y - a.y;
        if (dx * dx + dy * dy > 220 * 220) continue;
        if (this.w.losClear(a.x, a.y, q.x, q.y)) { threat = true; break; }
      }
      if (threat) {
        this.w.cancelHeal(a);
        b.thinkAt = this.w.time;
      } else {
        this.botMove(a, 0, 0, false, dt);
        return;
      }
    }
    if (this.w.time >= b.thinkAt) {
      b.thinkAt = this.w.time + 150 + Math.random() * 110;
      this.botThink(a, b);
    }

    // Recompute aim toward the tracked enemy every tick. Lead the target using its net
    // displacement over a ~280 ms window (consistent movement is led; flicking back and forth
    // averages out instead of dragging the aim around), scaled by distance / bullet speed.
    if (b.mode === BM_FIGHT && b.enemyId) {
      const e = this.w.actors.get(b.enemyId);
      if (e && e.state === ST_ACTIVE && !e.invulnerable) {
        const dist = Math.hypot(e.x - a.x, e.y - a.y);
        if (b.trackId !== e.id) {
          b.trackId = e.id;
          b.trackT.length = 0; b.trackX.length = 0; b.trackY.length = 0;
        }
        b.trackT.push(this.w.time); b.trackX.push(e.x); b.trackY.push(e.y);
        while (b.trackT.length > 1 && this.w.time - b.trackT[0] > BOT_TUNING.leadWindowMs) {
          b.trackT.shift(); b.trackX.shift(); b.trackY.shift();
        }
        let leadX = 0;
        let leadY = 0;
        const n = b.trackT.length;
        if (n >= 2) {
          const span = (b.trackT[n - 1] - b.trackT[0]) / 1000;
          if (span > 0.06) {
            let vx = (b.trackX[n - 1] - b.trackX[0]) / span;
            let vy = (b.trackY[n - 1] - b.trackY[0]) / span;
            const vmax = BASE_SPEED * SPRINT_MUL * 1.12;
            const vm = Math.hypot(vx, vy);
            if (vm > vmax) { vx *= vmax / vm; vy *= vmax / vm; }
            const gunId = a.slot > 0 ? a.guns[a.slot - 1] : 0;
            const gun = gunId ? GUNS[gunId] : null;
            const fly = gun ? dist / gun.speed : 0;
            leadX = vx * fly;
            leadY = vy * fly;
          }
        }
        a.dir = Math.atan2(e.y + leadY - a.y, e.x + leadX - a.x) + b.aimErr * (1 + dist / 1600);
        if (b.wantFire) {
          // Short bursts with a quick breather: bots keep pressure on and shoot far more often.
          if (this.w.time >= b.burstUntil && this.w.time >= b.pauseUntil) {
            b.burstUntil = this.w.time + randRange(BOT_TUNING.burstMinMs, BOT_TUNING.burstMaxMs);
            b.pauseUntil = b.burstUntil + randRange(BOT_TUNING.pauseMinMs, BOT_TUNING.pauseMaxMs);
          }
          if (this.w.time < b.burstUntil) this.w.performAttack(a, a.dir, 0, this.w.time / 1000);
        }
      } else {
        // Target died or became invulnerable: drop the fight instead of aiming/firing at it.
        b.enemyId = 0;
        b.trackId = 0;
        b.trackT.length = 0; b.trackX.length = 0; b.trackY.length = 0;
        b.wantFire = false;
        b.wantMoveX = 0;
        b.wantMoveY = 0;
        b.sprint = false;
        if (b.mode === BM_FIGHT) { b.mode = BM_IDLE; b.hasGoal = false; b.path = []; }
      }
    }

    // Movement
    let mx = b.wantMoveX;
    let my = b.wantMoveY;
    if (b.mode !== BM_FIGHT && b.sideUntil > this.w.time) {
      mx = b.sideX;
      my = b.sideY;
    }
    if (mx !== 0 || my !== 0) {
      const len = Math.hypot(mx, my);
      if (len > 1) { mx /= len; my /= len; }
      if (b.mode !== BM_FIGHT) a.dir = Math.atan2(my, mx);
      b.lastX = a.x;
      b.lastY = a.y;
    }
    this.botMove(a, mx, my, b.sprint, dt);

    // Stuck detection for path followers.
    if (b.mode !== BM_FIGHT && (b.wantMoveX !== 0 || b.wantMoveY !== 0)) {
      if (this.w.time >= b.stuckAt) {
        const moved = Math.hypot(a.x - b.lastX, a.y - b.lastY);
        if (moved < 5) {
          b.path = [];
          b.pathIdx = 0;
          b.hasGoal = false;
          b.sideUntil = this.w.time + 420;
          const side = Math.random() < 0.5 ? 1 : -1;
          const ang = Math.random() * Math.PI * 2;
          b.sideX = Math.cos(ang + side);
          b.sideY = Math.sin(ang + side);
        }
        b.stuckAt = this.w.time + 700;
        b.lastX = a.x;
        b.lastY = a.y;
      }
    }
  }

  botMove(a: Actor, mx: number, my: number, sprint: boolean, dt: number): void {
    const gunMul = a.slot > 0 && a.guns[a.slot - 1] ? GUNS[a.guns[a.slot - 1]]!.speedMul : 1;
    const stam = stepStamina(a.stamina, a.exhausted, sprint && (mx !== 0 || my !== 0), dt);
    a.stamina = stam.stamina;
    a.exhausted = stam.exhausted;
    const speed = BASE_SPEED * footSpeedMul(gunMul, stam.sprinting, healLocksActions(a.healType), a.armor) * this.w.slowMul(a);
    const out = stepActor(
      a.x, a.y, mx * speed + a.kx, my * speed + a.ky, dt, PLAYER_R,
      this.w.map.rects, this.w.map.solidCircles, this.tmp,
    );
    a.x = out.x;
    a.y = out.y;
    this.w.decayKnockback(a, dt);
  }

  botThink(a: Actor, b: BotBrain): void {
    // --- Pick the best usable gun
    const bestSlot = this.botBestSlot(a);
    if (a.reloadUntil <= 0) {
      if (bestSlot !== a.slot) {
        const curScore = a.slot > 0 && a.guns[a.slot - 1] ? gunTier(a.guns[a.slot - 1]) : 0;
        const bestScore = bestSlot > 0 ? gunTier(a.guns[bestSlot - 1]) : 0;
        const curUsable = a.slot > 0 && a.guns[a.slot - 1] > 0 &&
          (a.mags[a.slot - 1] > 0 || this.w.getReserve(a, GUNS[a.guns[a.slot - 1]]!.ammo) > 0);
        if (!curUsable || bestScore > curScore + 0.7) {
          a.slot = bestSlot;
          this.w.cancelReload(a);
        }
      }
    }

    // --- Look for enemies in sight. Aggressive bots favour weaker targets (lower HP + armor
    // and weaker guns), so a wounded or poorly armed enemy gets chased down even if slightly
    // further away than the nearest healthy one. Armed bots see further (up to the held gun's
    // range); a bot that was just shot remembers its attacker even outside normal sight radius.
    const selfGunId = a.slot > 0 ? a.guns[a.slot - 1] : 0;
    const selfGun = selfGunId ? GUNS[selfGunId] : null;
    const selfPower = selfGunId ? gunTier(selfGunId) : 0;
    const ammoOk = !!selfGun && (a.mags[a.slot - 1] > 0 || this.w.getReserve(a, selfGun.ammo) > 0);
    const armed = !!selfGun && ammoOk;
    const searchR = armed
      ? Math.max(BOT_TUNING.viewR, Math.min(BOT_TUNING.armedViewR, selfGun.range))
      : BOT_TUNING.viewR;
    const hitSource = b.hitById !== 0 ? this.w.actors.get(b.hitById) : undefined;
    const recentAttacker = hitSource && hitSource.state === ST_ACTIVE && !hitSource.invulnerable ? hitSource : undefined;
    const recentlyHit = !!recentAttacker && this.w.time - b.hitAt < BOT_TUNING.hitMemoryMs;
    const myPower = a.hp + a.armor * 0.4;
    let enemy: Actor | null = null;
    let bestScore = Infinity;
    let bestD2 = 0;
    for (const q of this.w.actors.values()) {
      if (q.id === a.id || q.state !== ST_ACTIVE || q.invulnerable) continue;
      if (this.w.areTeammates(a, q)) continue;
      const dx = q.x - a.x;
      const dy = q.y - a.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > searchR * searchR && q.id !== recentAttacker?.id) continue;
      if (!this.w.losClear(a.x, a.y, q.x, q.y)) continue;
      const qPower = q.hp + q.armor * 0.4;
      const qGunId = q.slot > 0 ? q.guns[q.slot - 1] : 0;
      const weakness = myPower - qPower;
      const powerEdge = selfPower - (qGunId ? gunTier(qGunId) : 0);
      const score = d2 / (1 + Math.max(0, weakness) / 55 + Math.max(0, powerEdge) * 0.18);
      if (score < bestScore) { bestScore = score; bestD2 = d2; enemy = q; }
    }
    if (enemy) b.lastEnemyAt = this.w.time;
    if (enemy) {
      const ed = Math.sqrt(bestD2);
      const lootFirst = this.w.time - this.w.matchStartedAt < BOT_TUNING.lootTruceMs;
      const enemyPower = enemy.hp + enemy.armor * 0.4;
      // Unarmed / empty-gun bots keep looting unless someone is close or they just got shot.
      if (!armed && !(ed <= 110 || recentlyHit)) enemy = null;
      else if (armed && lootFirst && ed > 150 && !recentlyHit) enemy = null;
      else if (a.hp < 40 && ed > 130 && myPower < enemyPower + 25 && !recentlyHit) enemy = null; // wounded and not stronger: break off
      else if (ed > searchR + 25 && !(recentlyHit && enemy.id === recentAttacker?.id)) enemy = null; // lost sight of them
    }

    if (enemy) {
      const e = enemy;
      if (b.enemyId !== e.id) {
        b.enemyId = e.id;
        b.reactAt = this.w.time + randRange(BOT_TUNING.reactionMinMs, BOT_TUNING.reactionMaxMs);
        b.strafeAt = 0;
        b.aimErr = (Math.random() * 2 - 1) * 0.10;
        b.burstUntil = 0;
        b.pauseUntil = 0;
        b.trackId = 0;
        b.trackT.length = 0; b.trackX.length = 0; b.trackY.length = 0;
      } else {
        b.aimErr = clamp(b.aimErr + (Math.random() * 2 - 1) * 0.02, -0.18, 0.18);
      }
      b.mode = BM_FIGHT;
      b.hasGoal = false;
      b.path = [];
      const dx = e.x - a.x;
      const dy = e.y - a.y;
      const dist = Math.max(1, Math.hypot(dx, dy));
      const enemyPower = e.hp + e.armor * 0.4;
      const stronger = myPower - enemyPower > 12;
      if (!armed) {
        if (dist <= FISTS.range + PLAYER_R - 6) {
          // Brawl with fists.
          b.wantMoveX = dx / dist;
          b.wantMoveY = dy / dist;
          b.sprint = dist > 130;
          b.wantFire = this.w.time >= b.reactAt && dist <= FISTS.range + PLAYER_R - 6;
        } else {
          // Unarmed and out of punching range: break contact (and look for a gun once clear).
          b.wantMoveX = -dx / dist;
          b.wantMoveY = -dy / dist;
          b.sprint = true;
          b.wantFire = false;
        }
      } else {
        const ideal = selfGun.cat === 'Shotgun' ? 150 : selfGun.cat === 'Sniper' ? 620
          : selfGun.cat === 'Rifle' ? 390 : 250;
        if (stronger) {
          // Press the advantage: weaker enemies get chased down, not politely circled.
          if (dist > ideal * 0.7) {
            b.wantMoveX = dx / dist;
            b.wantMoveY = dy / dist;
          } else {
            if (this.w.time >= b.strafeAt) {
              b.strafe = Math.random() < 0.5 ? 1 : -1;
              b.strafeAt = this.w.time + 450 + Math.random() * 700;
            }
            b.wantMoveX = (-dy / dist) * b.strafe;
            b.wantMoveY = (dx / dist) * b.strafe;
          }
          b.sprint = dist > ideal + 120;
        } else if (dist > ideal + 70) {
          b.wantMoveX = dx / dist;
          b.wantMoveY = dy / dist;
          b.sprint = dist > ideal + 190;
        } else if (dist < ideal * 0.5) {
          b.wantMoveX = -dx / dist;
          b.wantMoveY = -dy / dist;
          b.sprint = false;
        } else {
          if (this.w.time >= b.strafeAt) {
            b.strafe = Math.random() < 0.5 ? 1 : -1;
            b.strafeAt = this.w.time + 500 + Math.random() * 800;
          }
          b.wantMoveX = (-dy / dist) * b.strafe;
          b.wantMoveY = (dx / dist) * b.strafe;
          b.sprint = false;
        }
        b.wantFire = this.w.time >= b.reactAt && dist <= selfGun.range * 0.98 + 8;
        if (a.hp < BOT_TUNING.woundedHp && dist > BOT_TUNING.retreatDist) {
          // Wounded: disengage and look for a quiet spot to heal (fights reset instead of ending
          // in seconds, which keeps aggressive bots but gives matches time to breathe).
          b.wantMoveX = -dx / dist;
          b.wantMoveY = -dy / dist;
          b.sprint = true;
          b.wantFire = false;
        }
      }
      return;
    }

    // --- No enemy in sight
    b.enemyId = 0;
    b.wantFire = false;
    b.trackId = 0;
    b.trackT.length = 0; b.trackX.length = 0; b.trackY.length = 0;
    if (b.mode === BM_FIGHT) { b.mode = BM_IDLE; b.hasGoal = false; b.path = []; }

    // Heal up when hurt — but only after the area has been quiet for a moment, otherwise the
    // cast just gets interrupted.
    if (a.hp < BOT_TUNING.healHp && a.reloadUntil <= 0 && this.w.time - b.lastEnemyAt > BOT_TUNING.healQuietMs) {
      if (a.hp < BOT_TUNING.medkitHp && a.medkits > 0) { this.w.tryHeal(a, 2); b.wantMoveX = 0; b.wantMoveY = 0; return; }
      // Regen is non-blocking: start it and keep moving/looting while it ticks.
      if (a.regen > 0 && a.regenUntil <= this.w.time && a.hp < BOT_TUNING.regenHp) this.w.tryHeal(a, 3);
      else if (a.stim > 0) { this.w.tryHeal(a, 1); b.wantMoveX = 0; b.wantMoveY = 0; return; }
    }
    if (a.reloadUntil <= 0 && a.slot > 0) {
      const g = a.guns[a.slot - 1];
      const def = g ? GUNS[g] : null;
      if (def && a.mags[a.slot - 1] < def.mag && this.w.getReserve(a, def.ammo) > 0) this.w.startReload(a);
    }

    // Rotate toward the current safe zone when its (square) edge gets close. Follow the
    // interpolated current square, not the future target: targets can be across the map now,
    // and heading straight for them would drag bots outside the currently safe area.
    const zv = this.w.zoneView;
    const dZone = Math.max(Math.abs(a.x - zv.cx), Math.abs(a.y - zv.cy));
    if (dZone > zv.cr - 110) {
      if (!b.hasGoal || b.mode !== BM_ROAM || this.w.time >= b.goalUntil || Math.hypot(a.x - b.goalX, a.y - b.goalY) < 50) {
        const ang = Math.random() * Math.PI * 2;
        const rad = Math.sqrt(Math.random()) * Math.max(30, zv.cr - 110) * 0.55;
        b.goalX = clamp(zv.cx + Math.cos(ang) * rad, 40, WORLD_W - 40);
        b.goalY = clamp(zv.cy + Math.sin(ang) * rad, 40, WORLD_H - 40);
        b.goalUntil = this.w.time + 6000;
        b.hasGoal = true;
        b.mode = BM_ROAM;
        b.path = [];
        b.pathIdx = 0;
      }
      this.botFollowPath(a, b, true);
      return;
    }

    // Late game (few actors left): hunt the nearest living opponent instead of wandering.
    if (this.w.countAlive() <= BOT_TUNING.huntAlive) {
      let nearest: Actor | null = null;
      let nearestD = Infinity;
      for (const q of this.w.actors.values()) {
        if (q.id === a.id || q.state !== ST_ACTIVE || q.invulnerable) continue;
        if (this.w.areTeammates(a, q)) continue;
        const d = Math.hypot(q.x - a.x, q.y - a.y);
        if (d < nearestD) { nearestD = d; nearest = q; }
      }
      if (nearest) {
        const staleHunt = !b.hasGoal || b.mode !== BM_ROAM || this.w.time >= b.goalUntil ||
          Math.hypot(nearest.x - b.goalX, nearest.y - b.goalY) > 120;
        if (staleHunt) {
          b.goalX = clamp(nearest.x, 40, WORLD_W - 40);
          b.goalY = clamp(nearest.y, 40, WORLD_H - 40);
          b.goalUntil = this.w.time + 1200;
          b.hasGoal = true;
          b.mode = BM_ROAM;
          b.path = [];
          b.pathIdx = 0;
        }
        this.botFollowPath(a, b, true);
        return;
      }
    }

    // Look for loot worth fetching.
    let bestLoot: Loot | null = null;
    let lootScore = 0;
    for (const l of this.w.loot.values()) {
      const dx = l.x - a.x;
      const dy = l.y - a.y;
      const d2 = dx * dx + dy * dy;
      if (d2 > BOT_TUNING.lootSearchR * BOT_TUNING.lootSearchR) continue;
      const worth = this.botLootValue(a, l);
      if (worth <= 0) continue;
      const score = worth - Math.sqrt(d2) / 260;
      if (score > lootScore) { lootScore = score; bestLoot = l; }
    }
    if (bestLoot) {
      const l = bestLoot;
      const d = Math.hypot(l.x - a.x, l.y - a.y);
      if (l.kind <= GUN_COUNT && d < 46) {
        this.w.pickupWeapon(a, l, false);
        b.hasGoal = false;
        b.path = [];
        return;
      }
      if (b.mode !== BM_LOOT || b.targetLoot !== l.id || !b.hasGoal) {
        b.mode = BM_LOOT;
        b.targetLoot = l.id;
        b.goalX = l.x;
        b.goalY = l.y;
        b.hasGoal = true;
        b.goalUntil = this.w.time + 6000;
        b.path = [];
        b.pathIdx = 0;
      }
      if (d < 26) {
        b.wantMoveX = 0; b.wantMoveY = 0; b.sprint = false;
        return;
      }
      this.botFollowPath(a, b, d > 220);
      return;
    }

    // Nothing to do: wander locally inside the current safe square instead of all converging on
    // the next zone centre (keeps the map spread out and fights sparse early).
    const arrived = b.hasGoal && Math.hypot(a.x - b.goalX, a.y - b.goalY) < 46;
    if (!b.hasGoal || arrived || this.w.time >= b.goalUntil || b.mode !== BM_ROAM) {
      const ang = Math.random() * Math.PI * 2;
      const dist = 180 + Math.random() * 360;
      const curHalf = Math.max(60, zv.cr - 140);
      const gx = clamp(a.x + Math.cos(ang) * dist, zv.cx - curHalf, zv.cx + curHalf);
      const gy = clamp(a.y + Math.sin(ang) * dist, zv.cy - curHalf, zv.cy + curHalf);
      b.goalX = clamp(gx, 40, WORLD_W - 40);
      b.goalY = clamp(gy, 40, WORLD_H - 40);
      b.goalUntil = this.w.time + 5000 + Math.random() * 3000;
      b.hasGoal = true;
      b.mode = BM_ROAM;
      b.path = [];
      b.pathIdx = 0;
    }
    this.botFollowPath(a, b, true);
  }

  botLootValue(a: Actor, l: Loot): number {
    const maxSlots = a.hasBag ? GUN_SLOTS_MAX : GUN_SLOTS_DEFAULT;
    if (l.kind >= 1 && l.kind <= GUN_COUNT) {
      if (l.qty <= 0) return 0; // empty dropped gun: not worth fetching
      const tier = gunTier(l.kind);
      // Already holding ammo-less same gun? Still fine to grab for the magazine.
      let hasGunWithAmmo = false;
      let hasGun = false;
      let emptySlot = false;
      let worstTier = Infinity;
      let worstSlot = 0;
      for (let i = 0; i < maxSlots; i++) {
        const g = a.guns[i];
        if (g === l.kind) { hasGun = true; if (a.mags[i] > 0) hasGunWithAmmo = true; }
        if (g === 0) emptySlot = true;
        else {
          const t = gunTier(g);
          if (t < worstTier) { worstTier = t; worstSlot = i; }
        }
      }
      if (hasGun && hasGunWithAmmo) return 0;
      if (emptySlot) return 2.5 + tier * 0.8;
      if (tier > worstTier + 0.4) return 1.2 + tier * 0.6;
      const ws = a.guns[worstSlot];
      const wsDef = GUNS[ws];
      if (wsDef && a.mags[worstSlot] <= 0 && this.w.getReserve(a, wsDef.ammo) <= 0) return 1.5;
      return 0;
    }
    if (l.kind >= LOOT.AMMO_LIGHT && l.kind <= LOOT.AMMO_SHELLS) {
      const key = ammoKey(l.kind);
      const cap = AMMO_CAP[key];
      if (this.w.getReserve(a, key) > cap * 0.55) return 0;
      // Only fetch ammo we can use (or might soon use).
      let useful = false;
      for (let s = 0; s < GUN_SLOTS_MAX; s++) {
        const g = a.guns[s];
        if (g && GUNS[g]?.ammo === key) useful = true;
      }
      return useful ? 2.2 : 0;
    }
    if (l.kind === LOOT.BAG) return a.hasBag ? 0 : 3.2;
    if (l.kind === LOOT.STIM) return a.stim < 4 ? 1.9 : 0;
    if (l.kind === LOOT.MEDKIT) return a.medkits < 2 ? 2.2 : 0;
    if (l.kind === LOOT.REGEN) return a.regen < 1 ? 2.1 : 0;
    const armor = ARMOR_DEFS.find((d) => d.kind === l.kind);
    if (armor) {
      const gain = Math.min(armor.add, Math.max(0, MAX_ARMOR - a.armor));
      if (gain <= 0.01) return 0;
      return 1.4 + gain / 22;
    }
    return 0;
  }

  botFollowPath(a: Actor, b: BotBrain, allowSprint: boolean): void {
    if (!b.hasGoal) { b.wantMoveX = 0; b.wantMoveY = 0; return; }
    let gx = b.goalX;
    let gy = b.goalY;
    if (b.mode === BM_LOOT) {
      const l = this.w.loot.get(b.targetLoot);
      if (!l) {
        b.targetLoot = 0;
        b.hasGoal = false;
        b.path = [];
        b.wantMoveX = 0; b.wantMoveY = 0;
        return;
      }
      gx = l.x; gy = l.y;
      b.goalX = gx; b.goalY = gy;
    }
    const dGoal = Math.hypot(gx - a.x, gy - a.y);
    if (dGoal < 18) {
      b.wantMoveX = 0; b.wantMoveY = 0; b.sprint = false;
      b.path = [];
      b.pathIdx = 0;
      if (b.mode === BM_ROAM) b.hasGoal = false;
      return;
    }
    // Recompute the path when missing, stale, or when the goal shifted.
    const stale = b.path.length === 0 || b.pathIdx >= b.path.length || this.w.time - b.pathAt > 2600;
    if (stale) {
      b.pathAt = this.w.time;
      if (this.w.walk.lineWalkable(this.w.map, a.x, a.y, gx, gy)) {
        b.path = [{ x: gx, y: gy }];
      } else {
        const path = this.w.walk.findPath(this.w.map, a.x, a.y, gx, gy);
        b.path = path ?? [{ x: gx, y: gy }];
      }
      b.pathIdx = 0;
    }
    if (b.path.length === 0) {
      // Extremely defensive: never read an undefined waypoint (e.g. if pathfinding gave up).
      b.path = [{ x: gx, y: gy }];
      b.pathIdx = 0;
    }
    // Advance through waypoints.
    let wp = b.path[Math.min(b.pathIdx, b.path.length - 1)] ?? { x: gx, y: gy };
    while (b.pathIdx < b.path.length - 1 && Math.hypot(wp.x - a.x, wp.y - a.y) < 20) {
      b.pathIdx++;
      wp = b.path[b.pathIdx];
    }
    const dx = wp.x - a.x;
    const dy = wp.y - a.y;
    const d = Math.hypot(dx, dy);
    if (d < 1) { b.wantMoveX = 0; b.wantMoveY = 0; return; }
    b.wantMoveX = dx / d;
    b.wantMoveY = dy / d;
    b.sprint = allowSprint && dGoal > 150;
  }
}
