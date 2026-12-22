// Shared gameplay constants — imported by both the Worker/Durable Object and the browser client.

export const WORLD_W = 6000;
export const WORLD_H = 6000;

// Networking / simulation cadence
export const TICK_HZ = 20;
export const TICK_MS = 1000 / TICK_HZ;
export const CMD_HZ = 30;
export const CMD_MS = 1000 / CMD_HZ;
export const CMD_DT = 1 / CMD_HZ;

export const MAX_PLAYERS = 24;

// Locked normal-play camera view (world px across the whole viewport). Reference: 1920×1080
// screen at 70% browser zoom -> CSS viewport 2742.857×1542.857; the old base-zoom clamp capped
// zoom at 1.42 there, giving 1931.59 × 1086.52 world px (16:9). The camera cover-fits this
// rectangle: wider screens crop top/bottom, taller screens crop sides, so nobody sees past it.
export const VIEW_LOCK_W = (1920 / 0.7) / 1.42; // 1931.5895 world px
export const VIEW_LOCK_H = (1080 / 0.7) / 1.42; // 1086.5191 world px
/** Cover-fit camera zoom: visible world never exceeds VIEW_LOCK_W × VIEW_LOCK_H in normal play. */
export function lockedViewZoom(cssW: number, cssH: number): number {
  return Math.max(cssW / VIEW_LOCK_W, cssH / VIEW_LOCK_H);
}

// Server AOI (area of interest): the locked view rectangle plus a margin for camera smoothing
// lag (~60-90 px) and visible entity extents (worst-case name tags / gun barrels horizontally,
// vehicle name tags vertically). Active players, loot and vehicles outside this rectangle are
// culled from snapshots; shorter/taller screens only see a subset of the locked view rectangle.
// Dropping actors render their descent above the landing spot, so they get extra room below it.
export const AOI_HALF_W = VIEW_LOCK_W / 2 + 340; // 1305.79 px
export const AOI_HALF_H = VIEW_LOCK_H / 2 + 260; // 803.26 px
export const AOI_DROP_EXTRA = 240; // extra downward allowance for parachuting actors
/** Active actors beyond this Euclidean distance from a viewer are sent at 10 Hz (carry ticks between). */
export const FAR_ACTOR_DIST = 800;
/** True when an offset from the viewer lies inside the rectangular view AOI. */
export function inViewAoi(dx: number, dy: number, extraDown = 0): boolean {
  return dx >= -AOI_HALF_W && dx <= AOI_HALF_W && dy >= -AOI_HALF_H && dy <= AOI_HALF_H + extraDown;
}
// Admin mode (top-right gear-shield unlock): shows every player without AOI/distance culling and
// unlocks camera zoom buttons in the admin panel. The key itself lives in the Worker secret ADMIN_PASSWORD.
export const ADMIN_ZOOM_MIN = 0.15;
export const ADMIN_ZOOM_MAX = 3;
export const ADMIN_ZOOM_STEP = 1.25;
export const INTERACT_RADIUS = 78; // pick-up prompt / E-key reach, shared by client prompt + server
export const VEHICLE_REACH = 50; // F-key enter reach beyond the vehicle's oriented hitbox
// Vehicle ram damage per px/s above the 55 px/s threshold (2x the old 0.07).
export const VEHICLE_RAM_K = 0.14;
export const INTERP_DELAY_MS = 75; // 1.5 snapshot ticks baseline (adaptive adds up to 25 ms on jitter)

// Acting players
export const PLAYER_R = 24; // movement / collision footprint
export const HIT_R = 30; // drawn body radius (HEAD_R + outline): bullet & punch hit tests
export const BASE_SPEED = 265;
export const SPRINT_MUL = 1.28;
export const HEAL_SLOW_MUL = 0.5;
export const MAX_HP = 100;
export const MAX_ARMOR = 100;
export const ARMOR_SPEED_PENALTY = 0.002; // 0.2% speed per armor point (100 armor = -20% speed)
export const ARMOR_HP_FRACTION = 0.1; // armor-covered damage leaks 10% to HP; excess hits HP in full

// Stamina: sprinting drains 20/s (5 s of continuous sprint), regenerates at 16/s when not
// sprinting; hitting 0 locks sprinting until stamina climbs back to 25.
export const STAMINA_MAX = 100;
export const STAMINA_DRAIN_PER_S = 20;
export const STAMINA_REGEN_PER_S = 16;
export const STAMINA_RECOVER = 25;

export interface StaminaStep {
  stamina: number;
  exhausted: boolean;
  sprinting: boolean;
}

/** Shared sprint/stamina step used identically by server simulation and client prediction. */
export function stepStamina(stamina: number, exhausted: boolean, wantSprint: boolean, dt: number): StaminaStep {
  let st = stamina;
  let ex = exhausted;
  if (wantSprint && !ex && st > 0) {
    st = Math.max(0, st - STAMINA_DRAIN_PER_S * dt);
    if (st <= 0) { st = 0; ex = true; }
    return { stamina: st, exhausted: ex, sprinting: true };
  }
  // Exhausted players must actually stop sprinting (release Shift / stop chasing) to recover.
  if (ex && wantSprint) return { stamina: st, exhausted: true, sprinting: false };
  st = Math.min(STAMINA_MAX, st + STAMINA_REGEN_PER_S * dt);
  if (ex && st >= STAMINA_RECOVER) ex = false;
  return { stamina: st, exhausted: ex, sprinting: false };
}

export function armorSpeedMul(armor: number): number {
  const a = armor < 0 ? 0 : armor > MAX_ARMOR ? MAX_ARMOR : armor;
  return 1 - a * ARMOR_SPEED_PENALTY;
}

/** Shared on-foot speed multiplier (held gun, sprint, heal slow, armor weight) for client + server. */
export function footSpeedMul(gunSpeedMul: number, sprinting: boolean, healing: boolean, armor: number): number {
  let m = gunSpeedMul;
  if (sprinting) m *= SPRINT_MUL;
  if (healing) m *= HEAL_SLOW_MUL;
  return m * armorSpeedMul(armor);
}

/**
 * Armor soaks whole damage points up to its remaining value. The soaked part leaks 10% to HP,
 * anything beyond the remaining armor hits HP in full:
 * 50 damage into 45 armor -> armor 0, HP loses 45 * 0.1 + 5 = 9.5.
 */
export function applyArmorDamage(armor: number, dmg: number): { armor: number; hpLoss: number } {
  const absorbed = Math.min(Math.max(0, armor), Math.max(0, dmg));
  return {
    armor: Math.max(0, armor - absorbed),
    hpLoss: dmg - absorbed + absorbed * ARMOR_HP_FRACTION,
  };
}

// Match flow
export const DROP_MS = 2200;
export const LOBBY_MS = 12000;
export const END_MS = 7000;
export const DROP_WINDOW_MS = 20000; // humans may still drop in during this window after match start
export const AUTO_DROP_MS = 8000; // mid-match "choose your drop" timeout
export const RECONNECT_GRACE_MS = 12000; // a dropped human keeps their character this long for reconnect
export const TARGET_ACTORS = 16; // bots top the lobby up to this many actors (none once 16+ humans)
export const BOT_MAX = 12; // ...but never more than 12 bots (a solo player faces 12 bots = 13 actors)
export const MAX_TEAM_SIZE = 4; // humans sharing a clan tag beyond this stay solo (prevents full-lobby team wins)

export type AmmoKey = 'light' | 'heavy' | 'shells';

export const AMMO_CAP: Record<AmmoKey, number> = { light: 240, heavy: 180, shells: 48 };
export const AMMO_PICKUP: Record<AmmoKey, number> = { light: 30, heavy: 20, shells: 8 };

// Healers: item 1 = stim (+20 instant, short use animation), 2 = medkit (+40 instant, longer
// animation), 3 = regen (+50 spread over 5 s, non-blocking: you can move, sprint, shoot, reload
// and drive while it ticks). Player, bullet or vehicle damage interrupts stim/medkit casts and
// the regen drip; storm chip damage does not.
export const STIM_CAP = 5;
export const MEDKIT_CAP = 3;
export const REGEN_CAP = 2;
export const STIM_HEAL = 20;
export const MEDKIT_HEAL = 40;
export const REGEN_HEAL = 50;
export const STIM_CAST_MS = 450;
export const MEDKIT_CAST_MS = 900;
export const REGEN_CAST_MS = 5000;
export const HEAL_CAST_MS = [0, STIM_CAST_MS, MEDKIT_CAST_MS, REGEN_CAST_MS];
export const HEAL_AMOUNT = [0, STIM_HEAL, MEDKIT_HEAL, REGEN_HEAL];
export const HEAL_CAP = [0, STIM_CAP, MEDKIT_CAP, REGEN_CAP];

/** Only stim/medkit casts lock attacks, sprint, reload and halve speed; the regen drip never locks. */
export function healLocksActions(healType: number): boolean {
  return healType === 1 || healType === 2;
}

// Player colors (index = playerId % length) — minimap dots / name accents
export const PLAYER_COLORS = [
  '#d8a046', '#c9784a', '#b9a852', '#7fa86a', '#5b9e96', '#5b93c4',
  '#6f86c9', '#9a7bc4', '#c77aa8', '#cf8c8c', '#9fae62', '#b98d62',
  '#d98f5c', '#66b3a9', '#b48fd6', '#cf86a6',
];
export function playerColor(id: number): string {
  return PLAYER_COLORS[id % PLAYER_COLORS.length];
}

// ---------- Weapons (CS:GO-inspired classes, rebalanced for top-down 2D) ----------

export interface MeleeDef {
  name: string;
  dmg: number;
  range: number;
  arc: number;
  cd: number;
  knock: number;
}

export const FISTS: MeleeDef = { name: 'Fists', dmg: 28, range: 62, arc: 2.0, cd: 0.32, knock: 260 };
// A punch slows the victim's foot movement (the "chill" debuff).
export const FISTS_SLOW_MS = 1600;
export const FISTS_SLOW_MUL = 0.2; // punched enemies move at 20% speed (80% slow)

export type GunCategory = 'Pistol' | 'SMG' | 'Shotgun' | 'Rifle' | 'Sniper';

export interface GunDef {
  id: number; // 1..GUN_COUNT, matches loot kind
  name: string;
  cat: GunCategory;
  ammo: AmmoKey;
  dmg: number;
  pellets: number;
  rate: number; // seconds between shots
  mag: number;
  reload: number; // seconds
  spread: number; // radians (half-angle of random cone)
  speed: number; // projectile px/s
  range: number; // projectile travel distance in px
  knock: number;
  speedMul: number; // movement speed multiplier while holding this gun
  tier: number; // bot preference order (higher = preferred)
  desc: string;
}

export const GUNS: (GunDef | null)[] = [
  null,
  { id: 1, name: 'Glock-18', cat: 'Pistol', ammo: 'light', dmg: 17, pellets: 1, rate: 0.15, mag: 20, reload: 1.25, spread: 0.035, speed: 2100, range: 520, knock: 60, speedMul: 1.02, tier: 1.2, desc: 'Light, fast starter pistol with a 20-round magazine.' },
  { id: 2, name: 'MP9', cat: 'SMG', ammo: 'light', dmg: 11, pellets: 1, rate: 0.07, mag: 30, reload: 1.5, spread: 0.055, speed: 2000, range: 500, knock: 40, speedMul: 1.04, tier: 2.2, desc: 'Fast close-range spray; sharp fall-off past mid range.' },
  { id: 3, name: 'Nova', cat: 'Shotgun', ammo: 'shells', dmg: 11, pellets: 8, rate: 0.95, mag: 6, reload: 2.3, spread: 0.20, speed: 1900, range: 340, knock: 19, speedMul: 0.97, tier: 2.6, desc: 'Eight pellets, six shells. Deadly in a doorway.' },
  { id: 4, name: 'AK-47', cat: 'Rifle', ammo: 'heavy', dmg: 27, pellets: 1, rate: 0.13, mag: 30, reload: 2.3, spread: 0.055, speed: 2800, range: 850, knock: 90, speedMul: 0.95, tier: 3.6, desc: 'Hard-hitting rifle with a rowdy recoil cone.' },
  { id: 5, name: 'AWP', cat: 'Sniper', ammo: 'heavy', dmg: 95, pellets: 1, rate: 1.7, mag: 5, reload: 2.6, spread: 0.004, speed: 4000, range: 1400, knock: 190, speedMul: 0.90, tier: 3.9, desc: 'One shot, one very bad day. Slow follow-up.' },
  { id: 6, name: 'Desert Eagle', cat: 'Pistol', ammo: 'heavy', dmg: 42, pellets: 1, rate: 0.38, mag: 7, reload: 1.7, spread: 0.018, speed: 2600, range: 720, knock: 110, speedMul: 0.98, tier: 2.9, desc: 'Hand cannon: huge single shots, seven-round mag.' },
  { id: 7, name: 'M4A4', cat: 'Rifle', ammo: 'heavy', dmg: 21, pellets: 1, rate: 0.09, mag: 30, reload: 2.2, spread: 0.032, speed: 2900, range: 880, knock: 70, speedMul: 0.96, tier: 3.3, desc: 'Accurate, fast-firing rifle; easier to control than the AK.' },
  { id: 8, name: 'P90', cat: 'SMG', ammo: 'light', dmg: 13, pellets: 1, rate: 0.085, mag: 50, reload: 2.4, spread: 0.07, speed: 2100, range: 560, knock: 45, speedMul: 1.02, tier: 2.8, desc: 'Fifty-round bullet hose that reaches further than the MP9.' },
];
export const GUN_COUNT = 8;
// Global gun rarity tiers: every gun spawn (any zone) rolls a tier by these percentages, then
// picks uniformly within its tier. The military base always gets at least one Tier 3 gun.
export interface GunRarityTier {
  label: string;
  chance: number; // percent of gun spawns
  guns: number[]; // GUNS ids, equally likely inside the tier
}
export const GUN_RARITY_TIERS: GunRarityTier[] = [
  { label: 'Tier 1', chance: 60, guns: [1, 2, 3] }, // Glock-18, MP9, Nova
  { label: 'Tier 2', chance: 30, guns: [4, 6, 8] }, // AK-47, Desert Eagle, P90
  { label: 'Tier 3', chance: 10, guns: [7, 5] }, // M4A4, AWP
];
// Loot placement tuning: instead of independent per-spot gun rolls (5-21 guns/match), each match
// places exactly this many guns across the gun-capable building/base spots (one forced Tier 3 at
// the military base included), and skips this share of non-gun outcomes to cut floor clutter.
export const LOOT_TUNING = {
  gunSpawnQuota: 13,
  nonGunSkip: 0.4,
  healSplit: { stim: 48, medkit: 85 }, // cumulative percent; remaining = regen
  armorT2Share: 0.5,
  // per-pool cumulative percent bands; every band is strictly increasing and ends at 100
  poolTables: {
    road: { heal: 68, ammo: 88, armor: 96, lightSplit: 78 },
    city: { heal: 58, ammo: 82, armor: 95, lightSplit: 70, armorT1Split: 87 },
    military: { ammo: 50, heal: 72, armor: 95, heavySplit: 32, lightSplit: 42, armorT3: 0.36 },
    general: { ammo: 42, heal: 74, armor: 92, lightSplit: 29, heavySplit: 37, armorT3: 0.12 },
  },
} as const;

// ---------- Loot ----------

export const LOOT = {
  AMMO_LIGHT: 9,
  AMMO_HEAVY: 10,
  AMMO_SHELLS: 11,
  STIM: 12,
  MEDKIT: 13,
  REGEN: 14,
  ARMOR_T1: 15,
  ARMOR_T2: 16,
  ARMOR_T3: 17,
  BAG: 18,
} as const;

// Weapon slots: 3 gun slots by default, 4 while carrying a Bag (plus fists on their own).
export const GUN_SLOTS_DEFAULT = 3;
export const GUN_SLOTS_MAX = 4;

export interface ArmorDef {
  kind: number;
  name: string;
  add: number;
  desc: string;
}

export const ARMOR_DEFS: ArmorDef[] = [
  { kind: LOOT.ARMOR_T1, name: 'Light Vest', add: 25, desc: 'Adds 25 armor, up to 100.' },
  { kind: LOOT.ARMOR_T2, name: 'Tactical Vest', add: 50, desc: 'Adds 50 armor, up to 100.' },
  { kind: LOOT.ARMOR_T3, name: 'Heavy Vest', add: 100, desc: 'Adds 100 armor, up to 100.' },
];

// ---------- Vehicles ----------

export interface VehicleDef {
  name: string;
  maxSpeed: number; // px/s
  accel: number; // px/s^2
  brake: number;
  drag: number; // passive slowdown coefficient
  turn: number; // rad/s at decent speed
  radius: number; // world-collision circle radius (matches halfW)
  halfL: number; // oriented hitbox half-length along the heading
  halfW: number; // oriented hitbox half-width (bike includes the handlebars)
}

export const VEHICLE_BIKE = 0;
export const VEHICLE_JEEP = 1;
export const VEHICLES: VehicleDef[] = [
  // Bike: drawn 168 x 68 px (2x the old 84 x 34); hitbox 168 x 88 (incl. handlebars).
  { name: 'Bike', maxSpeed: 540, accel: 720, brake: 900, drag: 1.4, turn: 2.8, radius: 44, halfL: 84, halfW: 44 },
  // Jeep ("car"): drawn 216 x 144 px (1.5x the old 144 x 96); hitbox 216 x 144, wall circle = halfW.
  { name: 'Jeep', maxSpeed: 615, accel: 480, brake: 700, drag: 1.6, turn: 1.9, radius: 72, halfL: 108, halfW: 72 },
];
// Soft body separation masses (players push each other evenly; vehicles are heavy).
export const PLAYER_PUSH_MASS = 1;
export const VEHICLE_PUSH_MASS = [12, 18];

// ---------- Zone (the shrinking square storm) ----------

export interface ZonePhase {
  waitMs: number; // pause before the square starts closing
  radius: number; // half-side of the safe square after this phase closes
  dps: number; // damage per second outside the safe square during this phase
}

export const ZONE_START_R = 3200; // square half-side: covers the whole 6000 x 6000 island at first
// A shrink lasts as long as the furthest square corner needs to reach its target corner at
// normal walking speed (no sprint), so cross-map rotations do not close in a fixed short window.
export function zoneShrinkDurationMs(
  cx: number, cy: number, cr: number, tx: number, ty: number, tr: number,
): number {
  const dxL = (tx - tr) - (cx - cr);
  const dxR = (tx + tr) - (cx + cr);
  const dyT = (ty - tr) - (cy - cr);
  const dyB = (ty + tr) - (cy + cr);
  const farthest = Math.max(
    Math.hypot(dxL, dyT),
    Math.hypot(dxR, dyT),
    Math.hypot(dxL, dyB),
    Math.hypot(dxR, dyB),
  );
  return (farthest / BASE_SPEED) * 1000;
}

export const ZONE_PHASES: ZonePhase[] = [
  { waitMs: 50000, radius: 1500, dps: 1 },
  { waitMs: 30000, radius: 950, dps: 2 },
  { waitMs: 22000, radius: 550, dps: 5 },
  { waitMs: 16000, radius: 280, dps: 9 },
  { waitMs: 12000, radius: 130, dps: 15 },
  { waitMs: 10000, radius: 0, dps: 28 },
];

// Bot behaviour tuning (moved out of arena method bodies so balance changes are discoverable).
export const BOT_TUNING = {
  viewR: 300, // base sight radius (LOS still required)
  armedViewR: 650, // armed bots notice enemies up to this range (or held gun range, capped)
  lootTruceMs: 30000, // opening window where distant enemies don't interrupt looting
  huntAlive: 3, // when this few actors remain, bots hunt the nearest living actor
  reactionMinMs: 300,
  reactionMaxMs: 550,
  leadWindowMs: 280,
  burstMinMs: 220,
  burstMaxMs: 440,
  pauseMinMs: 900,
  pauseMaxMs: 1500,
  healHp: 74,
  medkitHp: 56,
  regenHp: 60,
  woundedHp: 66,
  retreatDist: 150,
  healQuietMs: 1000,
  lootSearchR: 820,
  hitMemoryMs: 3000,
} as const;

// Weapon ids used only for attribution / kill feed
export const ZONE_WEAPON = 10;
export const VEHICLE_WEAPON = 11;
export const FISTS_WEAPON = 0;

export function weaponName(w: number): string {
  if (w === ZONE_WEAPON) return 'The Storm';
  if (w === VEHICLE_WEAPON) return 'Vehicle';
  if (w === FISTS_WEAPON) return 'Fists';
  return GUNS[w]?.name ?? 'Unknown';
}

// Match phases (own-state byte)
export const MP_LOBBY = 0;
export const MP_PLAYING = 1;
export const MP_ENDED = 2;

// Actor states (own-state byte / player record byte)
export const ST_QUEUED = 0; // waiting for next match (also spectators)
export const ST_DROPPING = 1; // parachuting in
export const ST_ACTIVE = 2; // on the ground
export const ST_DEAD = 3; // dead, spectating until next match
export const ST_CHOOSING = 4; // joined mid-match inside the drop window, picking a spot

// ---------- Room names ----------
// Shared by Worker routing and the Durable Object status endpoint.
export const ROOM_NAME_RE = /^[a-z0-9-]{1,16}$/;

/**
 * Normalise a requested room: trimmed, lowercased valid names (1-16 chars of a-z/0-9/hyphen)
 * are used as-is; invalid names fall back to "arena".
 */
export function resolveRoomName(raw: string): string {
  const name = raw.trim().toLowerCase();
  return ROOM_NAME_RE.test(name) ? name : 'arena';
}
