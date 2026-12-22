import { describe, expect, test } from 'bun:test';
import { buildMap, getMap, MAP_SEED } from '../src/shared/mapgen';
import { MAP_DATA } from '../src/shared/map-data';

describe('pre-baked map data', () => {
  test('matches buildMap() exactly', () => {
    const built = buildMap(MAP_SEED);
    expect(MAP_DATA).toEqual(built);
    expect(Object.keys(MAP_DATA).toSorted()).toEqual(Object.keys(built).toSorted());
  });

  test('getMap() returns the precomputed map without running buildMap()', () => {
    const a = getMap();
    const b = getMap();
    expect(a).toBe(b);
    expect(a).toBe(MAP_DATA as unknown as ReturnType<typeof getMap>);
    expect(a.w).toBe(6000);
    expect(a.h).toBe(6000);
    expect(a.buildings.length).toBeGreaterThan(20);
    expect(a.walls.length).toBeGreaterThan(0);
    expect(a.trees.length).toBeGreaterThan(100);
    expect(a.rocks.length).toBeGreaterThan(40);
    expect(a.lootSpots.length).toBeGreaterThan(150);
    expect(a.vehicleSpots.length).toBeGreaterThan(6);
    expect(a.rects.length).toBe(a.walls.length + a.crates.length);
    expect(a.solidCircles.length).toBe(a.trees.length + a.rocks.length + a.ponds.length);
    expect(a.blockCircles.length).toBe(a.trees.length + a.rocks.length);
  });
});
