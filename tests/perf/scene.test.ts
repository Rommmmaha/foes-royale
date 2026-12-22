// Deterministic scene fixture self-checks (headless Bun; no browser or wall-clock timers).
import { describe, expect, test } from 'bun:test';
import { createScene, SCENE_ACTORS, SCENE_ID, SCENE_VERSION, type SceneGame } from './scene';
import { PROTOCOL_VERSION, decodeSnapshot } from '../../src/shared/protocol';
import { MP_PLAYING, ST_ACTIVE } from '../../src/shared/config';

interface FakeGame extends SceneGame {
  texts: string[];
  binaries: Uint8Array[];
}
function fakeGame(): FakeGame {
  const texts: string[] = [];
  const binaries: Uint8Array[] = [];
  const game: FakeGame = {
    mode: 'landing',
    wantPlay: true,
    texts,
    binaries,
    onNetText(raw) { texts.push(raw); },
    onNetBinary(u8) { binaries.push(u8); },
  };
  return game;
}

describe('performance scene fixture', () => {
  test('is versioned, deterministic by seed, and builds a 16-actor snapshot', () => {
    const a = createScene(fakeGame(), { seed: 7, seconds: 1 });
    const b = createScene(fakeGame(), { seed: 7, seconds: 1 });
    const c = createScene(fakeGame(), { seed: 8, seconds: 1 });
    expect(() => createScene(fakeGame(), { version: 999 })).toThrow(/unsupported version/);
    const ga = a.game as FakeGame;
    const gb = b.game as FakeGame;
    const gc = c.game as FakeGame;
    a.begin();
    b.begin();
    c.begin();
    expect(ga.mode).toBe('playing');
    expect(ga.wantPlay).toBe(false);
    expect(ga.binaries.length).toBe(1);
    expect(ga.texts.length).toBeGreaterThan(0);
    const welcome = JSON.parse(ga.texts[0]!) as { t: string; v: number; roster: unknown[]; id: number };
    expect(welcome.t).toBe('welcome');
    expect(welcome.v).toBe(PROTOCOL_VERSION);
    expect(welcome.id).toBe(1);
    expect(welcome.roster.length).toBe(SCENE_ACTORS);
    const snap = decodeSnapshot(ga.binaries[0]!)!;
    expect(snap.players.length).toBe(SCENE_ACTORS - 1);
    expect(new Set(snap.players.map((p) => p.id)).size).toBe(SCENE_ACTORS - 1);
    expect(new Set(snap.players.map((p) => p.weapon)).size).toBe(8);
    const roster = (JSON.parse(ga.texts[0]!) as { roster: { skin: number[] }[] }).roster;
    expect(new Set(roster.map((r) => r.skin.slice(0, 3).join(','))).size).toBeGreaterThan(8);
    expect(snap.loot.length).toBe(18);
    expect(snap.vehicles.length).toBe(3);
    expect(snap.own.actors).toBe(16);
    expect(snap.own.matchPhase).toBe(MP_PLAYING);
    expect(snap.own.state).toBe(ST_ACTIVE);
    expect(Array.from(ga.binaries[0]!)).toEqual(Array.from(gb.binaries[0]!));
    expect(Array.from(ga.binaries[0]!)).not.toEqual(Array.from(gc.binaries[0]!));
    const events = ga.texts.slice(1).map((s) => (JSON.parse(s) as { t: string }));
    expect(events.some((e) => e.t === 'sh')).toBe(true);
    const info = a.info();
    expect(info.id).toBe(SCENE_ID);
    expect(info.version).toBe(SCENE_VERSION);
  });

  test('advance() emits snapshots at fixed tick boundaries and scripted FX events', () => {
    const g = fakeGame();
    const scene = createScene(g, { seed: 1, seconds: 6 });
    scene.begin();
    expect(scene.advance(49)).toBe(0);
    expect(scene.advance(1)).toBe(1);
    expect(g.binaries.length).toBe(2);
    expect(decodeSnapshot(g.binaries[1]!)!.own.tick).toBe(1001);
    // 6 s = 120 frames; frame 70 carries the scripted kill event.
    for (let i = 0; i < 400; i++) scene.advance(50);
    const types = new Set(g.texts.slice(1).map((raw) => (JSON.parse(raw) as { t: string }).t));
    expect(types.has('sh')).toBe(true);
    expect(types.has('px')).toBe(true);
    expect(types.has('sw')).toBe(true);
    expect(types.has('kill')).toBe(true);
    expect(scene.counts().actors).toBe(0); // fake game has no rendered views
    scene.reset();
    expect(scene.info().ticksEmitted).toBe(0);
  });

  test('works via net.handlers bridge and counts tolerant of field shapes', () => {
    const texts: string[] = [];
    const binaries: Uint8Array[] = [];
    const game: SceneGame = {
      net: { handlers: { onText: (raw) => texts.push(raw), onBinary: (u8) => binaries.push(u8) } },
      own: { state: ST_ACTIVE, hp: 87, matchPhase: MP_PLAYING } as never,
      snaps: [{ loot: [1, 2], vehicles: [1, 2, 3], players: [1, 2, 3] }],
      lastViewActors: [1, 2, 3],
      fx: { particles: [1, 2, 3, 4], bullets: new Map([[1, {}]]), floaters: [1] },
      renderer: { canvas: { width: 1280, height: 720 }, dpr: 1, dprCap: 1.5 },
    };
    const scene = createScene(game, { seconds: 1 });
    scene.begin();
    expect(texts.length).toBeGreaterThan(0);
    expect(binaries.length).toBe(1);
    const c = scene.counts();
    expect(c.actors).toBe(3);
    expect(c.loot).toBe(2);
    expect(c.vehicles).toBe(3);
    expect(c.particles).toBe(4);
    expect(c.bullets).toBe(1);
    expect(c.floaters).toBe(1);
    expect(c.canvasWidth).toBe(1280);
    expect(c.canvasHeight).toBe(720);
  });
});
