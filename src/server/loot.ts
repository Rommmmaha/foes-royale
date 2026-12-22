// Deterministic per-match loot placement (stratified gun quota + pool tables from LOOT_TUNING).

import { AMMO_PICKUP, GUNS, GUN_RARITY_TIERS, LOOT, LOOT_TUNING, type AmmoKey } from '../shared/config';
import { mulberry32, type GameMap, type LootPool } from '../shared/mapgen';

export interface LootDraft {
  kind: number;
  x: number;
  y: number;
  qty: number;
}

function ammoKey(kind: number): AmmoKey {
  return kind === LOOT.AMMO_LIGHT ? 'light' : kind === LOOT.AMMO_HEAVY ? 'heavy' : 'shells';
}

export function generateLoot(map: GameMap, matchCount: number): LootDraft[] {
  const rng = mulberry32(0x9e3779b9 ^ Math.imul(matchCount + 1, 0x85ebca6b));
  const pickFromTier = (tier: (typeof GUN_RARITY_TIERS)[number]): number => {
    const guns = tier.guns;
    return guns[Math.min(guns.length - 1, Math.floor(rng() * guns.length))] ?? 1;
  };
  const pickGun = (): number => {
    let total = 0;
    for (const tier of GUN_RARITY_TIERS) total += tier.chance;
    let r = rng() * total;
    for (const tier of GUN_RARITY_TIERS) {
      r -= tier.chance;
      if (r < 0) return pickFromTier(tier);
    }
    return pickFromTier(GUN_RARITY_TIERS[0]);
  };
  // Guarantee at least one Tier 3 gun (M4A4 / AWP) on a guaranteed military-base spot.
  const forcedMilTier3 = map.lootSpots.find((s) => s.pool === 'military' && s.g);
  const topTier = GUN_RARITY_TIERS[GUN_RARITY_TIERS.length - 1];
  const healSplit = LOOT_TUNING.healSplit;
  const pickHeal = (): number => {
    const r = rng() * 100;
    return r < healSplit.stim ? LOOT.STIM : r < healSplit.medkit ? LOOT.MEDKIT : LOOT.REGEN;
  };
  const pickArmor = (t3Chance: number): number => {
    const r = rng();
    if (r < t3Chance) return LOOT.ARMOR_T3;
    return r < t3Chance + (1 - t3Chance) * LOOT_TUNING.armorT2Share ? LOOT.ARMOR_T2 : LOOT.ARMOR_T1;
  };
  const ammoPickup = (kind: number): number => AMMO_PICKUP[ammoKey(kind)];
  const pickGunDrop = (): { kind: number; qty: number } => {
    const kind = pickGun();
    return { kind, qty: GUNS[kind]?.mag ?? 12 };
  };
  // Non-gun outcome for a pool from a 0..100 roll, using the named LOOT_TUNING tables.
  const pickNonGun = (pool: LootPool, r: number): { kind: number; qty: number } => {
    if (pool === 'road') {
      const t = LOOT_TUNING.poolTables.road;
      if (r < t.heal) return { kind: pickHeal(), qty: 1 };
      if (r < t.ammo) { const kind = r < t.lightSplit ? LOOT.AMMO_LIGHT : LOOT.AMMO_SHELLS; return { kind, qty: ammoPickup(kind) }; }
      if (r < t.armor) return { kind: LOOT.ARMOR_T1, qty: 1 };
      return { kind: LOOT.BAG, qty: 1 };
    }
    if (pool === 'city') {
      const t = LOOT_TUNING.poolTables.city;
      if (r < t.heal) return { kind: pickHeal(), qty: 1 };
      if (r < t.ammo) { const kind = r < t.lightSplit ? LOOT.AMMO_LIGHT : LOOT.AMMO_HEAVY; return { kind, qty: ammoPickup(kind) }; }
      if (r < t.armor) return { kind: r < t.armorT1Split ? LOOT.ARMOR_T1 : LOOT.ARMOR_T2, qty: 1 };
      return { kind: LOOT.BAG, qty: 1 };
    }
    if (pool === 'military') {
      const t = LOOT_TUNING.poolTables.military;
      if (r < t.ammo) {
        const kind = r < t.heavySplit ? LOOT.AMMO_HEAVY : r < t.lightSplit ? LOOT.AMMO_LIGHT : LOOT.AMMO_SHELLS;
        return { kind, qty: Math.round(ammoPickup(kind) * 1.5) };
      }
      if (r < t.heal) return { kind: pickHeal(), qty: 1 };
      if (r < t.armor) return { kind: pickArmor(t.armorT3), qty: 1 };
      return { kind: LOOT.BAG, qty: 1 };
    }
    const t = LOOT_TUNING.poolTables.general;
    if (r < t.ammo) {
      const kind = r < t.lightSplit ? LOOT.AMMO_LIGHT : r < t.heavySplit ? LOOT.AMMO_HEAVY : LOOT.AMMO_SHELLS;
      return { kind, qty: ammoPickup(kind) };
    }
    if (r < t.heal) return { kind: pickHeal(), qty: 1 };
    if (r < t.armor) return { kind: pickArmor(t.armorT3), qty: 1 };
    return { kind: LOOT.BAG, qty: 1 };
  };

  // Stratified gun quota: shuffle the gun-capable building/base spots with the match RNG and
  // place exactly `gunSpawnQuota` guns (the forced military Tier 3 + shuffled picks), so every
  // match has the same mean gun supply and no near-gunless or overloaded outliers. Ordinary
  // (non-g) spots never roll guns; their non-gun outcomes are thinned by `nonGunSkip`.
  const gunSpots = map.lootSpots.filter((s) => s.g);
  const shuffledGunSpots = gunSpots.filter((s) => s !== forcedMilTier3);
  for (let i = shuffledGunSpots.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffledGunSpots[i], shuffledGunSpots[j]] = [shuffledGunSpots[j], shuffledGunSpots[i]];
  }
  const chosenGunSpots = new Set<object>();
  if (forcedMilTier3) chosenGunSpots.add(forcedMilTier3);
  for (const s of shuffledGunSpots) {
    if (chosenGunSpots.size >= LOOT_TUNING.gunSpawnQuota) break;
    chosenGunSpots.add(s);
  }

  const out: LootDraft[] = [];
  for (const spot of map.lootSpots) {
    const pool = spot.pool;
    let outcome: { kind: number; qty: number };
    if (spot === forcedMilTier3) {
      // The military base keeps one Tier 3 gun (M4A4 or AWP) every match.
      const kind = pickFromTier(topTier);
      outcome = { kind, qty: GUNS[kind]?.mag ?? 12 };
    } else if (spot.g && chosenGunSpots.has(spot)) {
      outcome = pickGunDrop();
    } else {
      if (rng() < LOOT_TUNING.nonGunSkip) continue;
      outcome = pickNonGun(pool, rng() * 100);
    }
    if (outcome.kind) out.push({ kind: outcome.kind, x: spot.x, y: spot.y, qty: outcome.qty });
  }
  return out;
}
