// Character cosmetics: costume (headgear style), face skin tone and gloves colour.
// Stored as a 4-tuple [skinTone, gloves, costume, reserved] (the 4th byte keeps the snapshot
// record layout stable and is always 0). Every costume carries a matched default face tone +
// gloves theme: picking a costume applies that theme, after which skin tone and gloves colour
// can still be changed independently.

export type SkinPart = 'body' | 'color' | 'gloves';
export type Skin = [number, number, number, number];

export interface SkinOption {
  name: string;
  color: string;
}

export interface BodySkinOption extends SkinOption {
  defaultColor: number;
  defaultGloves: number;
  /** Sleeve/arm cover colour; omitted on open costumes so the bare arms use the skin tone. */
  armColor?: string;
}

// Natural face/skin tones (default #e3c2a3) — no blue/purple/green fantasy tones.
export const SKIN_COLORS: SkinOption[] = [
  { name: 'Fair', color: '#e3c2a3' },
  { name: 'Light', color: '#f0d4b8' },
  { name: 'Honey', color: '#d6a878' },
  { name: 'Tan', color: '#c08d60' },
  { name: 'Umber', color: '#9b6a46' },
  { name: 'Brown', color: '#774d32' },
  { name: 'Deep', color: '#593925' },
  { name: 'Espresso', color: '#3c261b' },
];

export const GLOVES: SkinOption[] = [
  { name: 'Black', color: '#1c2025' },
  { name: 'Tan', color: '#96744d' },
  { name: 'Crimson', color: '#8f3f36' },
  { name: 'Steel', color: '#64778a' },
  { name: 'Bone', color: '#cfc8b4' },
  { name: 'Bronze', color: '#a9793b' },
  { name: 'Dark Umber', color: '#5a4634' },
  { name: 'Gold', color: '#d4a23f' },
  { name: 'Soot Black', color: '#2a2d31' },
  { name: 'Ochre', color: '#c9973a' },
  { name: 'Fur Brown', color: '#6f5138' },
  { name: 'Faded Olive', color: '#6f6a48' },
  { name: 'Navy', color: '#243c5e' },
  { name: 'Cream', color: '#e6dfc9' },
  { name: 'Umber', color: '#7b5a3c' },
  { name: 'Coral', color: '#d4664f' },
  { name: 'Rosewood', color: '#9b5f6b' },
  { name: 'None', color: 'transparent' },
];

// Costume / headgear styles (same order as COSTUME_DRAWERS in src/client/costumes.ts). Hats,
// masks, hoods and helmets are painted into the costume itself; the silhouette stays a round
// head with no torso plate. `color` is the editor swatch; defaultColor points at the natural
// face tone in SKIN_COLORS (0 = #e3c2a3 common default), defaultGloves at GLOVES.
export const BODY_SKINS: BodySkinOption[] = [
  // Ordered from the classic military / tactical looks (most common, closest to the Foes
  // battle-royale style) to the most unique and out-of-place costumes.
  { name: 'Recruit', color: '#8a7a52', defaultColor: 0, defaultGloves: 1, armColor: '#bd8a62' },
  { name: 'Scout', color: '#6f8a51', defaultColor: 0, defaultGloves: 11, armColor: '#8b9468' },
  { name: 'Raider', color: '#4a3d32', defaultColor: 0, defaultGloves: 2, armColor: '#8f6445' },
  { name: 'Sentinel', color: '#76748c', defaultColor: 0, defaultGloves: 3, armColor: '#6f7f8c' },
  { name: 'Recon', color: '#7d7052', defaultColor: 0, defaultGloves: 0, armColor: '#644636' },
  { name: 'Ghost', color: '#3c404b', defaultColor: 0, defaultGloves: 4, armColor: '#d6c7ad' },
  { name: 'Juggernaut', color: '#5a5e6c', defaultColor: 0, defaultGloves: 3, armColor: '#d9b08c' },
  { name: 'Hazmat', color: '#b3aa5d', defaultColor: 0, defaultGloves: 11, armColor: '#88907f' },
  { name: 'Trapper', color: '#7a5a3f', defaultColor: 0, defaultGloves: 1, armColor: '#2f5847' },
  { name: 'Miner', color: '#3a3d42', defaultColor: 0, defaultGloves: 8, armColor: '#b5822c' },
  { name: 'Hussar', color: '#243c5e', defaultColor: 0, defaultGloves: 9, armColor: '#2e4f8a' },
  { name: 'Royal Guard', color: '#2d2c30', defaultColor: 0, defaultGloves: 0, armColor: '#a53a36' },
  { name: 'Shinobi', color: '#343c5c', defaultColor: 0, defaultGloves: 0, armColor: '#2c3350' },
  // Open-arm costumes: no armColor, so the bare arms follow the selected skin tone.
  { name: 'Monk', color: '#9a6a45', defaultColor: 0, defaultGloves: 14 },
  { name: 'Berserker', color: '#5a5e66', defaultColor: 0, defaultGloves: 10 },
  { name: 'Valkyrie', color: '#8b97a3', defaultColor: 0, defaultGloves: 4 },
  { name: 'Gladiator', color: '#b98542', defaultColor: 0, defaultGloves: 5 },
  { name: 'Shaman', color: '#e6dcc4', defaultColor: 0, defaultGloves: 4 },
  { name: 'Luchador', color: '#2f8f8a', defaultColor: 0, defaultGloves: 7 },
  { name: 'Scarecrow', color: '#c9a56d', defaultColor: 0, defaultGloves: 11, armColor: '#b08b57' },
  { name: 'Mummy', color: '#e6dcc4', defaultColor: 0, defaultGloves: 6, armColor: '#c9b38a' },
  { name: 'Yeti', color: '#eef1ee', defaultColor: 0, defaultGloves: 12, armColor: '#8fb1c4' },
  { name: 'Jester', color: '#2f8f8a', defaultColor: 0, defaultGloves: 15, armColor: '#2f6f6a' },
  { name: 'Chef', color: '#f4f0e4', defaultColor: 0, defaultGloves: 2, armColor: '#e4dcc8' },
  { name: 'Beekeeper', color: '#d9b96a', defaultColor: 0, defaultGloves: 13, armColor: '#c9973a' },
  { name: 'Gardener', color: '#d9bf7a', defaultColor: 0, defaultGloves: 16, armColor: '#5f7a4a' },
  { name: 'Astronaut', color: '#f1eee6', defaultColor: 0, defaultGloves: 3, armColor: '#e7e4da' },
  { name: 'Android', color: '#9ba7b0', defaultColor: 0, defaultGloves: 3, armColor: '#4a6b82' },
];

export interface SkinPartDef {
  id: SkinPart;
  index: number; // index inside the Skin tuple
  label: string;
  options: SkinOption[];
}

export const SKIN_INDEX = { color: 0, gloves: 1, body: 2 } as const;

// UI order: costume first (it sets the theme), then skin tone and gloves colour (independently editable).
export const SKIN_PARTS: SkinPartDef[] = [
  { id: 'body', index: SKIN_INDEX.body, label: 'Costume', options: BODY_SKINS },
  { id: 'color', index: SKIN_INDEX.color, label: 'Skin tone', options: SKIN_COLORS },
  { id: 'gloves', index: SKIN_INDEX.gloves, label: 'Gloves color', options: GLOVES },
];

function mod(v: number, len: number): number {
  return ((Math.floor(v) % len) + len) % len;
}

/** Apply a costume together with its matched default face tone and gloves colour. */
export function selectBodySkin(_skin: Skin, bodyIdx: number): Skin {
  const body = mod(bodyIdx, BODY_SKINS.length);
  const def = BODY_SKINS[body];
  return [def.defaultColor, def.defaultGloves, body, 0];
}

export const DEFAULT_SKIN: Skin = selectBodySkin([0, 0, 0, 0], 0);

/** Coerce arbitrary input (localStorage, hello message, snapshots) into a valid Skin. */
export function sanitizeSkin(raw: unknown): Skin {
  const out: Skin = [DEFAULT_SKIN[0], DEFAULT_SKIN[1], DEFAULT_SKIN[2], 0];
  if (!Array.isArray(raw)) return out;
  const c = typeof raw[0] === 'number' && Number.isFinite(raw[0]) ? mod(raw[0], SKIN_COLORS.length) : DEFAULT_SKIN[0];
  const g = typeof raw[1] === 'number' && Number.isFinite(raw[1]) ? mod(raw[1], GLOVES.length) : DEFAULT_SKIN[1];
  const b = typeof raw[2] === 'number' && Number.isFinite(raw[2]) ? mod(raw[2], BODY_SKINS.length) : DEFAULT_SKIN[2];
  out[0] = c; out[1] = g; out[2] = b; out[3] = 0;
  return out;
}

export function cycleSkinPart(skin: Skin, partIndex: number, dir: 1 | -1): Skin {
  const def = SKIN_PARTS[partIndex];
  if (!def) return skin;
  const len = def.options.length;
  if (def.id === 'body') return selectBodySkin(skin, mod(skin[SKIN_INDEX.body] + dir, len));
  const next: Skin = [skin[0], skin[1], skin[2], 0];
  next[def.index] = mod(next[def.index] + dir, len);
  return next;
}

/** Pick a specific option for one skin part (costume picks also apply its matched theme). */
export function setSkinPart(skin: Skin, partIndex: number, valueIndex: number): Skin {
  const def = SKIN_PARTS[partIndex];
  if (!def) return skin;
  if (def.id === 'body') return selectBodySkin(skin, valueIndex);
  const next: Skin = [skin[0], skin[1], skin[2], 0];
  next[def.index] = mod(valueIndex, def.options.length);
  return next;
}
