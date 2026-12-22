// Four-corner biome definition shared by map generation and rendering.

import { WORLD_H, WORLD_W } from './config';

export const BIOME_SNOW = 0;
export const BIOME_AUTUMN = 1;
export const BIOME_VALLEY = 2;
export const BIOME_DESERT = 3;
export type BiomeId = 0 | 1 | 2 | 3;

export interface BiomeDef {
  ground: string;
  patchLight: [number, number, number];
  patchDark: [number, number, number];
  pondOuter: string;
  pondInner: string;
  pondLily: boolean;
  trees: readonly [number, number]; // TREE_PALETTES ids (2 big tree types)
}

export const BIOMES: readonly BiomeDef[] = [
  {
    ground: '#d3e2e6',
    patchLight: [255, 255, 255], patchDark: [128, 158, 176],
    pondOuter: '#9cc5d2', pondInner: '#d9eff4', pondLily: false,
    trees: [11, 13], // Frost Spruce, Snowcap Pine
  },
  {
    ground: '#b28a52',
    patchLight: [236, 198, 112], patchDark: [112, 70, 34],
    pondOuter: '#3d6266', pondInner: '#5a8f95', pondLily: true,
    trees: [2, 6], // Amber Bloom, Maple Ember
  },
  {
    ground: '#7ca45e',
    patchLight: [196, 230, 138], patchDark: [42, 82, 42],
    pondOuter: '#3f6f78', pondInner: '#5f9ba8', pondLily: true,
    trees: [10, 5], // Valley Oak, Cherry Blossom
  },
  {
    ground: '#d4b66f',
    patchLight: [255, 236, 160], patchDark: [162, 130, 66],
    pondOuter: '#3f837f', pondInner: '#67b8ae', pondLily: true,
    trees: [8, 12], // Island Palm, Golden Ginkgo
  },
];

/** Corner biome for a world position: TL snowy, TR autumn, BL flowery valley, BR desert. */
export function biomeAt(x: number, y: number): BiomeId {
  return ((x >= WORLD_W / 2 ? 1 : 0) + (y >= WORLD_H / 2 ? 2 : 0)) as BiomeId;
}
