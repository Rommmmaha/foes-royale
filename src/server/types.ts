// Shared server-side state shapes (Arena owns the instances; storage/bots/wire modules consume them).

import type { Vec2 } from '../shared/physics';
import type { Skin } from '../shared/skin';

export interface SocketAttachment {
  id?: number;
  name?: string;
  token?: string | null;
  skin?: Skin;
  admin?: boolean;
  invuln?: boolean;
  team?: string;
  wait?: boolean;
  pendingAt?: number;
  dropX?: number;
  dropY?: number;
  hasDrop?: boolean;
}

export interface QueuedCmd {
  seq: number;
  mx: number;
  my: number;
  aim: number;
  buttons: number;
  slot: number;
  arg: number;
}

export const BM_IDLE = 0;
export const BM_LOOT = 1;
export const BM_ROAM = 2;
export const BM_FIGHT = 3;

export interface BotBrain {
  mode: number;
  thinkAt: number;
  targetLoot: number;
  goalX: number;
  goalY: number;
  goalUntil: number;
  hasGoal: boolean;
  path: Vec2[];
  pathIdx: number;
  pathAt: number;
  enemyId: number;
  reactAt: number;
  aimErr: number;
  strafe: number;
  strafeAt: number;
  wantMoveX: number;
  wantMoveY: number;
  sprint: boolean;
  wantFire: boolean;
  lastX: number;
  lastY: number;
  stuckAt: number;
  sideUntil: number;
  sideX: number;
  sideY: number;
  burstUntil: number;
  pauseUntil: number;
  lastEnemyAt: number;
  // Last attacker/position memory so bots react to being shot even from outside sight range.
  hitById: number;
  hitAt: number;
  // Enemy position samples over a short window, used to lead moving targets without being
  // baited by rapid direction flips.
  trackId: number;
  trackT: number[];
  trackX: number[];
  trackY: number[];
}

export interface Actor {
  id: number;
  name: string;
  team: string; // sanitised clan tag, '' = no team
  token: string | null;
  ws: WebSocket | null;
  brain: BotBrain | null;
  skin: Skin;
  admin: boolean; // full-world snapshots + events (no AOI culling)
  invulnerable: boolean; // admin toggle: ignores all damage/combat effects
  waitForPlayers: boolean; // don't start a bot-only match while this human is alone in the lobby
  vehicleId: number;
  // match/life state
  state: number;
  stateSince: number;
  x: number;
  y: number;
  dir: number;
  hp: number;
  armor: number;
  dropUntil: number;
  dropChoiceX: number;
  dropChoiceY: number;
  hasDropChoice: boolean;
  inMatch: boolean;
  kills: number;
  lastDamageAt: number;
  /** Damage dealt to other players this match. */
  dealt: number;
  /** Final placement this match (1 = winner); 0 = did not play. */
  placement: number;
  /** Sim-time of death (0 while alive). */
  diedAt: number;
  // loadout
  slot: number; // 0 fists, 1..4 guns
  guns: [number, number, number, number];
  mags: [number, number, number, number];
  hasBag: boolean;
  reserveLight: number;
  reserveHeavy: number;
  reserveShells: number;
  stim: number;
  medkits: number;
  regen: number;
  // timed actions (sim ms)
  reloadUntil: number;
  reloadSlot: number;
  healType: number; // 1 stim / 2 medkit cast (locks actions); 0 otherwise
  healUntil: number;
  regenUntil: number; // sim-time when the non-blocking regen drip ends (0 = inactive)
  slowUntil: number; // sim-time until the punch slow debuff expires
  // movement impulse
  kx: number;
  ky: number;
  // command timeline (humans)
  clock: number;
  nextAttackAt: number; // fists cooldown (command-clock time)
  nextGunAttackAt: number[]; // per-gun-slot cooldown (command-clock time), indexed slot-1
  ackSeq: number;
  lastSeq: number;
  allowance: number;
  cmds: QueuedCmd[];
  msgCount: number;
  // Held input state (server-authoritative movement integrates once per 20 Hz tick).
  inputMx: number;
  inputMy: number;
  inputHeld: number; // held BTN_ATTACK | BTN_SPRINT bits
  vehThrottle: number;
  vehSteer: number;
  // career
  cKills: number;
  cDeaths: number;
  cWins: number;
  cMatches: number;
  // career values already persisted (saves write only deltas, so concurrent sessions add up)
  sKills: number;
  sDeaths: number;
  sWins: number;
  sMatches: number;
  // misc
  lastToastAt: number;
  spectateId: number;
  /** Sim-time when a disconnected human's reconnect grace expires (0 = connected or bot). */
  detachedUntil: number;
  /** Consecutive tick failures isolated to this actor (safety valve drops a poisoned actor). */
  errorStreak: number;
  /** Wall-clock ms when this human's socket last sent any frame (liveness timeout). */
  lastHeardAt: number;
  stamina: number;
  exhausted: boolean;
  lastRamAt: number;
  lastRamBy: number;
}

export interface Loot {
  id: number;
  kind: number;
  x: number;
  y: number;
  qty: number;
  ang: number; // floor rotation (radians)
}

export interface Vehicle {
  id: number;
  type: number;
  x: number;
  y: number;
  ang: number;
  speed: number;
  driverId: number; // 0 = parked
}

export interface Projectile {
  id: number;
  owner: number;
  gun: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  speed: number;
  dmg: number;
  knock: number;
  rangeLeft: number;
}

export interface Zone {
  phase: number;
  shrinking: boolean;
  done: boolean;
  modeEndsAt: number;
  shrinkStart: number;
  cx: number;
  cy: number;
  cr: number;
  tx: number;
  ty: number;
  tr: number;
}

export interface ZoneView {
  phase: number;
  shrinking: boolean;
  msLeft: number;
  cx: number;
  cy: number;
  cr: number;
  tx: number;
  ty: number;
  tr: number;
}

export interface CareerRow {
  name: string;
  kills: number;
  deaths: number;
  wins: number;
  matches: number;
}

export interface SavedActor extends Omit<Actor, 'ws' | 'brain' | 'cmds' | 'lastHeardAt' | 'errorStreak'> {
  brain: boolean;
}

export interface CheckpointData {
  v: number;
  time: number;
  tickCount: number;
  matchStartedAt: number;
  matchCount: number;
  matchActors: number;
  nextActorId: number;
  nextLootId: number;
  nextProjId: number;
  zone: Zone;
  actors: SavedActor[];
  loot: Loot[];
  vehicles: Vehicle[];
  projectiles: Projectile[];
  skipVotes: number[];
  abandonedTokens: string[];
}
