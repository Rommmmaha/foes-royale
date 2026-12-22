// Deterministic battle-royale island layout. Server and client generate the exact same map
// (roads, city, military base, end-of-road buildings, walls, crates, trees, rocks, ponds,
// loot spots, vehicle spots) from a fixed seed.

import { PLAYER_R, WORLD_H, WORLD_W } from './config';
import { BIOMES, BIOME_AUTUMN, BIOME_SNOW, BIOME_VALLEY, biomeAt, type BiomeId } from './biomes';
import { circleBlocked, type CircleObs, type Rect } from './physics';
import { MAP_DATA } from './map-data';

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const MAP_SEED = 0x5eedbeef;
export const WALL_T = 14;
export const HOUSE_T = 28; // 2x houses get 2x thick walls
export const DOOR_W = 74;
export const ROAD_W = 170;
export const CITY_HALF = 1160;
export const BASE_SIZE = 1150;

export const BUILDING_HOUSE = 0;
export const BUILDING_SHACK = 1;
export const BUILDING_WAREHOUSE = 2;
export const BUILDING_RUIN = 3;
export const BUILDING_CITY = 4;
export const BUILDING_MILITARY = 5;
export const BUILDING_END = 6; // small loot buildings at the start/end of each road

export type LootPool = 'general' | 'road' | 'city' | 'military';

export interface Building {
  x: number;
  y: number;
  w: number;
  h: number;
  type: number;
}

export interface MapRect extends Rect {
  k: number; // 0 wall, 1 crate, 2 city wall, 3 military wall, 4 base perimeter wall
}

export interface Tree {
  x: number;
  y: number;
  r: number; // trunk collision radius (half the old 14-18 px; big canopy hides players)
  v: number; // TREE_PALETTES visual variant id (2 per biome)
  s: number; // canopy scale 0.85..1.2
}

/** Small solid ground prop (biome rock or desert cactus): full hitbox, drawn under players. */
export interface Rock {
  x: number;
  y: number;
  r: number;
  v: number; // visual variant within the biome prop set
  kind: BiomeId;
}

/** Pure visual ground decoration (4 kinds per biome, 2 variants each). */
export interface Decor {
  x: number;
  y: number;
  b: BiomeId;
  kind: number; // 0..3 within the biome
  v: number; // visual variant 0/1
  s: number;
}

export interface Pond {
  x: number;
  y: number;
  r: number;
  v: number;
}

export interface LootSpot {
  x: number;
  y: number;
  g: boolean; // gun-capable spot (eligible for the per-match gun quota; military base keeps one forced Tier 3)
  pool: LootPool;
}

export interface VehicleSpot {
  x: number;
  y: number;
  type: number; // VEHICLE_*
  ang: number;
}

export interface GameMap {
  w: number;
  h: number;
  buildings: Building[];
  walls: MapRect[];
  crates: MapRect[];
  trees: Tree[];
  rocks: Rock[];
  decor: Decor[];
  ponds: Pond[];
  lootSpots: LootSpot[];
  hotspots: { x: number; y: number }[];
  roads: { horiz: Rect; vert: Rect };
  city: Rect;
  base: Rect;
  vehicleSpots: VehicleSpot[];
  solidCircles: CircleObs[]; // blocks movement (trees, rocks, ponds)
  blockCircles: CircleObs[]; // blocks bullets (trees, rocks)
  rects: MapRect[]; // walls + crates for collision/rendering
}

export function rectCircleDist(r: Rect, cx: number, cy: number): number {
  const px = cx < r.x ? r.x : cx > r.x + r.w ? r.x + r.w : cx;
  const py = cy < r.y ? r.y : cy > r.y + r.h ? r.y + r.h : cy;
  return Math.hypot(cx - px, cy - py);
}

function rectsOverlap(a: Rect, b: Rect, pad = 0): boolean {
  return a.x - pad < b.x + b.w && a.x + a.w + pad > b.x && a.y - pad < b.y + b.h && a.y + a.h + pad > b.y;
}

export function buildMap(seed: number = MAP_SEED): GameMap {
  const rand = mulberry32(seed);
  const buildings: Building[] = [];
  const walls: MapRect[] = [];
  const crates: MapRect[] = [];
  const trees: Tree[] = [];
  const rocks: Rock[] = [];
  const decor: Decor[] = [];
  const ponds: Pond[] = [];
  const lootSpots: LootSpot[] = [];
  const hotspots: { x: number; y: number }[] = [];
  const vehicleSpots: VehicleSpot[] = [];

  const cx = WORLD_W / 2;
  const cy = WORLD_H / 2;
  const roads = {
    horiz: { x: 0, y: cy - ROAD_W / 2, w: WORLD_W, h: ROAD_W },
    vert: { x: cx - ROAD_W / 2, y: 0, w: ROAD_W, h: WORLD_H },
  };
  const city: Rect = { x: cx - CITY_HALF, y: cy - CITY_HALF, w: CITY_HALF * 2, h: CITY_HALF * 2 };
  const base: Rect = { x: WORLD_W - BASE_SIZE - 130, y: WORLD_H - BASE_SIZE - 130, w: BASE_SIZE, h: BASE_SIZE };

  const roadClear = (x: number, y: number, pad: number): boolean =>
    rectCircleDist(roads.horiz, x, y) > pad && rectCircleDist(roads.vert, x, y) > pad;
  const nearPonds = (x: number, y: number, pad: number): boolean =>
    ponds.some((p) => Math.hypot(p.x - x, p.y - y) < p.r + pad);

  // --- Ponds: one in each non-desert biome (snow ice pond, autumn pond, valley pond), never
  // in the yellow desert; outside roads, city and military base.
  for (const pb of [BIOME_SNOW, BIOME_AUTUMN, BIOME_VALLEY]) {
    const x0 = (pb & 1) ? WORLD_W / 2 : 0;
    const y0 = (pb & 2) ? WORLD_H / 2 : 0;
    for (let attempt = 0; attempt < 900; attempt++) {
      const r = 85 + Math.round(rand() * 55);
      const x = x0 + 220 + Math.round(rand() * (WORLD_W / 2 - 440));
      const y = y0 + 220 + Math.round(rand() * (WORLD_H / 2 - 440));
      if (biomeAt(x, y) !== pb) continue;
      if (!roadClear(x, y, r + 70)) continue;
      if (rectCircleDist(city, x, y) < r + 120) continue;
      if (rectCircleDist(base, x, y) < r + 100) continue;
      if (ponds.some((p) => Math.hypot(p.x - x, p.y - y) < p.r + r + 280)) continue;
      ponds.push({ x, y, r, v: ponds.length });
      break;
    }
  }

  const addRect = (x: number, y: number, w: number, h: number, k: number, list: MapRect[]): void => {
    if (w <= 0 || h <= 0) return;
    const r: MapRect = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), k };
    if (k === 1) crates.push(r);
    else walls.push(r);
    list.push(r);
  };

  /**
   * Lay out a rectangular building. `doorSides` lists sides that get a door gap
   * (0 = top, 1 = right, 2 = bottom, 3 = left); each gap is a random doorway inside its side.
   */
  const buildRoom = (
    bx: number, by: number, w: number, h: number, doorSides: number[], wallKind: number, T = WALL_T,
  ): MapRect[] => {
    const own: MapRect[] = [];
    for (let side = 0; side < 4; side++) {
      const horiz = side === 0 || side === 2;
      const len = horiz ? w : h - 2 * T;
      const startX = side === 0 || side === 2 ? bx : side === 3 ? bx + w - T : bx;
      const startY = side === 0 ? by : side === 2 ? by + h - T : by + T;
      if (!doorSides.includes(side)) {
        addRect(startX, startY, horiz ? w : T, horiz ? T : len, wallKind, own);
        continue;
      }
      const gap = Math.min(DOOR_W, len - 24);
      const slack = len - gap - 20;
      const gs = 10 + (slack > 0 ? rand() * slack : 0);
      const g1 = Math.floor(gs);
      const g2 = Math.floor(len - gs - gap);
      if (horiz) {
        addRect(startX, startY, g1, T, wallKind, own);
        addRect(startX + g1 + gap, startY, g2, T, wallKind, own);
      } else {
        addRect(startX, startY, T, g1, wallKind, own);
        addRect(startX, startY + g1 + gap, T, g2, wallKind, own);
      }
    }
    return own;
  };

  const pickSides = (minSides: number, maxSides: number): number[] => {
    const all = [0, 1, 2, 3];
    for (let i = 3; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [all[i], all[j]] = [all[j], all[i]];
    }
    const count = minSides + Math.floor(rand() * (maxSides - minSides + 1));
    return all.slice(0, count);
  };

  /** Place loot spots inside a building on a jittered grid (works for small houses too). */
  const placeInteriorLoot = (
    bx: number, by: number, w: number, h: number, ownRects: MapRect[], want: number, pool: LootPool,
    guaranteed: number,
  ): void => {
    const spots: LootSpot[] = [];
    const inset = 30;
    const innerW = Math.max(8, w - inset * 2);
    const innerH = Math.max(8, h - inset * 2);
    const cols = Math.max(1, Math.round(Math.sqrt(want * innerW / innerH)));
    const rows = Math.max(1, Math.ceil(want / cols));
    const cellW = innerW / cols;
    const cellH = innerH / rows;
    for (let k = 0; k < want; k++) {
      const ci = k % cols;
      const ri = Math.floor(k / cols);
      for (let attempt = 0; attempt < 40; attempt++) {
        const x = Math.round(bx + inset + (ci + 0.16 + rand() * 0.68) * cellW);
        const y = Math.round(by + inset + (ri + 0.16 + rand() * 0.68) * cellH);
        if (ownRects.some((r) => rectCircleDist(r, x, y) < 19)) continue;
        if (spots.some((s) => Math.hypot(s.x - x, s.y - y) < 30)) continue;
        spots.push({ x, y, g: false, pool });
        break;
      }
    }
    for (let i = 0; i < spots.length && i < guaranteed; i++) spots[i].g = true;
    for (const s of spots) lootSpots.push(s);
  };

  const bl = (x: number, y: number, w: number, h: number, type: number): Building => {
    const b: Building = { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h), type };
    buildings.push(b);
    hotspots.push({ x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h / 2) });
    return b;
  };

  const hitsBuilt = (rect: Rect, pad: number): boolean =>
    buildings.some((b) => rectsOverlap(rect, b, pad)) || rectsOverlap(rect, city, pad) || rectsOverlap(rect, base, pad) ||
    rectsOverlap(rect, roads.horiz, pad * 0.7) || rectsOverlap(rect, roads.vert, pad * 0.7) ||
    ponds.some((p) => rectCircleDist(rect, p.x, p.y) < p.r + 48);

  // --- 0-2 small loot buildings at each of the four road ends (start/end of both roads).
  const ends: { dir: 'west' | 'east' | 'north' | 'south'; count: number; sides: number[] }[] = [];
  for (const dir of ['west', 'east', 'north', 'south'] as const) {
    const count = Math.floor(rand() * 3); // 0, 1 or 2 buildings per road end
    let sides: number[];
    if (count === 0) sides = [];
    else if (count === 1) sides = [rand() < 0.5 ? -1 : 1];
    else sides = [-1, 1];
    ends.push({ dir, count, sides });
  }
  for (const end of ends) {
    for (const side of end.sides) {
      const isHouse = rand() < 0.5;
      const w = isHouse ? 320 + 2 * Math.round(rand() * 34) : 130 + Math.round(rand() * 26);
      const h = isHouse ? 276 + 2 * Math.round(rand() * 30) : 112 + Math.round(rand() * 24);
      const off = ROAD_W / 2 + 34;
      let bx = 0;
      let by = 0;
      if (end.dir === 'west' || end.dir === 'east') {
        bx = end.dir === 'west' ? 54 + Math.round(rand() * 46) : WORLD_W - 54 - w - Math.round(rand() * 46);
        by = cy + side * (off + h / 2 + Math.round(rand() * 24)) - h / 2;
      } else {
        by = end.dir === 'north' ? 54 + Math.round(rand() * 46) : WORLD_H - 54 - h - Math.round(rand() * 46);
        bx = cx + side * (off + w / 2 + Math.round(rand() * 24)) - w / 2;
      }
      bx = Math.max(40, Math.min(WORLD_W - 40 - w, Math.round(bx)));
      by = Math.max(40, Math.min(WORLD_H - 40 - h, Math.round(by)));
      const cand = { x: bx, y: by, w, h };
      if (buildings.some((b) => rectsOverlap(cand, b, 36)) || rectsOverlap(cand, city, 60) || rectsOverlap(cand, base, 60) ||
        ponds.some((p) => rectCircleDist(cand, p.x, p.y) < p.r + 40)) continue;
      const b = bl(bx, by, w, h, BUILDING_END);
      const sides2 = pickSides(1, 2);
      const own = buildRoom(b.x, b.y, b.w, b.h, sides2, 0, isHouse ? HOUSE_T : WALL_T);
      placeInteriorLoot(b.x, b.y, b.w, b.h, own, isHouse ? 4 : 3, 'general', isHouse ? 2 : 1);
    }
  }

  // --- Outer buildings on a 4x4 grid, skipping the city block and the military base block.
  const centers = [550, 2200, 3800, 5450];
  for (let iy = 0; iy < 4; iy++) {
    for (let ix = 0; ix < 4; ix++) {
      if ((ix === 1 || ix === 2) && (iy === 1 || iy === 2)) continue; // city
      if (ix === 3 && iy === 3) continue; // military base
      const gx = centers[ix];
      const gy = centers[iy];
      const roll = rand();
      let type: number;
      if (roll < 0.40) type = BUILDING_HOUSE;
      else if (roll < 0.64) type = BUILDING_SHACK;
      else if (roll < 0.82) type = BUILDING_WAREHOUSE;
      else type = BUILDING_RUIN;

      let w: number;
      let h: number;
      if (type === BUILDING_HOUSE) { w = 400 + 2 * Math.round(rand() * 40); h = 340 + 2 * Math.round(rand() * 34); }
      else if (type === BUILDING_SHACK) { w = 140 + Math.round(rand() * 28); h = 120 + Math.round(rand() * 26); }
      else if (type === BUILDING_WAREHOUSE) { w = 260 + Math.round(rand() * 50); h = 200 + Math.round(rand() * 40); }
      else { w = 190 + Math.round(rand() * 40); h = 160 + Math.round(rand() * 34); }

      let bx = Math.round(gx - w / 2);
      let by = Math.round(gy - h / 2);
      let placed = false;
      for (let attempt = 0; attempt < 20 && !placed; attempt++) {
        const tx = Math.round(gx - w / 2 + (rand() * 2 - 1) * 80);
        const ty = Math.round(gy - h / 2 + (rand() * 2 - 1) * 80);
        const rect = { x: tx, y: ty, w, h };
        if (hitsBuilt(rect, 68)) continue;
        bx = tx; by = ty; placed = true;
      }
      if (!placed) continue;

      const b = bl(bx, by, w, h, type);
      const own: MapRect[] = [];
      const sides: number[] = [];
      if (type === BUILDING_SHACK || type === BUILDING_RUIN) {
        sides.push(Math.floor(rand() * 4));
      } else if (type === BUILDING_HOUSE) {
        const a = Math.floor(rand() * 4);
        let c2 = Math.floor(rand() * 4);
        if (c2 === a) c2 = (a + 1) % 4;
        sides.push(a, c2);
      } else {
        const a = Math.floor(rand() * 4);
        if (rand() < 0.55) sides.push(a, (a + 2) % 4);
        else {
          let c2 = Math.floor(rand() * 4);
          if (c2 === a) c2 = (a + 1) % 4;
          sides.push(a, c2);
        }
      }
      const T = type === BUILDING_HOUSE ? HOUSE_T : WALL_T;
      own.push(...buildRoom(b.x, b.y, b.w, b.h, sides, 0, T));

      // Interior divider for houses: splits the house into two rooms with a doorway.
      if (type === BUILDING_HOUSE) {
        const wx = b.x + Math.round(b.w * (0.44 + rand() * 0.12));
        const y0 = b.y + T;
        const len = b.h - 2 * T;
        const gap = Math.min(96, len - 36);
        const slack = len - gap - 30;
        const gs = 14 + (slack > 0 ? rand() * slack : 0);
        const g1 = Math.floor(gs);
        const g2 = Math.floor(len - gs - gap);
        addRect(wx - Math.floor(T / 2), y0, T, g1, 0, own);
        addRect(wx - Math.floor(T / 2), y0 + g1 + gap, T, g2, 0, own);
      }

      // Crates inside warehouses make the interior interesting.
      if (type === BUILDING_WAREHOUSE) {
        const want = 2 + (rand() < 0.55 ? 1 : 0);
        let placedCrates = 0;
        for (let attempt = 0; attempt < 40 && placedCrates < want; attempt++) {
          const cw = 40;
          const rx = Math.round(b.x + 52 + rand() * (b.w - 104 - cw));
          const ry = Math.round(b.y + 52 + rand() * (b.h - 104 - cw));
          const cand: MapRect = { x: rx, y: ry, w: cw, h: cw, k: 1 };
          const clash = own.some((r) => {
            const dx = Math.max(r.x - (cand.x + cw), cand.x - (r.x + r.w), 0);
            const dy = Math.max(r.y - (cand.y + cw), cand.y - (r.y + r.h), 0);
            return Math.hypot(dx, dy) < 58;
          });
          if (clash) continue;
          own.push(cand);
          crates.push(cand);
          placedCrates++;
        }
      }

      const wantSpots = type === BUILDING_SHACK ? 2 : type === BUILDING_HOUSE ? 4 : type === BUILDING_WAREHOUSE ? 6 : 3;
      placeInteriorLoot(b.x, b.y, b.w, b.h, own, wantSpots, 'general', 1);
    }
  }

  // --- Central city: 8 square houses arranged as a four-arm windmill/pinwheel around the
  // crossroads. Each successive arm is the previous pair rotated 90° clockwise around the center
  // (building footprints swap width/height), so the two houses per arm sweep around the plaza:
  //   arm 0 (bottom/right)  -> horizontal pair right of centre, below the road
  //   arm 1 (left/bottom)   -> vertical pair below centre, left of the road
  //   arm 2 (top/left)      -> horizontal pair left of centre, above the road
  //   arm 3 (right/top)     -> vertical pair above centre, right of the road
  for (let arm = 0; arm < 4; arm++) {
    for (let j = 0; j < 2; j++) {
      const wBase = 400 + 2 * Math.round(rand() * 20); // always wider than tall in canonical form
      const hBase = 330 + 2 * Math.round(rand() * 20);
      const vertical = arm % 2 === 1;
      const w = vertical ? hBase : wBase;
      const h = vertical ? wBase : hBase;
      const near = j === 0 ? 375 : 910;
      const side = 335;
      let px: number;
      let py: number;
      if (arm === 0) { px = cx + near; py = cy + side; }
      else if (arm === 1) { px = cx - side; py = cy + near; }
      else if (arm === 2) { px = cx - near; py = cy - side; }
      else { px = cx + side; py = cy - near; }
      const bx = px - Math.round(w / 2);
      const by = py - Math.round(h / 2);
      const b = bl(bx, by, w, h, BUILDING_CITY);
      const doors = pickSides(2, 4); // boxes with 2-4 holes/doors on random sides
      const own = buildRoom(b.x, b.y, b.w, b.h, doors, 2, HOUSE_T);
      placeInteriorLoot(b.x, b.y, b.w, b.h, own, 4, 'city', 2);
    }
  }

  // --- Military base, bottom-right: walled compound with three barracks and open-ground loot.
  const baseOwn: MapRect[] = [];
  {
    const gateW = 120;
    for (let side = 0; side < 4; side++) {
      const horiz = side === 0 || side === 2;
      const len = horiz ? base.w : base.h;
      const g1 = Math.floor(44 + rand() * 130);
      const g2 = Math.floor(len - g1 - gateW - 44 - rand() * 160);
      const T = 16;
      const sx0 = horiz ? base.x : side === 3 ? base.x + base.w - T : base.x;
      const sy0 = side === 0 ? base.y : side === 2 ? base.y + base.h - T : base.y;
      if (horiz) {
        addRect(sx0, sy0, g1, T, 4, baseOwn);
        addRect(sx0 + g1 + gateW, sy0, g2, T, 4, baseOwn);
      } else {
        addRect(sx0, sy0, T, g1, 4, baseOwn);
        addRect(sx0, sy0 + g1 + gateW, T, g2, 4, baseOwn);
      }
    }
    const mil: { x: number; y: number; w: number; h: number }[] = [
      { x: base.x + 110, y: base.y + 130, w: 240, h: 150 },
      { x: base.x + 760, y: base.y + 120, w: 220, h: 170 },
      { x: base.x + 150, y: base.y + 780, w: 260, h: 150 },
    ];
    for (const m of mil) {
      const b = bl(m.x, m.y, m.w, m.h, BUILDING_MILITARY);
      const doors = pickSides(2, 2);
      const own = buildRoom(b.x, b.y, b.w, b.h, doors, 3);
      baseOwn.push(...own);
      placeInteriorLoot(b.x, b.y, b.w, b.h, own, 5, 'military', 2);
    }
    hotspots.push({ x: Math.round(base.x + base.w / 2), y: Math.round(base.y + base.h / 2) });

    // Open-ground military loot inside the compound, avoiding buildings and the perimeter.
    const openSpots: LootSpot[] = [];
    for (let attempt = 0; attempt < 500 && openSpots.length < 10; attempt++) {
      const x = Math.round(base.x + 74 + rand() * (base.w - 148));
      const y = Math.round(base.y + 74 + rand() * (base.h - 148));
      if (baseOwn.some((r) => rectCircleDist(r, x, y) < 30)) continue;
      if (buildings.some((b) => b.type === BUILDING_MILITARY && rectCircleDist(b, x, y) < 24)) continue;
      if (openSpots.some((s) => Math.hypot(s.x - x, s.y - y) < 52)) continue;
      openSpots.push({ x, y, g: openSpots.length < 2, pool: 'military' });
    }
    for (const s of openSpots) lootSpots.push(s);
    vehicleSpots.push({ x: Math.round(base.x + base.w * 0.52), y: Math.round(base.y + base.h * 0.56), type: 1, ang: -Math.PI / 2 });
  }

  // --- Roadside loot + parked vehicles along the cross roads (outside the city).
  const nearBuilt = (x: number, y: number, pad: number): boolean =>
    buildings.some((b) => rectCircleDist(b, x, y) < pad) ||
    ponds.some((p) => Math.hypot(p.x - x, p.y - y) < p.r + pad) ||
    lootSpots.some((s) => Math.hypot(s.x - x, s.y - y) < pad);
  const addRoadSpot = (x: number, y: number, pool: LootPool): void => {
    if (rectCircleDist(city, x, y) < 60) return;
    if (rectCircleDist(base, x, y) < 70) return;
    if (nearBuilt(x, y, 46)) return;
    lootSpots.push({ x: Math.round(x), y: Math.round(y), g: false, pool });
  };
  // Horizontal road shoulders.
  for (let side = -1; side <= 1; side += 2) {
    for (let x = 340; x < WORLD_W - 280; x += 280) {
      const px = x + Math.round((rand() * 2 - 1) * 80);
      const py = cy + side * (ROAD_W / 2 + 34 + Math.round(rand() * 18));
      if (rand() < 0.8) addRoadSpot(px, py, 'road');
    }
  }
  // Vertical road shoulders.
  for (let side = -1; side <= 1; side += 2) {
    for (let y = 340; y < WORLD_H - 280; y += 280) {
      const py = y + Math.round((rand() * 2 - 1) * 80);
      const px = cx + side * (ROAD_W / 2 + 34 + Math.round(rand() * 18));
      if (rand() < 0.8) addRoadSpot(px, py, 'road');
    }
  }
  // Parked vehicles: bikes and open-top jeeps on the road shoulders, outside the city.
  const nearAnyVehicle = (x: number, y: number, pad: number): boolean =>
    vehicleSpots.some((s) => Math.hypot(s.x - x, s.y - y) < pad) ||
    buildings.some((b) => rectCircleDist(b, x, y) < 58);
  let vehIdx = 0;
  for (let side = -1; side <= 1; side += 2) {
    for (let x = 560; x < WORLD_W - 420; x += 760) {
      const px = x + Math.round((rand() * 2 - 1) * 150);
      const py = cy + side * (ROAD_W / 2 + 44);
      if (Math.abs(px - cx) < CITY_HALF + 120) continue;
      if (rectCircleDist(base, px, py) < 120) continue;
      if (nearPonds(px, py, 70) || nearAnyVehicle(px, py, 140)) continue;
      vehicleSpots.push({ x: px, y: py, type: vehIdx++ % 2, ang: side > 0 ? 0 : Math.PI });
    }
  }
  for (let side = -1; side <= 1; side += 2) {
    for (let y = 560; y < WORLD_H - 420; y += 760) {
      const py = y + Math.round((rand() * 2 - 1) * 150);
      const px = cx + side * (ROAD_W / 2 + 44);
      if (Math.abs(py - cy) < CITY_HALF + 120) continue;
      if (rectCircleDist(base, px, py) < 120) continue;
      if (nearPonds(px, py, 70) || nearAnyVehicle(px, py, 140)) continue;
      vehicleSpots.push({ x: px, y: py, type: vehIdx++ % 2, ang: side > 0 ? Math.PI / 2 : -Math.PI / 2 });
    }
  }

  // --- Region-aware smaller solid props (biome rock / desert cactus): fair count per corner.
  const rockCounts: [number, number, number, number] = [0, 0, 0, 0];
  for (let attempt = 0; attempt < 12000 && rocks.length < 56; attempt++) {
    const r = 14 + Math.round(rand() * 8);
    const x = 60 + Math.round(rand() * (WORLD_W - 120));
    const y = 60 + Math.round(rand() * (WORLD_H - 120));
    const b = biomeAt(x, y);
    if (rockCounts[b] >= 14) continue;
    if (!roadClear(x, y, r + 32)) continue;
    if (rectCircleDist(city, x, y) < r + 12) continue;
    if (rectCircleDist(base, x, y) < r + 12) continue;
    if (buildings.some((bld) => rectCircleDist(bld, x, y) < r + 60)) continue;
    if (nearPonds(x, y, r + 22)) continue;
    if (rocks.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + r + 26)) continue;
    if (lootSpots.some((s) => Math.hypot(s.x - x, s.y - y) < r + 18)) continue;
    rocks.push({ x, y, r, v: Math.floor(rand() * 2), kind: b });
    rockCounts[b]++;
  }

  // --- Region-aware big trees: 2 types per corner, 40 per region, large canopies with a hitbox
  // half the old size (7-9 px) so players can partly hide under the leaves.
  const treeCounts: [number, number, number, number] = [0, 0, 0, 0];
  for (let attempt = 0; attempt < 40000 && trees.length < 160; attempt++) {
    const r = 7 + Math.round(rand() * 2);
    const x = 56 + Math.round(rand() * (WORLD_W - 112));
    const y = 56 + Math.round(rand() * (WORLD_H - 112));
    const b = biomeAt(x, y);
    if (treeCounts[b] >= 40) continue;
    if (!roadClear(x, y, r + 52)) continue;
    if (rectCircleDist(city, x, y) < r + 26) continue;
    if (rectCircleDist(base, x, y) < r + 26) continue;
    if (buildings.some((bld) => rectCircleDist(bld, x, y) < r + 60)) continue;
    if (nearPonds(x, y, r + 28)) continue;
    if (rocks.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + r + 24)) continue;
    if (trees.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + r + 112)) continue;
    if (lootSpots.some((s) => Math.hypot(s.x - x, s.y - y) < r + 16)) continue;
    const variant = BIOMES[b]!.trees[treeCounts[b] % 2]!;
    trees.push({ x, y, r, v: variant, s: 0.88 + rand() * 0.3 });
    treeCounts[b]++;
  }

  // --- General outdoor loot spots away from roads/city/base (those have themed loot).
  let outdoor = 0;
  for (let attempt = 0; attempt < 5000 && outdoor < 46; attempt++) {
    const x = 70 + Math.round(rand() * (WORLD_W - 140));
    const y = 70 + Math.round(rand() * (WORLD_H - 140));
    if (!roadClear(x, y, 52)) continue;
    if (rectCircleDist(city, x, y) < 52) continue;
    if (rectCircleDist(base, x, y) < 52) continue;
    if (buildings.some((b) => rectCircleDist(b, x, y) < 28)) continue;
    if (nearPonds(x, y, 24)) continue;
    if (rocks.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + 18)) continue;
    if (trees.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + 18)) continue;
    if (lootSpots.some((s) => Math.hypot(s.x - x, s.y - y) < 54)) continue;
    lootSpots.push({ x, y, g: false, pool: 'general' });
    outdoor++;
  }

  // --- Pure visual ground decorations: 4 kinds per region (2 variants each), kept off roads,
  // buildings, ponds, solid props and loot spots. 60 pieces per corner for a lived-in map.
  const decorCountsPerKind = [14, 10, 20, 16];
  for (let b = 0; b < 4; b++) {
    for (let kind = 0; kind < 4; kind++) {
      let placed = 0;
      const want = decorCountsPerKind[kind]!;
      for (let attempt = 0; attempt < 4000 && placed < want; attempt++) {
        const x = 48 + Math.round(rand() * (WORLD_W - 96));
        const y = 48 + Math.round(rand() * (WORLD_H - 96));
        if (biomeAt(x, y) !== b) continue;
        if (!roadClear(x, y, 26)) continue;
        if (rectCircleDist(city, x, y) < 18) continue;
        if (rectCircleDist(base, x, y) < 18) continue;
        if (buildings.some((bld) => rectCircleDist(bld, x, y) < 22)) continue;
        if (nearPonds(x, y, 18)) continue;
        if (rocks.some((o) => Math.hypot(o.x - x, o.y - y) < o.r + 16)) continue;
        if (trees.some((o) => Math.hypot(o.x - x, o.y - y) < 30)) continue;
        if (lootSpots.some((s) => Math.hypot(s.x - x, s.y - y) < 22)) continue;
        if (decor.some((d) => Math.hypot(d.x - x, d.y - y) < (kind === 1 ? 95 : 42))) continue;
        decor.push({ x, y, b: b as BiomeId, kind, v: Math.floor(rand() * 2), s: 0.85 + rand() * 0.35 });
        placed++;
      }
    }
  }

  const solidCircles: CircleObs[] = [
    ...trees.map((t) => ({ x: t.x, y: t.y, r: t.r })),
    ...rocks.map((r) => ({ x: r.x, y: r.y, r: r.r })),
    ...ponds.map((p) => ({ x: p.x, y: p.y, r: p.r })),
  ];
  const blockCircles: CircleObs[] = [
    ...trees.map((t) => ({ x: t.x, y: t.y, r: t.r })),
    ...rocks.map((r) => ({ x: r.x, y: r.y, r: r.r })),
  ];

  return {
    w: WORLD_W, h: WORLD_H, buildings, walls, crates, trees, rocks, decor, ponds, lootSpots, hotspots,
    roads, city, base, vehicleSpots, solidCircles, blockCircles, rects: [...walls, ...crates],
  };
}

export function getMap(): GameMap {
  return MAP_DATA as unknown as GameMap;
}

const deg = [0, 0.7071, 1, 0.7071, 0, -0.7071, -1, -0.7071];

/** Find the nearest walkable spot to (x, y) that fits a circle of the given radius. */
export function findFreeSpot(map: GameMap, x: number, y: number, radius: number): { x: number; y: number } {
  const pad = radius + 18;
  let nx = Math.min(WORLD_W - pad, Math.max(pad, x));
  let ny = Math.min(WORLD_H - pad, Math.max(pad, y));
  if (!circleBlocked(nx, ny, radius, map.rects, map.solidCircles)) return { x: nx, y: ny };
  for (let ring = 1; ring <= 40; ring++) {
    const dist = ring * 12;
    for (let k = 0; k < 8; k++) {
      const px = nx + deg[k] * dist;
      const py = ny + deg[(k + 2) % 8] * dist;
      if (px < pad || py < pad || px > WORLD_W - pad || py > WORLD_H - pad) continue;
      if (!circleBlocked(px, py, radius, map.rects, map.solidCircles)) return { x: px, y: py };
    }
  }
  return { x: nx, y: ny };
}

/** Landing point for a drop: clamp into bounds and nudge out of obstacles. */
export function resolveDropPoint(map: GameMap, x: number, y: number): { x: number; y: number } {
  return findFreeSpot(map, x, y, PLAYER_R + 4);
}
