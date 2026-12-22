// Shared inventory slot rules used by both the authoritative server and client prediction.

import { GUN_SLOTS_DEFAULT, GUN_SLOTS_MAX } from './config';

export function maxGunSlots(hasBag: boolean): number {
  return hasBag ? GUN_SLOTS_MAX : GUN_SLOTS_DEFAULT;
}

/**
 * Target gun slot for a pick-up: first empty usable slot, else the preferred (selected) slot
 * when valid, else slot 1. Bots pass their weakest slot as the preferred fallback.
 */
export function pickupTargetSlot(guns: readonly number[], hasBag: boolean, preferredSlot: number): number {
  const max = maxGunSlots(hasBag);
  for (let s = 1; s <= max; s++) if (guns[s - 1] === 0) return s;
  return preferredSlot > 0 && preferredSlot <= max ? preferredSlot : 1;
}

/** Shift parallel 4-slot arrays down from `droppedSlot` (1-based) and clear the last slot. */
export function compactSlots(arrays: number[][], droppedSlot: number): void {
  const gi = droppedSlot - 1;
  for (const arr of arrays) {
    for (let i = gi; i < GUN_SLOTS_MAX - 1; i++) arr[i] = arr[i + 1] ?? 0;
    arr[GUN_SLOTS_MAX - 1] = 0;
  }
}

/** Slot selected after dropping: the slot before the dropped one, skipping gaps, else fists. */
export function prevGunSlotAfterDrop(gunsAfter: readonly number[], droppedSlot: number): number {
  let prev = droppedSlot - 1;
  while (prev > 0 && gunsAfter[prev - 1] === 0) prev--;
  return prev;
}
