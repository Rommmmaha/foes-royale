import { describe, expect, test } from 'bun:test';
import {
  BTN_ATTACK, MAX_CMD_FRAME_BYTES, SNAP_HEADER, createCmdEncodeState, createPlayerViewState, decodeCmd, decodeCmdBatch, decodeCmdFrame, decodeSnapshot, encodeCmd, encodeCmdBatch, encodeCmdFrame, encodeSnapshot,
  type OwnState, type PlayerRec, type LootRec, type VehicleRec,
} from '../src/shared/protocol';
import {
  GUNS, GUN_COUNT, GUN_RARITY_TIERS, LOOT_TUNING, BOT_TUNING, ARMOR_DEFS, HEAL_CAST_MS, HEAL_CAP, HEAL_AMOUNT, LOOT, MAX_ARMOR,
  VIEW_LOCK_W, VIEW_LOCK_H, lockedViewZoom, PLAYER_R, VEHICLES, ZONE_PHASES, ZONE_START_R, WORLD_H, WORLD_W, MP_PLAYING, BASE_SPEED,
  applyArmorDamage, armorSpeedMul, stepStamina, STAMINA_MAX, STAMINA_RECOVER, STAMINA_DRAIN_PER_S, resolveRoomName, zoneShrinkDurationMs,
} from '../src/shared/config';
import {
  BODY_SKINS, DEFAULT_SKIN, GLOVES, SKIN_COLORS, SKIN_PARTS, cycleSkinPart,
  sanitizeSkin, selectBodySkin, setSkinPart,
} from '../src/shared/skin';
import { MAX_TEAM_LEN, formatNickname, sanitizeName, sanitizeTeamTag, uniqueName } from '../src/shared/names';
import { adaptiveInterpDelay, bulletReachTime, createClockOffset, eventTickAt, pickInterpFrame, resetClockOffset, updateClockOffset } from '../src/shared/interp';
import { Fx, gunBulletDims } from '../src/client/fx';
import { GUN_PRESENTATION, gunMuzzleDist } from '../src/client/guns';
import { TREE_PALETTES } from '../src/client/trees';
import { BIOMES, biomeAt } from '../src/shared/biomes';
import { buildMap, findFreeSpot, resolveDropPoint, getMap, mulberry32, HOUSE_T } from '../src/shared/mapgen';
import { circleBlocked, moveVec, pointSegmentDist, stepActor, sweepCircle, sweepRect, type Vec2 } from '../src/shared/physics';
import { WalkGrid, WALK_CELL } from '../src/server/path';
import { stepVehicle, sweepVehicleBox, vehicleBoxContact, vehicleBoxDist } from '../src/shared/vehicle';
import { SOUND_IDS, SOUNDS } from '../src/client/audio';

describe('protocol', () => {
  test('command roundtrip', () => {
    const cmd = { seq: 12345, mx: -127, my: 42, aim: 65528, buttons: BTN_ATTACK | 8 | 16, slot: 2, arg: 2 };
    const buf = encodeCmd(cmd);
    expect(buf.length).toBeGreaterThan(1);
    expect(buf.length).toBeLessThanOrEqual(MAX_CMD_FRAME_BYTES);
    expect(decodeCmd(buf)).toEqual(cmd);
  });

  test('snapshot roundtrip', () => {
    const own: OwnState = {
      tick: 4242, ackSeq: 12345, x: 1234.5, y: 5999.9, hp: 77, armor: 42, state: 2, dropMs: 0, slot: 1,
      w1: 4, w2: 5, w3: 2, w4: 6, mag1: 21, mag2: 3, mag3: 30, mag4: 7, reserveLight: 240, reserveHeavy: 180, reserveShells: 48, stim: 5,
      medkits: 2, regen: 1, kills: 7, aliveCount: 12, actors: 16, matchPhase: MP_PLAYING, matchMs: 0, zoneMsLeft: 12345,
      zonePhase: 3, zoneShrink: true, zoneCx: 3000.5, zoneCy: 2999.25, zoneCr: 950, zoneTx: 3100.75, zoneTy: 2950.5,
      zoneTr: 550, reloadMs: 950, healType: 2, healMs: 1800, vehId: 7, hasBag: true, stamina: 64, exhausted: false, slowMs: 1200,
    };
    const players: PlayerRec[] = [
      { id: 12000, x: 0, y: 6000, ang: 3.14159, hpFrac: 1, armorFrac: 0.5, state: 2, weapon: 3, slowed: false },
      { id: 2, x: 123.4, y: 567.8, ang: 0.0001, hpFrac: 0.25, armorFrac: 0, state: 1, weapon: 0, slowed: true },
    ];
    const loot: LootRec[] = [
      { id: 7, kind: 17, x: 2000, y: 2000, qty: 1, ang: 0 },
      { id: 65535, kind: 4, x: 5999, y: 1, qty: 30, ang: 2.5 },
    ];
    const vehicles: VehicleRec[] = [
      { id: 3, type: 1, x: 3000, y: 2890, ang: 1.5708, speed: -420, driverId: 9 },
      { id: 17, type: 0, x: 10, y: 5990, ang: 3.14159, speed: 0, driverId: 0 },
    ];
    const buf = encodeSnapshot({ own, players, loot, vehicles });
    expect(buf.length).toBeGreaterThan(SNAP_HEADER);
    const dec = decodeSnapshot(buf);
    expect(dec).not.toBeNull();
    const d = dec!;
    expect(d.own.tick).toBe(own.tick);
    expect(d.own.ackSeq).toBe(own.ackSeq);
    expect(Math.abs(d.own.x - own.x)).toBeLessThan(0.25);
    expect(Math.abs(d.own.y - own.y)).toBeLessThan(0.25);
    expect(d.own.hp).toBe(77);
    expect(d.own.armor).toBe(42);
    expect(d.own.state).toBe(2);
    expect(d.own.stim).toBe(5);
    expect(d.own.regen).toBe(1);
    expect(d.own.vehId).toBe(7);
    expect(d.own.w1).toBe(4);
    expect(d.own.w2).toBe(5);
    expect(d.own.w3).toBe(2);
    expect(d.own.w4).toBe(6);
    expect(d.own.mag2).toBe(3);
    expect(d.own.mag4).toBe(7);
    expect(d.own.hasBag).toBe(true);
    expect(d.own.stamina).toBe(64);
    expect(d.own.exhausted).toBe(false);
    expect(d.own.slowMs).toBe(1200); // punch slow debuff survives the snapshot round-trip
    expect(d.own.reserveShells).toBe(48);
    expect(d.own.medkits).toBe(2);
    expect(d.own.kills).toBe(7);
    expect(d.own.aliveCount).toBe(12);
    expect(d.own.matchPhase).toBe(MP_PLAYING);
    expect(d.own.zonePhase).toBe(3);
    expect(d.own.zoneShrink).toBe(true);
    expect(Math.abs(d.own.zoneCr - 950)).toBeLessThan(1);
    expect(Math.abs(d.own.zoneTr - 550)).toBeLessThan(1);
    expect(Math.abs(d.own.zoneCx - own.zoneCx)).toBeLessThan(1);
    expect(d.own.reloadMs).toBe(950);
    expect(d.own.healType).toBe(2);
    expect(d.own.healMs).toBe(1800);
    expect(d.players.length).toBe(2);
    expect(d.players[0].id).toBe(12000);
    expect(d.players[0].x).toBeCloseTo(0, 0);
    expect(d.players[0].y).toBeCloseTo(6000, 0);
    expect(d.players[0].weapon).toBe(3);
    expect(d.players[0].slowed).toBe(false);
    expect(d.players[1].slowed).toBe(true);
    expect(Math.abs(d.players[0].armorFrac - 0.5)).toBeLessThan(0.01);
    expect(d.players[1].state).toBe(1);
    expect(d.players[1].hpFrac).toBeCloseTo(0.25, 1);
    expect(d.loot.length).toBe(2);
    expect(d.loot[1].kind).toBe(4);
    expect(d.loot[1].qty).toBe(30);
    expect(d.loot[1].ang).toBeCloseTo(2.5, 1); // floor rotation survives the snapshot round-trip
    expect(d.vehicles.length).toBe(2);
    expect(d.vehicles[0]).toMatchObject({ id: 3, type: 1, speed: -420, driverId: 9 });
    expect(Math.abs(d.vehicles[0].x - 3000)).toBeLessThan(0.15);
    expect(d.vehicles[1]).toMatchObject({ id: 17, type: 0, speed: 0, driverId: 0 });
  });

  test('rejects truncated buffers', () => {
    expect(decodeCmd(new Uint8Array(3))).toBeNull();
    expect(decodeSnapshot(new Uint8Array(10))).toBeNull();
  });
});

describe('physics', () => {
  const out: Vec2 = { x: 0, y: 0 };

  test('stepActor collides with rects and slides along them', () => {
    const rects = [{ x: 100, y: 0, w: 20, h: 400 }];
    // Move right into the wall from the left: x is stopped at 100 - radius.
    stepActor(60, 100, 300, 0, 0.1, 20, rects, [], out);
    expect(out.x).toBeCloseTo(80, 5);
    expect(out.y).toBeCloseTo(100, 5);
    // Move diagonally down-right into it: x is blocked, y keeps sliding.
    stepActor(60, 100, 300, 300, 0.1, 20, rects, [], out);
    expect(out.x).toBeLessThanOrEqual(80.001);
    expect(out.y).toBeGreaterThan(120);
  });

  test('stepActor clamps to the world bounds and blocks circles', () => {
    stepActor(10, 10, -500, -500, 0.1, 20, [], [], out);
    expect(out.x).toBeGreaterThanOrEqual(20);
    expect(out.y).toBeGreaterThanOrEqual(20);
    stepActor(10, 10, 9999, 0, 1, 20, [], [], out);
    expect(out.x).toBeLessThanOrEqual(WORLD_W - 20);
    stepActor(100, 100, 200, 0, 0.1, 20, [], [{ x: 140, y: 100, r: 15 }], out);
    // Pushed out of the circle: distance from the obstacle centre >= 35.
    expect(Math.hypot(out.x - 140, out.y - 100)).toBeGreaterThanOrEqual(34.99);
  });

  test('sweepCircle and sweepRect report first hits', () => {
    expect(sweepCircle(0, 0, 100, 0, 50, 0, 10)).toBeCloseTo(0.4, 5);
    expect(sweepCircle(0, 0, 100, 0, 50, 50, 10)).toBe(-1);
    expect(sweepCircle(45, 0, 100, 0, 50, 0, 10)).toBe(0); // starts inside
    const r = { x: 40, y: -10, w: 20, h: 20 };
    expect(sweepRect(0, 0, 100, 0, r)).toBeCloseTo(0.4, 5);
    expect(sweepRect(0, 50, 100, 50, r)).toBe(-1);
    expect(sweepRect(50, 0, 100, 0, r)).toBe(0);
  });
});

describe('mapgen', () => {
  test('is deterministic and structurally sound', () => {
    const a = buildMap();
    const b = buildMap();
    expect(a.walls.length).toBe(b.walls.length);
    expect(a.trees).toEqual(b.trees);
    expect(a.lootSpots).toEqual(b.lootSpots);
    expect(WORLD_W).toBe(6000); // compact 6000 x 6000 island (2x smaller than the 12000 draft)
    expect(WORLD_H).toBe(6000);
    expect(a.walls).toEqual(b.walls);
    expect(a.vehicleSpots).toEqual(b.vehicleSpots);
    expect(a.buildings.length).toBeGreaterThan(20);
    const cityHouses = a.buildings.filter((bl) => bl.type === 4);
    const milBuildings = a.buildings.filter((bl) => bl.type === 5);
    const endBuildings = a.buildings.filter((bl) => bl.type === 6);
    expect(cityHouses.length).toBe(8);
    expect(milBuildings.length).toBe(3);
    expect(endBuildings.length).toBeLessThanOrEqual(8); // 0-2 per road end
    // No road end has more than 2 loot buildings near it.
    for (const near of [
      a.buildings.filter((bl) => bl.x < 420 && Math.abs(bl.y + bl.h / 2 - WORLD_H / 2) < 360),
      a.buildings.filter((bl) => bl.x + bl.w > WORLD_W - 420 && Math.abs(bl.y + bl.h / 2 - WORLD_H / 2) < 360),
      a.buildings.filter((bl) => bl.y < 420 && Math.abs(bl.x + bl.w / 2 - WORLD_W / 2) < 360),
      a.buildings.filter((bl) => bl.y + bl.h > WORLD_H - 420 && Math.abs(bl.x + bl.w / 2 - WORLD_W / 2) < 360),
    ]) expect(near.length).toBeLessThanOrEqual(2);
    // Roads cross through the centre on both axes; the city is centred; the base sits bottom-right.
    expect(a.roads.horiz.y + a.roads.horiz.h / 2).toBe(WORLD_H / 2);
    expect(a.roads.vert.x + a.roads.vert.w / 2).toBe(WORLD_W / 2);
    expect(a.city.x + a.city.w / 2).toBe(WORLD_W / 2);
    expect(a.city.y + a.city.h / 2).toBe(WORLD_H / 2);
    expect(a.base.x).toBeGreaterThan(WORLD_W * 0.7);
    expect(a.base.y).toBeGreaterThan(WORLD_H * 0.7);
    expect(a.base.x + a.base.w).toBeLessThanOrEqual(WORLD_W);
    expect(a.base.y + a.base.h).toBeLessThanOrEqual(WORLD_H);
    expect(a.ponds.length).toBeGreaterThanOrEqual(2);
    expect(a.rocks.length).toBeGreaterThan(40);
    expect(a.trees.length).toBeGreaterThan(100);
    expect(a.lootSpots.length).toBeGreaterThan(150);
    expect(a.vehicleSpots.length).toBeGreaterThan(6);
    // Loot pools: road = gun rolls/heals, city houses = 2 gun-capable spots each + 2 extra,
    // military base = ammo + gun-capable spots (one forced Tier 3).
    const citySpots = a.lootSpots.filter((sp) => sp.pool === 'city');
    expect(citySpots.length).toBe(cityHouses.length * 4);
    expect(citySpots.filter((sp) => sp.g).length).toBe(cityHouses.length * 2);
    expect(a.lootSpots.filter((sp) => sp.pool === 'road').length).toBeGreaterThan(20);
    expect(a.lootSpots.filter((sp) => sp.pool === 'military' && sp.g).length).toBeGreaterThanOrEqual(8);
    // City houses are boxes with 2-4 door openings on their perimeter walls (gaps in wall segments).
    for (const h of cityHouses) {
      const perim = a.walls.filter((w) => w.k === 2 && w.x >= h.x - 2 && w.y >= h.y - 2 && w.x + w.w <= h.x + h.w + 2 && w.y + w.h <= h.y + h.h + 2);
      const T = HOUSE_T;
      // An unbroken side is a single wall segment; a side with a door gap is split into 2 segments.
      const sideSegs = [
        perim.filter((w) => w.y === h.y && w.h === T).length,
        perim.filter((w) => w.x + w.w === h.x + h.w && w.w === T).length,
        perim.filter((w) => w.y + w.h === h.y + h.h && w.h === T).length,
        perim.filter((w) => w.x === h.x && w.w === T).length,
      ];
      const doors = sideSegs.filter((n) => n >= 2).length;
      expect(doors).toBeGreaterThanOrEqual(2);
      expect(doors).toBeLessThanOrEqual(4);
    }
    expect(a.buildings.every((bl) => a.lootSpots.some((s) => s.x >= bl.x && s.x <= bl.x + bl.w && s.y >= bl.y && s.y <= bl.y + bl.h))).toBe(true);
  });

  test('four corner biomes each get 2 tree types (smaller hitboxes), solid props and 4 decor kinds', () => {
    expect(biomeAt(1000, 1000)).toBe(0); // TL snowy
    expect(biomeAt(5000, 1000)).toBe(1); // TR orange autumn
    expect(biomeAt(1000, 5000)).toBe(2); // BL flowery valley
    expect(biomeAt(5000, 5000)).toBe(3); // BR yellow desert
    const m = getMap();
    for (let b = 0; b < 4; b++) {
      const trees = m.trees.filter((t) => biomeAt(t.x, t.y) === b);
      const rockProps = m.rocks.filter((r) => r.kind === b);
      const decor = m.decor.filter((d) => d.b === b);
      expect(trees.length).toBe(40);
      for (const v of BIOMES[b]!.trees) expect(trees.filter((t) => t.v === v).length).toBe(20);
      // Big canopies with a hitbox about half the old 14-18 px tree radius.
      expect(trees.every((t) => t.r >= 7 && t.r <= 9)).toBe(true);
      expect(rockProps.length).toBe(14);
      expect(rockProps.every((r) => biomeAt(r.x, r.y) === b)).toBe(true);
      if ('bushes' in m) throw new Error('bushes should be removed');
      expect([0, 1, 2, 3].every((k) => decor.some((d) => d.kind === k))).toBe(true);
    }
    // Decorations are visual only: only trees, rocks and ponds collide.
    expect(m.solidCircles.length).toBe(m.trees.length + m.rocks.length + m.ponds.length);
    expect(m.blockCircles.length).toBe(m.trees.length + m.rocks.length);
    // Every variant id used in the map is a known tree palette.
    expect(m.trees.every((t) => Object.hasOwn(TREE_PALETTES, t.v))).toBe(true);
    // Ponds: one each in snow, autumn and flowery valley — never in the yellow desert.
    expect(m.ponds.map((p) => biomeAt(p.x, p.y)).toSorted((x, y) => x - y)).toEqual([0, 1, 2]);
    // Central city houses: 2 per quadrant in a windmill/pinwheel (alternating horizontal/vertical arms).
    const city = m.buildings.filter((b) => b.type === 4);
    expect(city.length).toBe(8);
    for (const h of city) {
      const qx = h.x + h.w / 2 >= WORLD_W / 2 ? 1 : 0;
      const qy = h.y + h.h / 2 >= WORLD_H / 2 ? 2 : 0;
      expect(biomeAt(h.x + h.w / 2, h.y + h.h / 2) as number).toBe(qx + qy);
    }
    for (const q of [0, 1, 2, 3]) {
      const inQ = city.filter((h) => biomeAt(h.x + h.w / 2, h.y + h.h / 2) === q);
      expect(inQ.length).toBe(2);
      expect(inQ[0]!.w > inQ[0]!.h).toBe(q === 0 || q === 3); // alternating arms (TL/BR horizontal)
    }
  });

  test('camera view distance is locked to the 1920x1080 @ 70% browser-zoom reference', () => {
    // Reference: 1920x1080 physical screen at 70% browser zoom -> 2742.857 x 1542.857 CSS px.
    const refCssW = 1920 / 0.7;
    const refCssH = 1080 / 0.7;
    const refZoom = lockedViewZoom(refCssW, refCssH);
    expect(refZoom).toBeCloseTo(1.42, 6); // the old base-zoom clamp ceiling at that viewport
    expect(VIEW_LOCK_W).toBeCloseTo(1931.5895, 3);
    expect(VIEW_LOCK_H).toBeCloseTo(1086.5191, 3);
    expect(refCssW / refZoom).toBeCloseTo(VIEW_LOCK_W, 6);
    expect(refCssH / refZoom).toBeCloseTo(VIEW_LOCK_H, 6);
    // 16:9 at any resolution/zoom sees exactly the same world rectangle.
    for (const [w, h] of [[1920, 1080], [2560, 1440], [3840, 2160]] as const) {
      const z = lockedViewZoom(w, h);
      expect(w / z).toBeCloseTo(VIEW_LOCK_W, 6);
      expect(h / z).toBeCloseTo(VIEW_LOCK_H, 6);
    }
    // 1366x768 is a hair wider than 16:9 -> full locked width, vertical crop < 1 px.
    {
      const z = lockedViewZoom(1366, 768);
      expect(1366 / z).toBeCloseTo(VIEW_LOCK_W, 6);
      expect(768 / z).toBeLessThanOrEqual(VIEW_LOCK_H);
      expect(768 / z).toBeGreaterThan(VIEW_LOCK_H - 1);
    }
    // Wider-than-16:9 screens keep the full locked width and crop top/bottom.
    for (const [w, h] of [[2560, 1080], [3440, 1440], [1920, 800]] as const) {
      const z = lockedViewZoom(w, h);
      expect(w / z).toBeCloseTo(VIEW_LOCK_W, 6);
      expect(h / z).toBeLessThan(VIEW_LOCK_H - 10);
    }
    // Taller-than-16:9 screens keep the full locked height and crop the sides.
    for (const [w, h] of [[1280, 1024], [1024, 768], [390, 844]] as const) {
      const z = lockedViewZoom(w, h);
      expect(h / z).toBeCloseTo(VIEW_LOCK_H, 6);
      expect(w / z).toBeLessThan(VIEW_LOCK_W - 10);
    }
    // No viewport can ever see beyond the locked rectangle in either dimension.
    for (const [w, h] of [[320, 568], [800, 600], [1366, 768], [1600, 900], [5120, 1440], [5120, 2880]] as const) {
      const z = lockedViewZoom(w, h);
      expect(w / z).toBeLessThanOrEqual(VIEW_LOCK_W + 0.01);
      expect(h / z).toBeLessThanOrEqual(VIEW_LOCK_H + 0.01);
    }
  });

  test('armor, healer and gun config are consistent', () => {
    expect(MAX_ARMOR).toBe(100);
    expect(applyArmorDamage(45, 50)).toEqual({ armor: 0, hpLoss: 9.5 });
    expect(applyArmorDamage(80, 30)).toEqual({ armor: 50, hpLoss: 3 });
    expect(applyArmorDamage(0, 30)).toEqual({ armor: 0, hpLoss: 30 });
    expect(armorSpeedMul(0)).toBe(1);
    expect(armorSpeedMul(50)).toBeCloseTo(0.9, 6);
    expect(armorSpeedMul(100)).toBeCloseTo(0.8, 6);
    expect(ARMOR_DEFS.map((d) => [d.kind, d.add])).toEqual([[LOOT.ARMOR_T1, 25], [LOOT.ARMOR_T2, 50], [LOOT.ARMOR_T3, 100]]);
    expect(HEAL_AMOUNT).toEqual([0, 20, 40, 50]);
    expect(HEAL_CAP).toEqual([0, 5, 3, 2]);
    expect(HEAL_CAST_MS[3]).toBe(5000);
    expect(HEAL_CAST_MS[1]).toBeLessThan(HEAL_CAST_MS[2]);
    expect(GUNS.length).toBe(GUN_COUNT + 1);
    const names = GUNS.slice(1).map((g) => g!.name);
    for (const n of ['Glock-18', 'MP9', 'Nova', 'AK-47', 'AWP', 'Desert Eagle', 'M4A4', 'P90']) expect(names).toContain(n);
    expect(new Set(GUNS.slice(1).map((g) => g!.cat))).toEqual(new Set(['Pistol', 'SMG', 'Shotgun', 'Rifle', 'Sniper']));
    // Hitboxes follow the drawn bodies: bike 168x88 (radius 44), jeep 216x144 (1.5x, radius 72).
    expect(VEHICLES[0]).toMatchObject({ radius: 44, halfL: 84, halfW: 44 });
    expect(VEHICLES[1]).toMatchObject({ radius: 72, halfL: 108, halfW: 72 });
    // Global gun rarity tiers: 60% / 30% / 10%, with equal odds inside each tier.
    expect(GUN_RARITY_TIERS.map((t) => t.chance)).toEqual([60, 30, 10]);
    expect(GUN_RARITY_TIERS.map((t) => t.guns)).toEqual([[1, 2, 3], [4, 6, 8], [7, 5]]); // Glock/MP9/Nova, AK/Deagle/P90, M4A4/AWP
    const tierGuns = GUN_RARITY_TIERS.flatMap((t) => t.guns).toSorted((x, y) => x - y);
    expect(tierGuns).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(new Set(tierGuns).size).toBe(8);
    // Loot and bot tuning tables are sane and complete.
    expect(GUN_RARITY_TIERS.reduce((n, t) => n + t.chance, 0)).toBe(100);
    expect(LOOT_TUNING.gunSpawnQuota).toBeGreaterThan(0);
    expect(LOOT_TUNING.nonGunSkip).toBeGreaterThan(0);
    expect(LOOT_TUNING.nonGunSkip).toBeLessThan(1);
    expect(LOOT_TUNING.healSplit.stim).toBeLessThan(LOOT_TUNING.healSplit.medkit);
    expect(LOOT_TUNING.healSplit.medkit).toBeLessThan(100);
    for (const [pool, t] of Object.entries(LOOT_TUNING.poolTables)) {
      const bands = Object.values({ a: t.ammo, h: t.heal, r: t.armor }).toSorted((x, y) => x - y);
      expect(bands.every((v) => v > 0 && v <= 100), `bad bands for ${pool}`).toBe(true);
      expect(t.armor).toBeGreaterThan(85);
      expect('armorT3' in t ? t.armorT3 > 0 && t.armorT3 < 1 : true).toBe(true);
    }
    expect(BOT_TUNING.armedViewR).toBeGreaterThan(BOT_TUNING.viewR);
    expect(BOT_TUNING.medkitHp).toBeLessThan(BOT_TUNING.healHp);
    expect(BOT_TUNING.reactionMinMs).toBeLessThan(BOT_TUNING.reactionMaxMs);
    // Every gun has one presentation + sound registry entry (no silent holes when adding guns).
    for (let id = 1; id <= GUN_COUNT; id++) {
      const p = GUN_PRESENTATION[id];
      expect(p, `gun ${id} presentation`).toBeDefined();
      expect(p!.muzzleTip).toBeGreaterThan(0);
      expect(p!.kick).toBeGreaterThan(0);
      expect(p!.flash).toMatch(/^#[0-9a-f]{6}$/i);
      expect(SOUND_IDS).toContain(p!.sfx);
    }
    expect(Object.keys(GUN_PRESENTATION).map(Number).toSorted((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    // 18 loot kinds: gun kinds 1-8 + 10 non-gun kinds (3 ammo, 3 healers, 3 armor tiers, Bag).
    expect(GUN_COUNT).toBe(8);
    expect(Object.values(LOOT).toSorted((x, y) => x - y).join(',')).toBe('9,10,11,12,13,14,15,16,17,18');
    expect(ARMOR_DEFS.find((d) => d.kind === LOOT.ARMOR_T3)?.desc).toMatch(/100/);
    // Nova knockback is applied per pellet: keep the total shove (~150) instead of 150 x 8.
    expect(GUNS[3]!.knock * GUNS[3]!.pellets).toBeLessThan(200);
    // Sprint stamina: 5 s of sprinting at 20/s drains the full 100; exhaust locks sprint until 25.
    let st = STAMINA_MAX, ex = false, sprintTime = 0;
    for (let i = 0; i < 60; i++) {
      const r = stepStamina(st, ex, true, 0.1);
      st = r.stamina; ex = r.exhausted;
      if (r.sprinting) sprintTime += 0.1;
    }
    expect(st).toBe(0);
    expect(ex).toBe(true);
    expect(sprintTime).toBeCloseTo(100 / STAMINA_DRAIN_PER_S, 1);
    const blocked = stepStamina(st, ex, true, 0.1);
    expect(blocked.sprinting).toBe(false);
    expect(blocked.exhausted).toBe(true);
    let t = 0;
    while (ex && t < 20) { const r = stepStamina(st, ex, false, 0.1); st = r.stamina; ex = r.exhausted; t += 0.1; }
    expect(st).toBeGreaterThanOrEqual(STAMINA_RECOVER);
    expect(ex).toBe(false);
    expect(stepStamina(st, ex, true, 0.1).sprinting).toBe(true);
  });

  test('costume / skin tone / gloves definitions, themes, sanitising and cycling', () => {
    expect(SKIN_PARTS.map((p) => p.id)).toEqual(['body', 'color', 'gloves']);
    expect(SKIN_PARTS.map((p) => p.label)).toEqual(['Costume', 'Skin tone', 'Gloves color']);
    expect(SKIN_PARTS[0].options).toBe(BODY_SKINS);
    expect(BODY_SKINS.length).toBe(28);
    expect(BODY_SKINS.map((b) => b.name)).toEqual([
      'Recruit', 'Scout', 'Raider', 'Sentinel', 'Recon', 'Ghost', 'Juggernaut', 'Hazmat',
      'Trapper', 'Miner', 'Hussar', 'Royal Guard', 'Shinobi',
      'Monk', 'Berserker', 'Valkyrie', 'Gladiator', 'Shaman', 'Luchador',
      'Scarecrow', 'Mummy', 'Yeti', 'Jester', 'Chef', 'Beekeeper', 'Gardener', 'Astronaut', 'Android',
    ]);
    expect(SKIN_COLORS.length).toBe(8);
    expect(SKIN_COLORS[0].color).toBe('#e3c2a3');
    expect(GLOVES.length).toBe(18);
    expect(GLOVES[GLOVES.length - 1]).toEqual({ name: 'None', color: 'transparent' });
    const openArmCostumes = ['Valkyrie', 'Gladiator', 'Luchador', 'Berserker', 'Monk', 'Shaman'];
    for (const b of BODY_SKINS) {
      expect(b.defaultColor).toBe(0);
      expect(b.defaultGloves).toBeGreaterThanOrEqual(0);
      expect(b.defaultGloves).toBeLessThan(GLOVES.length);
      // Open costumes keep bare arms (skin tone); covered costumes override the arm colour.
      if (openArmCostumes.includes(b.name)) expect(b.armColor).toBeUndefined();
      else expect(b.armColor).toMatch(/^#[0-9a-f]{6}$/);
    }
    // Defaults are the theme of costume 0; sanitising coerce invalid values.
    expect(DEFAULT_SKIN).toEqual([BODY_SKINS[0].defaultColor, BODY_SKINS[0].defaultGloves, 0, 0]);
    expect(sanitizeSkin(undefined)).toEqual(DEFAULT_SKIN);
    expect(sanitizeSkin([99, -1, 2.9, 'x'])).toEqual([99 % SKIN_COLORS.length, GLOVES.length - 1, 2, 0]);
    // Selecting a costume applies its matched skin tone + gloves theme...
    const themed = selectBodySkin([0, 0, 0, 0], 2);
    expect(themed).toEqual([BODY_SKINS[2].defaultColor, BODY_SKINS[2].defaultGloves, 2, 0]);
    // ...then skin tone and gloves can be changed independently without touching the costume.
    const recolored = cycleSkinPart(themed, 1, 1);
    expect(recolored[2]).toBe(2);
    expect(recolored[0]).toBe((themed[0] + 1) % SKIN_COLORS.length);
    const regloved = cycleSkinPart(themed, 2, 1);
    expect(regloved[2]).toBe(2);
    expect(regloved[1]).toBe((themed[1] + 1) % GLOVES.length);
    // Cycling the costume part also re-applies the next costume's theme.
    const nextBody = cycleSkinPart(themed, 0, 1);
    expect(nextBody).toEqual(selectBodySkin(themed, 3));
    // Picking a skin tone or gloves from the picker leaves the costume in place.
    const pickedTone = setSkinPart(themed, 1, 4);
    expect(pickedTone).toEqual([4, themed[1], 2, 0]);
    const pickedGlove = setSkinPart(themed, 2, GLOVES.length - 1);
    expect(pickedGlove).toEqual([themed[0], GLOVES.length - 1, 2, 0]);
    // Picking a costume applies that costume's matched theme (and wraps out-of-range indices).
    expect(setSkinPart(themed, 0, 4)).toEqual(selectBodySkin(themed, 4));
    expect(setSkinPart(themed, 1, SKIN_COLORS.length + 2)).toEqual([2, themed[1], 2, 0]);
  });

  test('loot spots inside buildings are inside and not buried in walls', () => {
    const m = getMap();
    for (const s of m.lootSpots) {
      const inside = m.buildings.some((b) => s.x > b.x && s.x < b.x + b.w && s.y > b.y && s.y < b.y + b.h);
      if (!inside) continue;
      // Interior spots should have breathing room from walls/crates.
      for (const r of m.rects) {
        const px = Math.max(r.x, Math.min(s.x, r.x + r.w));
        const py = Math.max(r.y, Math.min(s.y, r.y + r.h));
        expect(Math.hypot(s.x - px, s.y - py)).toBeGreaterThan(14);
      }
    }
  });

  test('free-spot helper resolves points inside buildings and ponds', () => {
    const m = getMap();
    const pond = m.ponds[0];
    const spot = findFreeSpot(m, pond.x, pond.y, PLAYER_R + 4);
    expect(circleBlocked(spot.x, spot.y, PLAYER_R + 2, m.rects, m.solidCircles)).toBe(false);
    for (const h of m.hotspots) {
      const drop = resolveDropPoint(m, h.x, h.y);
      expect(circleBlocked(drop.x, drop.y, PLAYER_R + 2, m.rects, m.solidCircles)).toBe(false);
    }
  });

  test('bots can path from the center to buildings and loot spots', () => {
    const m = getMap();
    const walk = new WalkGrid(m);
    const cx = WORLD_W / 2;
    const cy = WORLD_H / 2;
    for (const h of m.hotspots) {
      const p = walk.findPath(m, cx, cy, h.x, h.y);
      expect(p).not.toBeNull();
      expect(p!.length).toBeGreaterThan(0);
    }
    let checked = 0;
    for (let i = 0; i < m.lootSpots.length; i += 7) {
      const s = m.lootSpots[i];
      const p = walk.findPath(m, cx, cy, s.x, s.y);
      expect(p).not.toBeNull();
      checked++;
    }
    expect(checked).toBeGreaterThan(8);
    expect(WALK_CELL).toBe(40);
  });

  test('pathfinding never returns an empty path, even for loot hugging obstacles (regression)', () => {
    const m = getMap();
    const walk = new WalkGrid(m);
    for (const s of m.lootSpots) {
      // Start right next to the target (usually the same grid cell) — this is what bots do
      // when walking up to an item that sits close to a wall or tree.
      const p = walk.findPath(m, s.x + 3, s.y - 3, s.x, s.y);
      expect(p).not.toBeNull();
      expect(p!.length).toBeGreaterThan(0);
      for (const pt of p!) {
        expect(Number.isFinite(pt.x)).toBe(true);
        expect(Number.isFinite(pt.y)).toBe(true);
      }
    }
    // Construct the exact edge case explicitly: same cell, exact goal blocked at radius 12.
    const rect = m.walls[0];
    const tx = rect.x + rect.w + 5;
    const ty = rect.y + rect.h / 2;
    expect(circleBlocked(tx, ty, 12, m.rects, m.solidCircles)).toBe(true);
    const edge = walk.findPath(m, tx, ty, tx, ty);
    expect(edge).not.toBeNull();
    expect(edge!.length).toBeGreaterThan(0);
  });

  test('tree palettes cover every biome tree variant', () => {
    expect(Object.keys(TREE_PALETTES).length).toBe(8);
    for (const b of BIOMES) {
      for (const v of b.trees) {
        const palette = TREE_PALETTES[v];
        expect(palette).toBeDefined();
        expect(palette!.length).toBe(3);
        for (const c of palette!) expect(c).toMatch(/^#[0-9a-f]{6}$/i);
      }
    }
  });

  test('zone phases shrink monotonically', () => {
    expect(ZONE_START_R).toBeGreaterThan(ZONE_PHASES[0].radius);
    for (let i = 1; i < ZONE_PHASES.length; i++) {
      expect(ZONE_PHASES[i].radius).toBeLessThan(ZONE_PHASES[i - 1].radius);
    }
  });

  test('zone shrink time uses the furthest corner distance divided by walking speed', () => {
    // Current square 1500..4500; target square x 300..700, y 2800..3200:
    // furthest corner pairs the right edge shift (4500 -> 700 = 3800 px) with the vertical shift (1300 px).
    expect(zoneShrinkDurationMs(3000, 3000, 1500, 500, 3000, 200))
      .toBeCloseTo((Math.hypot(3800, 1300) / BASE_SPEED) * 1000, 5);
  });
});


describe('names', () => {
  test('sanitizeName strips control/bidi/zero-width chars, rejects reserved/blank, keeps emoji', () => {
    expect(sanitizeName('The Storm')).toBe('');
    expect(sanitizeName('  the storm ')).toBe('');
    expect(sanitizeName('\u200b\u200b')).toBe('');
    expect(sanitizeName('<b>Roma</b>')).toBe('bRoma/b');
    expect(sanitizeName('\u202eABC')).toBe('ABC');
    expect(sanitizeName('A'.repeat(13) + '\u{1F600}')).toBe('A'.repeat(13) + '\u{1F600}');
    expect(Array.from(sanitizeName('A' + '\u{1F600}'.repeat(20))).length).toBe(14);
    expect(sanitizeName(123 as unknown as string)).toBe('');
    expect(sanitizeName({ toString: null } as unknown as string)).toBe('');
    expect(sanitizeName('  Duke   the   Great  ')).toBe('Duke the Great');
    expect(sanitizeName('!!!')).toBe('');
    expect(sanitizeName('Foefoe\u0000\u0007')).toBe('Foefoe');
    // Invisible format characters (variation selectors, soft hyphen, CGJ) are stripped.
    expect(sanitizeName('Bob\uFE0F\u00AD\u034F')).toBe('Bob');
    // Bot prefix and fake bracketed tags cannot be spoofed; reserved role names fall back.
    expect(sanitizeName('\u{1F916} Duke')).toBe('Duke');
    expect(sanitizeName('[WIN] Bob')).toBe('WIN Bob');
    expect(sanitizeName('Admin')).toBe('');
    expect(sanitizeName('Owner')).toBe('');
    // Fullwidth characters normalise to their ASCII forms.
    expect(sanitizeName('\uFF21\uFF22\uFF23')).toBe('ABC');
    // Lone surrogate (truncated emoji) is dropped rather than stored malformed.
    expect(sanitizeName('A'.repeat(13) + '\ud83d')).toBe('A'.repeat(13));
  });
  test('sanitizeTeamTag keeps at most 5 uppercase letters/digits and treats blank as no team', () => {
    expect(MAX_TEAM_LEN).toBe(5);
    expect(sanitizeTeamTag(' alpha ')).toBe('ALPHA');
    expect(sanitizeTeamTag('Team 1!')).toBe('TEAM1');
    expect(sanitizeTeamTag('abcdefgh')).toBe('ABCDE');
    expect(sanitizeTeamTag('a-b_c.d')).toBe('ABCD');
    expect(sanitizeTeamTag('!!!')).toBe('');
    expect(sanitizeTeamTag('')).toBe('');
    expect(sanitizeTeamTag(null)).toBe('');
    expect(sanitizeTeamTag(42 as unknown as string)).toBe('');
    expect(formatNickname('Alice', 'ALPHA')).toBe('[ALPHA] Alice');
    expect(formatNickname('Alice', '')).toBe('Alice');
  });
  test('resolveRoomName accepts any valid room name and folds invalid names to arena', () => {
    expect(resolveRoomName('arena')).toBe('arena');
    expect(resolveRoomName('custom')).toBe('custom');
    expect(resolveRoomName('  Custom-Room  ')).toBe('custom-room');
    expect(resolveRoomName('')).toBe('arena');
    expect(resolveRoomName('bad name')).toBe('arena');
    expect(resolveRoomName('x'.repeat(17))).toBe('arena');
    expect(resolveRoomName('a_b')).toBe('arena');
  });
  test('uniqueName adds numeric suffixes within the 14-char cap', () => {
    expect(uniqueName('Roma', new Set(['roma', 'roma 2']))).toBe('Roma 3');
    expect(uniqueName('Someone', new Set(['someone']))).toBe('Someone 2');
    // Uniqueness compares the canonical name (invisible suffix cannot sneak past "bob").
    expect(uniqueName('Bob\uFE0F', new Set(['bob']))).toBe('Bob 2');
    const long = uniqueName('Abcdefghijklmn', new Set(['abcdefghijklmn']));
    expect(Array.from(long).length).toBeLessThanOrEqual(14);
    expect(long).toBe('Abcdefghijkl 2');
  });
});

describe('protocol batches', () => {
  test('encodeCmdBatch bit-packs delta command records into one frame', () => {
    const a = { seq: 1, mx: 10, my: -10, aim: 1232, buttons: 3, slot: 1, arg: 0 };
    const b = { seq: 2, mx: -127, my: 127, aim: 65528, buttons: 16, slot: 2, arg: 2 };
    const buf = encodeCmdBatch([a, b]);
    expect(buf.length).toBeLessThanOrEqual(MAX_CMD_FRAME_BYTES);
    expect(decodeCmdBatch(buf)).toEqual([a, b]);
  });

  test('snapshot own header delta sends only changed groups and merges on decode', () => {
    const own: OwnState = {
      tick: 100, ackSeq: 1234, x: 1000, y: 2000, hp: 80, armor: 40, state: 2, dropMs: 0, slot: 1,
      w1: 4, w2: 2, w3: 0, w4: 0, mag1: 30, mag2: 30, mag3: 0, mag4: 0,
      reserveLight: 120, reserveHeavy: 60, reserveShells: 0, stim: 2, medkits: 1, regen: 0,
      kills: 1, aliveCount: 9, actors: 12, matchPhase: MP_PLAYING, matchMs: 0, zoneMsLeft: 12000,
      zonePhase: 1, zoneShrink: false, zoneCx: 3000, zoneCy: 3000, zoneCr: 1500, zoneTx: 3000, zoneTy: 3000,
      zoneTr: 950, reloadMs: 0, healType: 0, healMs: 0, vehId: 0, hasBag: false, stamina: 100,
      exhausted: false, slowMs: 0,
    };
    const full = encodeSnapshot({ own, players: [], loot: [], vehicles: [] });
    expect(full.length).toBeGreaterThan(40);
    const next: OwnState = { ...own, tick: 101, ackSeq: 1235, x: 1010, mag1: 29, zoneMsLeft: 11950 };
    const delta = encodeSnapshot({ own: next, players: [], loot: [], vehicles: [] }, own);
    expect(delta.length).toBeLessThan(25);
    const merged = decodeSnapshot(delta, own)!;
    expect(merged.own.tick).toBe(101);
    expect(merged.own.ackSeq).toBe(1235);
    expect(Math.abs(merged.own.x - 1010)).toBeLessThan(0.1);
    expect(merged.own.y).toBeCloseTo(2000, 0);
    expect(merged.own.mag1).toBe(29);
    expect(merged.own.hp).toBe(80);
    expect(merged.own.w1).toBe(4);
    expect(merged.own.zonePhase).toBe(1);
    const p: PlayerRec = {
      id: 3, slot: 0, x: 100, y: 100, ang: 0, hpFrac: 1, armorFrac: 0, state: 2, weapon: 0, slowed: false,
    };
    const base = new Map<number, PlayerRec>();
    const fullBuf = encodeSnapshot({ own, players: [p], loot: [], vehicles: [] }, null, { players: base });
    expect(base.has(3)).toBe(true);
    const view = createPlayerViewState();
    const fullDec = decodeSnapshot(fullBuf, null, view)!;
    expect(fullDec.players[0]).toMatchObject({ id: 3 });
    expect(fullDec.players[0]!.x).toBeCloseTo(100, 1);
    expect(fullDec.players[0]!.y).toBeCloseTo(100, 1);
    const moved = { ...p, x: 112, y: 100, ang: 0.5 };
    const ownNext: OwnState = { ...own, tick: 101, zoneMsLeft: own.zoneMsLeft - 50 };
    const deltaBuf = encodeSnapshot({ own: ownNext, players: [moved], loot: [], vehicles: [] }, own, { players: base });
    expect(deltaBuf.length).toBeLessThan(20);
    const mergedView = decodeSnapshot(deltaBuf, own, view)!;
    expect(mergedView.players.length).toBe(1);
    expect(mergedView.players[0]!.x).toBeCloseTo(112, 1);
    expect(mergedView.players[0]!.ang).toBeCloseTo(0.5, 1);
    // Carry op extrapolates from derived velocity for one tick.
    const carryBase = new Map<number, PlayerRec>(base);
    const moved2 = { ...moved, x: 117 };
    const carryOwn: OwnState = { ...own, tick: 102, zoneMsLeft: own.zoneMsLeft - 100 };
    const carryBuf = encodeSnapshot({ own: carryOwn, players: [moved2], loot: [], vehicles: [], farCarryIds: new Set([3]) }, ownNext, { players: carryBase });
    const carried = decodeSnapshot(carryBuf, ownNext, view)!;
    expect(carried.players[0]!.x).toBeGreaterThan(112);
  });

  test('steady command frames use implicit sequence and field deltas', () => {
    const st = createCmdEncodeState();
    const base = { seq: 1, mx: 127, my: 0, aim: 1232, buttons: BTN_ATTACK, slot: 1, arg: 0 };
    const first = encodeCmdFrame([base], st);
    expect(first.length).toBeGreaterThanOrEqual(8);
    const steady = encodeCmdFrame([{ ...base, seq: 2, aim: 1240 }, { ...base, seq: 3, aim: 1248 }], st);
    expect(steady.length).toBeLessThanOrEqual(8);
    const decoded = decodeCmdFrame(steady, 1, st.fields ? { ...st.fields, aim: 0 } : null);
    // Decode from the state after the first frame (mirrors the server's per-socket baseline).
    const st2 = createCmdEncodeState();
    const first2 = encodeCmdFrame([base], st2);
    expect(first2.length).toBe(first.length);
    const afterFirst = decodeCmdFrame(first2, 0, null)!;
    const decodedSteady = decodeCmdFrame(steady, afterFirst.nextSeq, afterFirst.fields)!;
    expect(decodedSteady.cmds.map((c) => c.seq)).toEqual([2, 3]);
    expect(decodedSteady.cmds.map((c) => c.aim)).toEqual([1240, 1248]);
    expect(decodedSteady.cmds.every((c) => c.buttons === BTN_ATTACK && c.mx === 127)).toBe(true);
    expect(decoded).not.toBeNull();
    // A two-command frame with no changed fields is a handful of bits.
    const idle = encodeCmdFrame([{ ...base, seq: 4, aim: 1248 }, { ...base, seq: 5, aim: 1248 }], st);
    expect(idle.length).toBeLessThanOrEqual(4);
  });

  test('snapshot tick wraps at 16 bits and reset frames re-anchor the timeline', () => {
    const own: OwnState = {
      tick: 65535, ackSeq: 1, x: 1000, y: 2000, hp: 80, armor: 0, state: 2, dropMs: 0, slot: 0,
      w1: 0, w2: 0, w3: 0, w4: 0, mag1: 0, mag2: 0, mag3: 0, mag4: 0,
      reserveLight: 0, reserveHeavy: 0, reserveShells: 0, stim: 0, medkits: 0, regen: 0,
      kills: 0, aliveCount: 1, actors: 1, matchPhase: MP_PLAYING, matchMs: 0, zoneMsLeft: 0,
      zonePhase: 0, zoneShrink: false, zoneCx: 3000, zoneCy: 3000, zoneCr: 3200, zoneTx: 3000, zoneTy: 3000,
      zoneTr: 1500, reloadMs: 0, healType: 0, healMs: 0, vehId: 0, hasBag: false, stamina: 100,
      exhausted: false, slowMs: 0,
    };
    const wrap = { ...own, tick: 65536 };
    const dec = decodeSnapshot(encodeSnapshot({ own: wrap, players: [], loot: [], vehicles: [] }, own), own)!;
    expect(dec.own.tick).toBe(65536);
    const resetBuf = encodeSnapshot({ own: { ...own, tick: 5 }, players: [], loot: [], vehicles: [], resetEntities: true }, own);
    const reset = decodeSnapshot(resetBuf, own)!;
    expect(reset.resetEntities).toBe(true);
    expect(reset.own.tick).toBe(5);
  });

  test('own timers decay from the snapshot tick when omitted and zone geometry extrapolates', () => {
    const own: OwnState = {
      tick: 100, ackSeq: 1, x: 1000, y: 2000, hp: 80, armor: 40, state: 2, dropMs: 0, slot: 1,
      w1: 4, w2: 2, w3: 0, w4: 0, mag1: 30, mag2: 30, mag3: 0, mag4: 0,
      reserveLight: 120, reserveHeavy: 60, reserveShells: 0, stim: 2, medkits: 1, regen: 0,
      kills: 1, aliveCount: 9, actors: 12, matchPhase: MP_PLAYING, matchMs: 0, zoneMsLeft: 5000,
      zonePhase: 1, zoneShrink: true, zoneCx: 3000, zoneCy: 3000, zoneCr: 1500, zoneTx: 3000, zoneTy: 3000,
      zoneTr: 950, reloadMs: 1000, healType: 0, healMs: 0, vehId: 0, hasBag: false, stamina: 100,
      exhausted: false, slowMs: 500,
    };
    const next: OwnState = {
      ...own, tick: 110, reloadMs: 500, slowMs: 0,
      zoneCx: 3000, zoneCy: 3000, zoneCr: 1500 - (1500 - 950) * 0.1, zoneMsLeft: 4500,
    };
    const buf = encodeSnapshot({ own: next, players: [], loot: [], vehicles: [] }, own);
    const dec = decodeSnapshot(buf, own)!;
    expect(dec.own.reloadMs).toBe(500);
    expect(dec.own.slowMs).toBe(0);
    expect(dec.own.zoneCr).toBeCloseTo(1445, 0);
    expect(dec.own.zoneMsLeft).toBe(4500);
    // A pure timer tick produces no own-state fields at all.
    const tickOnly = { ...own, tick: 101, reloadMs: 950, slowMs: 450, zoneMsLeft: 4950 };
    expect(encodeSnapshot({ own: tickOnly, players: [], loot: [], vehicles: [] }, own).length).toBeLessThan(12);
  });
});

describe('interpolation', () => {
  test('clock offset tracks the minimum over a sliding window', () => {
    const t = createClockOffset();
    expect(updateClockOffset(t, 1000, 10, 50)).toBe(500); // first sample sets the estimate directly
    expect(updateClockOffset(t, 1060, 11, 50)).toBe(500); // late packet (off 510) ignored
    expect(updateClockOffset(t, 1090, 13, 50)).toBe(440); // seeding window takes the fastest of first 3
    expect(t.samples.length).toBe(3);
    // Old samples age out of the window and the estimate keeps slewing smoothly.
    for (let k = 0; k < 12; k++) updateClockOffset(t, 4000 + k * 300, 70 + k * 6, 50, 2500);
    expect(t.samples.length).toBeLessThanOrEqual(9);
    expect(t.offset).toBeLessThanOrEqual(500);
    expect(t.offset).toBeGreaterThanOrEqual(440);
  });

  test('clock offset re-anchors on a restarted tick timeline and snaps on large jumps', () => {
    const t = createClockOffset();
    expect(updateClockOffset(t, 10_000, 200, 50)).toBe(0); // established timeline
    expect(updateClockOffset(t, 10_050, 201, 50)).toBe(0);
    // Hibernation restore: tick jumps back to 1; stale samples from the old timeline are dropped.
    expect(updateClockOffset(t, 10_100, 1, 50)).toBe(10_050);
    expect(t.samples.length).toBe(1);
    // A large discontinuity (long stall) snaps immediately instead of slewing 2 ms/snapshot.
    resetClockOffset(t);
    expect(updateClockOffset(t, 1000, 10, 50)).toBe(500);
    // 5 s later the old sample has left the window; the 3.95 s offset jump snaps at once.
    expect(updateClockOffset(t, 6000, 11, 50)).toBe(5450);
  });

  test('server-timeline tracers spawn, fly and impact on the server render clock', () => {
    const fx = new Fx();
    // Shot tick 20 (1000 ms): the tracer sits at its authoritative spawn point one tick earlier.
    fx.onServerShot({ i: 500, o: 2, w: 4, x: 100, y: 100, a: [0], q: 0 }, 1, 950);
    const b = fx.bullets.get(500);
    expect(b).toBeDefined();
    expect(fx.bulletPos(b!, 950)).toEqual({ x: 100, y: 100 });
    expect(fx.bulletPos(b!, 1000).x).toBeCloseTo(100 + GUNS[4]!.speed * 0.05, 3);
    // Authoritative impact 280 px ahead (t = 950 + 100 ms): never removed early, it lands when
    // the render clock reaches the impact point.
    fx.onProjectileGone(500, 380, 100, 960);
    fx.update(0, 980); // remote muzzle flash pops at t0, the tracer is still in flight
    expect(fx.bullets.has(500)).toBe(true);
    const beforeImpact = fx.particles.length;
    expect(beforeImpact).toBeGreaterThan(0);
    fx.update(0, 1049);
    expect(fx.bullets.has(500)).toBe(true);
    expect(fx.particles.length).toBe(beforeImpact); // no impact particles before the hit time
    fx.update(0, 1051);
    expect(fx.bullets.has(500)).toBe(false);
    expect(fx.particles.length).toBeGreaterThan(beforeImpact);
    // Remote shots flash their muzzle on the render clock; our own shots never re-flash on echo.
    const own = new Fx();
    own.onServerShot({ i: 600, o: 1, w: 4, x: 100, y: 100, a: [0], q: 5 }, 1, 1000);
    own.update(0, 1200);
    expect(own.particles.length).toBe(0);
    own.onServerShot({ i: 700, o: 2, w: 4, x: 300, y: 300, a: [0], q: 0 }, 1, 1000);
    own.update(0, 1000);
    expect(own.particles.length).toBeGreaterThan(0);
    // Remote flash spawns at the drawn muzzle (+4 px offset), not at the shooter's centre.
    const flash = own.particles.find((p) => p.kind === 3);
    expect(flash).toBeDefined();
    expect(flash!.x).toBeCloseTo(300 + gunMuzzleDist(4) + 4, 5);
    expect(flash!.y).toBeCloseTo(300, 5);
  });

  test('bullet size follows gun stats: damage/range sets thickness, speed sets length', () => {
    const d = (id: number) => gunBulletDims(id);
    // High damage + short range is wider; low damage + long range is thinner.
    expect(d(3).half).toBeGreaterThan(d(5).half); // Nova (88 dmg over 340 px) > AWP
    expect(d(5).half).toBeGreaterThan(d(6).half); // AWP (95/1400) > Deagle (42/720)
    expect(d(6).half).toBeGreaterThan(d(4).half); // Deagle > AK-47 (27/850)
    expect(d(4).half).toBeGreaterThan(d(2).half); // AK-47 > MP9 (11/500)
    expect(d(1).half).toBeGreaterThanOrEqual(d(2).half); // Glock (17/520) >= MP9
    expect(d(7).half).toBeLessThanOrEqual(d(4).half); // M4A4 (21/880) thinner than AK-47
    // 8-pellet Nova counts pellets by sqrt, so its pills stay readable instead of merging into a slab.
    expect(d(3).half).toBeCloseTo(5.95, 2);
    expect(d(3).half).toBeLessThan(7);
    // Length follows muzzle speed monotonically: AWP (4000 px/s) longest, Nova (1900) shortest.
    const byLen = [1, 2, 3, 4, 5, 6, 7, 8].toSorted((a, b) => d(a).len - d(b).len);
    expect(byLen).toEqual([3, 2, 1, 8, 6, 4, 7, 5]);
    expect(d(5).len).toBeGreaterThan(d(7).len);
    expect(d(7).len).toBeGreaterThan(d(4).len);
  });

  test('shared physics edge cases: diagonal moveVec, depenetration, segment distance', () => {
    const diag = moveVec(127, 127);
    expect(Math.hypot(diag.x, diag.y)).toBeCloseTo(1, 6);
    expect(moveVec(127, 0)).toEqual({ x: 1, y: 0 });
    const out: Vec2 = { x: 0, y: 0 };
    // Center inside a rect: pushed out through the nearest face by the actor radius.
    stepActor(110, 110, 0, 0, 0.1, 20, [{ x: 100, y: 100, w: 40, h: 40 }], [], out);
    expect(out.x).toBeCloseTo(80, 6);
    expect(out.y).toBeCloseTo(110, 6);
    // Center inside a circle: pushed out to radius + obstacle radius.
    stepActor(100, 100, 0, 0, 0.1, 20, [], [{ x: 100, y: 100, r: 15 }], out);
    expect(Math.hypot(out.x - 100, out.y - 100)).toBeCloseTo(35, 6);
    expect(pointSegmentDist(5, 5, 0, 0, 10, 0)).toBeCloseTo(5, 6);
    expect(pointSegmentDist(-5, 0, 0, 0, 10, 0)).toBeCloseTo(5, 6);
    expect(pointSegmentDist(15, 0, 0, 0, 10, 0)).toBeCloseTo(5, 6);
  });

  test('stepVehicle accelerates, brakes into reverse and coasts down', () => {
    const out: Vec2 = { x: 0, y: 0 };
    const v = { x: 1000, y: 1000, ang: 0, speed: 0 };
    stepVehicle(v, 1, 0, 0.1, 0, [], [], out);
    expect(v.speed).toBeGreaterThan(0);
    expect(v.x).toBeGreaterThan(1000);
    const forward = v.speed;
    // Braking while moving forward slows, then reverse throttle goes negative.
    stepVehicle(v, -1, 0, 0.2, 0, [], [], out);
    expect(v.speed).toBeLessThan(forward);
    stepVehicle(v, -1, 0, 0.5, 0, [], [], out);
    expect(v.speed).toBeLessThan(0);
    const reverse = v.speed;
    // Coasting decays speed and snaps tiny speeds to zero.
    stepVehicle(v, 0, 0, 0.1, 0, [], [], out);
    expect(Math.abs(v.speed)).toBeLessThan(Math.abs(reverse));
    v.speed = 2;
    stepVehicle(v, 0, 0, 0.1, 0, [], [], out);
    expect(v.speed).toBe(0);
    // Steering turns only when moving; a wall bump slows the vehicle.
    const turning = { x: 1000, y: 1000, ang: 0, speed: 300 };
    stepVehicle(turning, 0, 1, 0.1, 0, [], [], out);
    expect(turning.ang).toBeGreaterThan(0);
    const atWall = { x: 300, y: 300, ang: 0, speed: 300 };
    stepVehicle(atWall, 1, 0, 0.2, 0, [{ x: 350, y: 200, w: 200, h: 200 }], [], out);
    expect(atWall.speed).toBeLessThan(400); // bumped: 444 free acceleration would be higher
    expect(atWall.x).toBeLessThanOrEqual(307);
  });

  test('vehicle oriented hitboxes follow the drawn bodies (jeep 216x144, bike 168x88)', () => {
    const jeep = { x: 1000, y: 1000, ang: 0 };
    // Front bumper at +108 along the heading; a point 20 px ahead is 20 px from the box.
    expect(vehicleBoxDist(1, jeep, 1000 + 128, 1000)).toBeCloseTo(20, 5);
    const nose = vehicleBoxContact(1, jeep, 1000 + 128, 1000);
    expect(nose.nx).toBeCloseTo(1, 5);
    expect(nose.ny).toBeCloseTo(0, 5);
    // Inside the body (160 px is past the old 46 px centre circle, still on the 1.5x car).
    expect(vehicleBoxDist(1, jeep, 1000 + 90, 1000 + 50)).toBe(0);
    // Rotated 90 degrees the long axis is vertical: (x+84) is 12 px off the right flank.
    const turned = { x: 1000, y: 1000, ang: Math.PI / 2 };
    expect(vehicleBoxDist(1, turned, 1000 + 84, 1000)).toBeCloseTo(12, 5);
    expect(vehicleBoxContact(1, turned, 1000 + 84, 1000).nx).toBeCloseTo(1, 5);
    // Swept bullet segment hits the front bumper of the box first.
    expect(sweepVehicleBox(1, jeep, 800, 1000, 1200, 1000)).toBeCloseTo((1200 - 1000 - 108) / 400, 5);
    expect(sweepVehicleBox(1, jeep, 800, 1200, 1200, 1200)).toBe(-1);
    // Bike box is 168 x 88: handlebar width reaches 44 each side.
    expect(vehicleBoxDist(0, jeep, 1000, 1000 + 44 + 15)).toBeCloseTo(15, 5);
    expect(vehicleBoxDist(0, jeep, 1000, 1000 + 44 - 1)).toBe(0);
    expect(vehicleBoxDist(0, jeep, 1000 + 84 + 9, 1000)).toBeCloseTo(9, 5);
  });

  test('local shot tracers are adopted by the authoritative sh echo', () => {
    const fx = new Fx();
    fx.localShot(4, 100, 100, 0, 7, 1000);
    expect(fx.bullets.size).toBe(1);
    expect([...fx.bullets.keys()][0]).toBeLessThan(0);
    expect(fx.adoptLocalShot(7, { i: 500, o: 2, w: 4, x: 100, y: 100, a: [0], q: 7 })).toBe(true);
    expect(fx.bullets.has(500)).toBe(true);
    expect(fx.bullets.has(-1)).toBe(false);
    expect(fx.adoptLocalShot(7, { i: 501, o: 2, w: 4, x: 100, y: 100, a: [0], q: 7 })).toBe(false);
  });

  test('local shot tracer fans pellets and expires cleanly without an echo', () => {
    const fx = new Fx();
    fx.localShot(3, 100, 100, 0, 9, 1000); // Nova: 8 pellets
    expect(fx.bullets.size).toBe(8);
    fx.update(0, 6000);
    expect(fx.bullets.size).toBe(0);
  });

  test('eventTickAt + bulletReachTime map events and impacts onto the render timeline', () => {
    // offset = 120 ms one-way latency: an event arriving at local 2320 was sent on tick 44 (2200 ms).
    expect(eventTickAt(2320, 120, 50)).toBe(44);
    expect(eventTickAt(2311, 120, 50)).toBe(44); // +11 ms jitter still rounds to the same tick
    expect(bulletReachTime(950, 100, 100, 2800, 380, 100, 2000)).toBeCloseTo(1050, 6);
    expect(bulletReachTime(950, 100, 100, 2800, 100, 100, 2000)).toBeGreaterThan(950); // never before spawn
    expect(bulletReachTime(950, 100, 100, 2800, 99999, 100, 2000)).toBe(2000); // clamped at range expiry
  });

  test('adaptive interpolation delay reacts to jitter', () => {
    const clean = createClockOffset();
    updateClockOffset(clean, 1000, 20, 50);
    expect(adaptiveInterpDelay(clean.samples, 50)).toBe(75);
    updateClockOffset(clean, 1430, 28, 50); // off = 30, jitter spread
    expect(adaptiveInterpDelay(clean.samples, 50)).toBeGreaterThan(75);
    const wild = createClockOffset();
    updateClockOffset(wild, 1000, 20, 50);
    updateClockOffset(wild, 1700, 31, 50);
    expect(adaptiveInterpDelay(wild.samples, 50)).toBe(100);
    const pick = { a: -1, b: -1, alpha: 0 };
    const snaps = [{ tick: 10 }, { tick: 11 }];
    expect(pickInterpFrame(snaps, 10.5, 2, pick)).toBe(pick);
    expect(pick.alpha).toBeCloseTo(0.5, 5);
  });

  test('pickInterpFrame interpolates, clamps and extrapolates safely', () => {
    expect(pickInterpFrame([], 5)).toEqual({ a: -1, b: -1, alpha: 0 });
    expect(pickInterpFrame([{ tick: 10 }], 10)).toEqual({ a: 0, b: 0, alpha: 0 });
    const snaps = [{ tick: 10 }, { tick: 11 }, { tick: 12 }];
    expect(pickInterpFrame(snaps, 9)).toEqual({ a: 0, b: 0, alpha: 0 });
    expect(pickInterpFrame(snaps, 10.5).a).toBe(0);
    expect(pickInterpFrame(snaps, 10.5).b).toBe(1);
    expect(pickInterpFrame(snaps, 10.5).alpha).toBeCloseTo(0.5, 5);
    expect(pickInterpFrame(snaps, 11.25).alpha).toBeCloseTo(0.25, 5);
    const ex = pickInterpFrame(snaps, 13.5);
    expect(ex.a).toBe(1);
    expect(ex.b).toBe(2);
    expect(ex.alpha).toBeCloseTo(2.5, 5); // extrapolates at most 2 ticks past the newest snapshot
    expect(pickInterpFrame(snaps, 20).alpha).toBeCloseTo(3, 5);
  });

  test('tick-timeline interpolation stays smooth under receive jitter', () => {
    // Actor moving at 300 px/s, 20 Hz snapshots arriving with +-30 ms jitter, rendered at 60 fps.
    const tickMs = 50;
    const speed = 300;
    const jitter = 30;
    const rnd = mulberry32(0x1234abcd);
    type Snap = { tick: number; t: number; x: number };
    // A single WebSocket/TCP stream preserves order: a snapshot can be delayed but never overtake
    // the one sent before it, so arrival times are monotonic.
    const arrivals: Snap[] = [];
    let prevT = -1;
    for (let k = 0; k < 50; k++) {
      const t = Math.max(prevT + 1, 100 + k * tickMs + 40 + (rnd() * 2 - 1) * jitter);
      prevT = t;
      arrivals.push({ tick: 100 + k, t, x: (speed * k * tickMs) / 1000 });
    }
    const snaps: Snap[] = [];
    const offset = createClockOffset();
    let off = 0;
    let ai = 0;
    let lastOld: number | null = null;
    let lastNew: number | null = null;
    let oldMax = 0;
    let newMax = 0;
    let newSum = 0;
    let steps = 0;
    for (let now = 100; now < 3100; now += 1000 / 60) {
      while (ai < arrivals.length && arrivals[ai].t <= now) {
        const s = arrivals[ai++];
        snaps.push(s);
        off = updateClockOffset(offset, s.t, s.tick, tickMs);
        while (snaps.length > 8) snaps.shift();
      }
      if (snaps.length < 3) continue;
      // Old method: interpolate between snapshots by local receive time.
      const rt = now - 95;
      let A = snaps[0];
      let B = snaps[1];
      for (let i = 0; i < snaps.length - 1; i++) {
        if (snaps[i].t <= rt) { A = snaps[i]; B = snaps[i + 1]; }
      }
      const al = Math.max(0, Math.min(1, (rt - A.t) / Math.max(1, B.t - A.t)));
      const oldX = A.x + (B.x - A.x) * al;
      // New method: interpolate on the server tick timeline using the min-filtered clock offset.
      const renderTick = (now - off - 95) / tickMs;
      const pick = pickInterpFrame(snaps, renderTick);
      const nx = snaps[pick.a].x + (snaps[pick.b].x - snaps[pick.a].x) * pick.alpha;
      if (lastOld !== null && lastNew !== null) {
        oldMax = Math.max(oldMax, Math.abs(oldX - lastOld));
        const d = Math.abs(nx - lastNew);
        newMax = Math.max(newMax, d);
        newSum += d;
        steps++;
      }
      lastOld = oldX;
      lastNew = nx;
    }
    const meanStep = speed / 60; // 5 px per frame
    expect(oldMax).toBeGreaterThan(2.4 * meanStep); // receive-time jitter causes teleport steps
    expect(newMax).toBeLessThan(2.0 * meanStep); // tick timeline smooths them out
    expect(newSum / steps).toBeLessThan(1.2 * meanStep);
  });
});

describe('bot pathfinding robustness', () => {
  test('WalkGrid.blocked matches the brute-force probe for every cell', () => {
    const m = getMap();
    const walk = new WalkGrid(m);
    const cols = Math.ceil(WORLD_W / WALK_CELL);
    const rows = Math.ceil(WORLD_H / WALK_CELL);
    const inflate = Math.min(16, PLAYER_R - 8);
    let blocked = 0;
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const x = (i + 0.5) * WALK_CELL;
        const y = (j + 0.5) * WALK_CELL;
        const expected = circleBlocked(x, y, inflate, m.rects, m.solidCircles) ? 1 : 0;
        if (expected) blocked++;
        if (walk.blocked[j * cols + i] !== expected) throw new Error(`cell mismatch at ${i},${j}`);
      }
    }
    expect(blocked).toBeGreaterThan(500);
  });

  test('A* finds paths between arbitrary loot spots (no expansion-cap misses)', () => {
    const m = getMap();
    const walk = new WalkGrid(m);
    const spots = m.lootSpots.filter((_, i) => i % 5 === 0);
    let found = 0;
    for (let i = 0; i < spots.length; i++) {
      const a = spots[i];
      const b = spots[(i * 7 + 13) % spots.length];
      const path = walk.findPath(m, a.x, a.y, b.x, b.y);
      expect(path).not.toBeNull();
      expect(path!.length).toBeGreaterThan(0);
      found++;
    }
    expect(found).toBeGreaterThan(10);
  });
});



describe('game sounds', () => {
  test('all 22 sounds have valid specs', () => {
    expect(SOUND_IDS.length).toBe(22);
    expect(new Set(SOUND_IDS).size).toBe(22);
    expect(Object.keys(SOUNDS).toSorted()).toEqual([...SOUND_IDS].toSorted());
    for (const id of SOUND_IDS) {
      const spec = SOUNDS[id];
      expect(spec.length).toBeGreaterThan(0);
      for (const v of spec) {
        expect(Number.isFinite(v.f0) && Number.isFinite(v.f1) && Number.isFinite(v.dur) && Number.isFinite(v.vol)).toBe(true);
        expect(v.f0).toBeGreaterThanOrEqual(20);
        expect(v.f1).toBeGreaterThanOrEqual(20);
        expect(v.dur).toBeGreaterThan(0);
        expect(v.vol).toBeGreaterThan(0);
        expect(v.vol).toBeLessThanOrEqual(0.5);
        if (v.kind === 'osc') expect(v.wave).toBeTruthy();
        else expect(v.filter).toBeTruthy();
      }
    }
  });
});
