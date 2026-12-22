import { describe, expect, test } from 'bun:test';
import {
  BTN_ATTACK, BTN_HEAL, BTN_VEHICLE, MAX_CMD_FRAME_BYTES, MSG_CMD, MSG_PING, MSG_PONG, PROTOCOL_VERSION, encodeCmdBatch, AOI_DROP_EXTRA, AOI_HALF_H, AOI_HALF_W, AMMO_CAP, DROP_MS, GUNS, LOOT, MAX_ARMOR, MAX_HP, MAX_TEAM_SIZE, MEDKIT_CAP, MP_ENDED, MP_LOBBY, MP_PLAYING, PLAYER_R, REGEN_CAP, ST_ACTIVE, ST_DROPPING, ST_QUEUED, STIM_CAP, TICK_MS, ZONE_PHASES, circleBlocked, makeArena, FakeSql, FakeSocket, join, ticks, freezeBots, activeHuman, startMatchNow, command, ADMIN_TEST_KEY, zoneShrinkDurationMs } from './arena-harness';

describe('Arena: hardening, names & fairness', () => {
  test('names are sanitised, reserved names rejected and duplicates suffixed', () => {
    const { arena } = makeArena();
    const say = (name: unknown): string => {
      const ws = new FakeSocket();
      arena.ctx.acceptWebSocket(ws);
      arena.webSocketMessage(ws, JSON.stringify({ t: 'hello', name, token: `tok_${Math.random().toString(36).slice(2, 14)}`, v: PROTOCOL_VERSION }));
      arena.stopLoop();
      return arena.actorFor(ws).name;
    };
    expect(say('The Storm')).toMatch(/^Foe\d+$/);
    expect(say('the fall')).toMatch(/^Foe\d+$/);
    expect(say('\u200b\u200b')).toMatch(/^Foe\d+$/);
    expect(say('\u202eRoma\u200b')).toBe('Roma');
    expect(say('Roma')).toBe('Roma 2');
    expect(say({ toString: null })).toMatch(/^Foe\d+$/);
    expect(say(42)).toMatch(/^Foe\d+$/);
  });

  test('malformed frames, fake pings and floods are rejected without breaking the room', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Flooder');
    // Oversized binary frame -> closed.
    arena.webSocketMessage(ws, new Uint8Array(MAX_CMD_FRAME_BYTES + 1).buffer);
    expect(ws.closed?.code).toBe(1008);

    const ws2 = join(arena, 'Pinger');
    const pongFrames = () => ws2.sent.filter((m): m is Uint8Array => typeof m !== 'string' && m[0] === MSG_PONG);
    // Wrong-length ping is ignored (never echoed).
    arena.webSocketMessage(ws2, new Uint8Array([MSG_PING, 1, 2, 3]).buffer);
    expect(pongFrames().length).toBe(0);
    // Valid ping -> pong echo.
    const ping = new Uint8Array([MSG_PING, 9, 8, 7, 6]);
    arena.webSocketMessage(ws2, ping.buffer);
    expect(pongFrames().length).toBe(1);
    // A synchronous flood exhausts the per-socket budget and closes the socket.
    for (let i = 0; i < 400 && !ws2.closed; i++) arena.webSocketMessage(ws2, ping.buffer);
    expect(ws2.closed?.code).toBe(1008);

    // Hostile JSON never throws out of the handler: non-string name / drop values are ignored.
    const ws3 = new FakeSocket();
    arena.ctx.acceptWebSocket(ws3);
    expect(() => arena.webSocketMessage(ws3, JSON.stringify({ t: 'hello', name: { toString: null }, token: 'hostile_tok_1234', v: PROTOCOL_VERSION }))).not.toThrow();
    arena.stopLoop();
    expect(arena.actorFor(ws3).name).toMatch(/^Foe\d+$/);
    expect(() => arena.webSocketMessage(ws3, '{"t":"drop","x":{"valueOf":null},"y":10}')).not.toThrow();
    expect(() => arena.webSocketMessage(ws3, 'not json at all')).not.toThrow();
    expect(() => arena.webSocketMessage(ws3, '[]')).not.toThrow();
  });

  test('batched command frames (two bit-packed records) are decoded in order', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Batcher');
    startMatchNow(arena);
    const me = arena.actorFor(ws);
    me.x = 1500; me.y = 3000; // open road: random drop spots can land against a wall
    ticks(arena, 2); // let the allowance bucket fill
    const x0 = me.x;
    const buf = encodeCmdBatch([
      { seq: 1, mx: 127, my: 0, aim: 0, buttons: 0, slot: 0, arg: 0 },
      { seq: 2, mx: 127, my: 0, aim: 0, buttons: 0, slot: 0, arg: 0 },
    ]);
    arena.webSocketMessage(ws, buf.buffer);
    arena.runTick();
    expect(me.ackSeq).toBe(2);
    expect(me.x - x0).toBeGreaterThan(10); // two 33 ms steps at 265 px/s = ~17.7 px
    expect(me.x - x0).toBeLessThan(30);
  });

  test('close codes that cannot be sent back are answered with 1000', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Closer');
    arena.webSocketClose(ws, 1005, '', false); // browser ws.close() with no status
    expect(ws.closed?.code).toBe(1000);
    expect(arena.actors.size).toBe(0);
  });

  test('melee and weapon pickup cannot reach through walls', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Brawler', 'brawler_token_1234');
    startMatchNow(arena);
    const me = arena.actorFor(ws);
    const bots = [...arena.actors.values()].filter((a: any) => a.brain !== null);
    for (const b of bots) b.brain = null; // freeze bots
    arena.loot.clear();
    // Find a horizontal wall with free space on both sides within punching reach.
    let wall: { x: number; y: number; w: number; h: number } | null = null;
    let cx = 0, yTop = 0, yBot = 0;
    for (const r of arena.map.walls) {
      if (r.h !== 14 || r.w < 80 || r.h === r.w) continue;
      const tx = r.x + r.w / 2;
      const ty = r.y - PLAYER_R - 2;
      const by = r.y + r.h + PLAYER_R + 2;
      if (circleBlocked(tx, ty, PLAYER_R - 1, arena.map.walls, arena.map.solidCircles)) continue;
      if (circleBlocked(tx, by, PLAYER_R - 1, arena.map.walls, arena.map.solidCircles)) continue;
      wall = r; cx = tx; yTop = ty; yBot = by; break;
    }
    expect(wall).not.toBeNull();
    const target = bots[0];
    me.x = cx; me.y = yTop;
    target.x = cx; target.y = yBot; target.hp = 100; target.armor = 0;
    const gap = Math.hypot(target.x - me.x, target.y - me.y);
    expect(gap).toBeLessThanOrEqual(50 + PLAYER_R); // within fist reach if walls didn't exist
    arena.doMelee(me, Math.PI / 2);
    expect(target.hp).toBe(100); // the wall blocks the punch

    // Same-side target (clear line of sight) does get hit.
    target.x = me.x + 34; target.y = me.y;
    if (!circleBlocked(target.x, target.y, 8, arena.map.walls, arena.map.solidCircles)) {
      arena.doMelee(me, 0);
      expect(target.hp).toBeLessThan(100);
    }
    target.hp = 100;
    target.x = 2000; target.y = 2000; // move it far away

    // Loot on the far side of the wall cannot be grabbed; same-side loot can.
    const farLoot = arena.spawnLoot(2, cx, wall!.y + wall!.h + 6, 30);
    arena.tryInteract(me);
    expect(arena.actorFor(ws).guns[0]).toBe(0);
    expect(arena.loot.has(farLoot.id)).toBe(true);
    arena.spawnLoot(2, cx + 12, yTop, 30);
    arena.tryInteract(me);
    expect(arena.actorFor(ws).guns[0]).toBe(2);
  });

  test('silent sockets are dropped by the liveness timeout (and keep their grace)', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Ghost', 'ghost_token_123456');
    startMatchNow(arena);
    const me = arena.actorFor(ws);
    me.lastHeardAt = Date.now() - 31_000;
    arena.runTick();
    expect(ws.closed?.code).toBe(1001);
    expect(me.ws).toBe(null);
    expect(me.detachedUntil).toBeGreaterThan(arena.time);
    expect(arena.actorFor(ws)).toBe(me);
  });

  test('hibernation restore restarts in a fresh lobby instead of jumping into a random match', () => {
    const { arena, sockets } = makeArena();
    const ws = new FakeSocket();
    ws.attachment = { id: 7, name: 'Restored', token: 'restored_token_12' };
    sockets.push(ws);
    arena.restored = false;
    arena.ensureRestored();
    arena.stopLoop();
    expect(arena.actors.size).toBe(1);
    expect(arena.matchPhase).toBe(MP_LOBBY);
    expect(arena.actorFor(ws).state).toBe(ST_QUEUED);
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_LOBBY); // no instant startMatch(): players get the countdown
    expect(arena.phaseEndsAt - arena.time).toBeGreaterThan(11_000);
  });

  test('live match checkpoint restores the room, world and player state after eviction', () => {
    const sql = new FakeSql();
    const { arena } = makeArena({ sql });
    const ws = join(arena, 'Survivor', 'survivor_token_1234');
    startMatchNow(arena);
    freezeBots(arena);
    const me = arena.actorFor(ws);
    me.x = 1500; me.y = 3000; me.hp = 63; me.armor = 25; me.guns[0] = 4; me.mags[0] = 17; me.slot = 1; me.kills = 2;
    me.cKills = 2;
    arena.spawnLoot(LOOT.MEDKIT, 1600, 3000, 1);
    arena.saveCheckpoint();
    expect(sql.checkpoint).not.toBeNull();
    // Fresh DO instance sharing the same SQLite and hibernated socket attachment.
    const { arena: restored, sockets } = makeArena({ sql });
    const ws2 = new FakeSocket();
    ws2.attachment = JSON.parse(JSON.stringify(ws.attachment));
    sockets.push(ws2);
    restored.restored = false;
    restored.ensureRestored();
    restored.stopLoop();
    expect(restored.matchPhase).toBe(MP_PLAYING);
    expect(restored.time).toBe(arena.time);
    const me2 = restored.actorFor(ws2);
    expect(me2).toBeTruthy();
    expect(me2.id).toBe(me.id);
    expect(me2.x).toBe(1500);
    expect(me2.hp).toBe(63);
    expect(me2.armor).toBe(25);
    expect(me2.guns[0]).toBe(4);
    expect(me2.mags[0]).toBe(17);
    expect(me2.kills).toBe(2);
    expect(restored.actors.size).toBe(arena.actors.size);
    expect(restored.loot.size).toBe(arena.loot.size);
    expect(restored.vehicles.size).toBe(arena.vehicles.size);
    // The restored socket resumes the same character via welcome and snapshots.
    restored.runTick();
    expect(ws2.events().some((e) => e.t === 'welcome')).toBe(false); // socket was already attached pre-eviction
    expect(ws2.lastSnap().own.state).toBe(ST_ACTIVE);
  });

  test('checkpoint rebinds a reconnecting token and clears when the match ends or is invalid', () => {
    const sql = new FakeSql();
    const { arena } = makeArena({ sql });
    const ws = join(arena, 'TokenHero', 'token_hero_123456');
    startMatchNow(arena);
    freezeBots(arena);
    const me = arena.actorFor(ws);
    me.x = 1600; me.y = 3000; me.hp = 77;
    arena.saveCheckpoint();
    // Deploy without hibernated sockets: hydrated character waits in reconnect grace.
    const { arena: restored } = makeArena({ sql });
    restored.restored = false;
    restored.ensureRestored();
    restored.stopLoop();
    expect(restored.matchPhase).toBe(MP_PLAYING);
    const back = new FakeSocket();
    restored.ctx.acceptWebSocket(back);
    restored.webSocketMessage(back, JSON.stringify({ t: 'hello', name: 'TokenHero', token: 'token_hero_123456', v: PROTOCOL_VERSION }));
    restored.stopLoop();
    const reborn = restored.actorFor(back);
    expect(reborn.id).toBe(me.id);
    expect(reborn.x).toBe(1600);
    expect(reborn.hp).toBe(77);
    // Ending the match clears the checkpoint row.
    const bots = [...restored.actors.values()].filter((q: any) => q.brain !== null);
    for (const q of bots) restored.killActor(q, reborn, 4);
    restored.runTick();
    expect(restored.matchPhase).toBe(MP_ENDED);
    expect(sql.checkpoint).toBeNull();

    // A corrupt checkpoint falls back to a fresh lobby instead of crashing restore.
    sql.checkpoint = '{not json';
    const { arena: fresh, sockets } = makeArena({ sql });
    const ws3 = new FakeSocket();
    ws3.attachment = { id: 7, name: 'Restored', token: 'restored_token_12' };
    sockets.push(ws3);
    fresh.restored = false;
    fresh.ensureRestored();
    fresh.stopLoop();
    expect(fresh.matchPhase).toBe(MP_LOBBY);
    expect(fresh.actorFor(ws3).state).toBe(ST_QUEUED);
  });

  test('career saves are additive across two sessions sharing a token', () => {
    const sql = new FakeSql();
    const a = makeArena({ sql });
    const b = makeArena({ sql });
    const wa = join(a.arena, 'Twin', 'twin_token_123456');
    const wb = join(b.arena, 'Twin', 'twin_token_123456');
    startMatchNow(a.arena);
    startMatchNow(b.arena);
    const ma = a.arena.actorFor(wa);
    const mb = b.arena.actorFor(wb);
    // First session: dies once, then wins its match.
    a.arena.damageActor(ma, 999, null, 1, 0, 0, false);
    for (const q of [...a.arena.actors.values()]) if (q.id !== ma.id && q.state === ST_ACTIVE) a.arena.killActor(q, ma, 4);
    // Note: ma is dead here, so nobody is alive -> the match ends with no winner; both sessions
    // still record matches/deaths additively.
    a.arena.runTick();
    expect(sql.rows.get('twin_token_123456')?.deaths).toBe(1);
    // Second session dies too: its delta must add to the first session's write (not overwrite it).
    b.arena.damageActor(mb, 999, null, 1, 0, 0, false);
    for (const q of [...b.arena.actors.values()]) if (q.id !== mb.id && q.state === ST_ACTIVE) b.arena.killActor(q, mb, 4);
    b.arena.runTick();
    const row = sql.rows.get('twin_token_123456')!;
    expect(row.deaths).toBe(2);
    expect(row.matches).toBe(2);
  });

  test('end event carries personal placement, damage, survival and kills', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Victor', 'victor_token_1234');
    startMatchNow(arena);
    const me = arena.actorFor(ws);
    const bots = [...arena.actors.values()].filter((a: any) => a.brain !== null);
    const victim = bots[0];
    victim.armor = 0; victim.hp = 50;
    arena.damageActor(victim, 20, me, 1, 0, 0, false); // 20 damage dealt, victim survives at 30 hp
    for (let i = 1; i < bots.length; i++) arena.killActor(bots[i], me, 4);
    arena.killActor(victim, me, 4);
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_ENDED);
    const end = ws.events().find((e) => e.t === 'end') as Record<string, unknown> | undefined;
    expect(end).toBeDefined();
    expect(end!.wid).toBe(me.id);
    expect(end!.played).toBe(true);
    expect(end!.placement).toBe(1);
    expect(end!.actors).toBe(13);
    expect(end!.yourKills).toBe(me.kills);
    expect(end!.dealt).toBeGreaterThanOrEqual(20);
    expect(end!.survivedMs).toBeGreaterThan(0);
  });

  test('placement is recorded at the moment of death', () => {
    const { arena } = makeArena();
    const a = join(arena, 'First', 'first_token_12345');
    const b = join(arena, 'Second', 'second_token_1234');
    startMatchNow(arena);
    const ma = arena.actorFor(a);
    const mb = arena.actorFor(b);
    const bots = [...arena.actors.values()].filter((q: any) => q.brain !== null);
    // 2 humans + 12 bots = 14 actors. First dies with everyone else alive -> placement 14.
    arena.killActor(ma, mb, 1);
    expect(ma.placement).toBe(14);
    expect(ma.diedAt).toBe(arena.time);
    for (const q of bots) arena.killActor(q, mb, 4);
    arena.runTick();
    const endA = a.events().find((e) => e.t === 'end') as Record<string, unknown>;
    const endB = b.events().find((e) => e.t === 'end') as Record<string, unknown>;
    expect(endA.played).toBe(true);
    expect(endA.placement).toBe(14);
    expect(endA.actors).toBe(14);
    expect(endA.yourKills).toBe(0);
    expect(endB.placement).toBe(1);
    expect(endB.yourKills).toBe(13);
  });
});
describe('Arena: lens hardening (security, netcode, skip vote)', () => {
  test('command floods cannot fast-forward fire-rate cooldowns', () => {
    const { arena, ws, me } = activeHuman();
    me.guns[0] = 8; me.mags[0] = 50; me.reserveLight = 240; me.slot = 1; // P90: 50-round mag, 0.085 s between shots
    ticks(arena, 4);
    const shots = () => ws.events().filter((e) => e.t === 'sh' && e.o === me.id).length;
    // Advance wall-clock time 50 ms per tick so the socket rate budget regenerates like real time.
    const realNow = Date.now;
    let clock = realNow();
    Date.now = () => clock;
    try {
      let seq = 0;
      for (let i = 0; i < 100; i++) {
        clock += 50;
        for (let k = 0; k < 4; k++) command(ws, arena, { seq: ++seq, buttons: BTN_ATTACK, slot: 1 });
        arena.runTick();
      }
    } finally {
      Date.now = realNow;
    }
    // 5 s of simulated time cannot fast-forward the command clock into extra shots (the older
    // non-folding queue allowed ~50; aggressive folding drains at ~20 Hz, well inside one mag).
    expect(shots()).toBeGreaterThan(20);
    expect(shots()).toBeLessThanOrEqual(51);
  });

  test('reconnecting does not reset the attack cooldown', () => {
    const { arena, ws, me } = activeHuman();
    me.guns[0] = 7; me.mags[0] = 30; me.slot = 1;
    ticks(arena, 4);
    command(ws, arena, { seq: 1, buttons: BTN_ATTACK, slot: 1 });
    arena.runTick();
    expect(ws.events().filter((e) => e.t === 'sh' && e.o === me.id).length).toBe(1);
    arena.webSocketClose(ws, 1006, '', false); // detach into the reconnect grace
    const again = new FakeSocket();
    arena.ctx.acceptWebSocket(again);
    arena.webSocketMessage(again, JSON.stringify({ t: 'hello', name: 'Hero', token: 'hero_token_123456', v: PROTOCOL_VERSION }));
    expect(arena.actorFor(again)).toBe(me);
    command(again, arena, { seq: 1, buttons: BTN_ATTACK, slot: 1 });
    arena.runTick();
    expect(again.events().filter((e) => e.t === 'sh' && e.o === me.id).length).toBe(0);
    arena.stopLoop();
  });

  test('detached humans in reconnect grace still count toward the 24-player cap', () => {
    const { arena } = makeArena();
    const first = join(arena, 'Holder', 'holder_token_12345');
    for (let i = 1; i < 24; i++) join(arena, `Cap${i}`, `cap_token_${i}_12345678`);
    startMatchNow(arena);
    const holder = arena.actorFor(first);
    expect(holder.state).toBe(ST_ACTIVE);
    arena.webSocketClose(first, 1006, '', false); // kept for reconnect: seat still occupied
    expect(holder.ws).toBe(null);
    const late = new FakeSocket();
    arena.ctx.acceptWebSocket(late);
    arena.webSocketMessage(late, JSON.stringify({ t: 'hello', name: 'Late', token: 'late_cap_token_1234', v: PROTOCOL_VERSION }));
    arena.stopLoop();
    expect(late.closed?.code).toBe(4001);
    expect(arena.actors.size).toBe(24);
  });

  test('entering or exiting a vehicle cannot cross walls', () => {
    const { arena, ws, me } = activeHuman();
    const rects = arena.map.rects, circles = arena.map.solidCircles;
    const wall = rects.find((r: any) => r.h >= 60 && r.w <= 30 &&
      !circleBlocked(r.x + 40, r.y + r.h / 2, 22, rects, circles) &&
      !circleBlocked(r.x - 110, r.y + r.h / 2, 22, rects, circles));
    expect(wall).toBeTruthy();
    const cy = wall!.y + wall!.h / 2;
    const v = [...arena.vehicles.values()][0] as any;
    v.x = wall!.x - 32; v.y = cy; v.ang = 0; v.speed = 0; v.driverId = 0;
    // Inside the building, within vehicle reach, but behind the wall: F must not pull them through.
    me.x = wall!.x + 40; me.y = cy; me.vehicleId = 0;
    command(ws, arena, { buttons: BTN_VEHICLE, slot: 0 });
    arena.runTick();
    expect(me.vehicleId).toBe(0);
    // Exiting beside a wall picks an open side reachable by line of sight, not the building interior.
    v.x = wall!.x - 32; v.y = cy; v.ang = -Math.PI / 2; v.speed = 0; v.driverId = me.id;
    me.vehicleId = v.id; me.x = v.x; me.y = v.y;
    command(ws, arena, { buttons: BTN_VEHICLE, slot: 0 });
    arena.runTick();
    expect(me.vehicleId).toBe(0);
    expect(circleBlocked(me.x, me.y, PLAYER_R, rects, circles)).toBe(false);
    expect(arena.losClear(v.x, v.y, me.x, me.y)).toBe(true);
    expect(me.x).toBeLessThan(wall!.x - 20);
  });

  test('oversized text frames and malformed command records are closed, not ignored', () => {
    const { arena } = makeArena();
    const ws = new FakeSocket();
    arena.ctx.acceptWebSocket(ws);
    arena.webSocketMessage(ws, 'x'.repeat(600));
    expect(ws.closed?.code).toBe(1008);
    const ws2 = join(arena, 'BadCmd');
    const bad = new Uint8Array(10);
    bad[0] = MSG_CMD;
    arena.webSocketMessage(ws2, bad.buffer);
    expect(ws2.closed?.code).toBe(1008);
    arena.stopLoop();
  });

  test('a bare hello does not write a career row; the first stat change inserts it', () => {
    const sql = new FakeSql();
    const { arena } = makeArena({ sql });
    const ws = join(arena, 'Ghost', 'ghost_token_123456');
    expect(sql.rows.size).toBe(0);
    expect(sql.queries.some((q) => q.toUpperCase().startsWith('INSERT INTO CAREER'))).toBe(false);
    const me = arena.actorFor(ws);
    me.cKills += 1;
    arena.saveCareer(me);
    expect(sql.rows.get('ghost_token_123456')?.kills).toBe(1);
  });

  test('shot and impact events are scoped to the AOI', () => {
    const { arena } = makeArena();
    const a = join(arena, 'NearShooter', 'near_token_123456');
    const b = join(arena, 'FarListener', 'far_token_1234567');
    startMatchNow(arena);
    freezeBots(arena);
    const qa = arena.actorFor(a), qb = arena.actorFor(b);
    qa.x = 1000; qa.y = 3000; qb.x = 4000; qb.y = 3000; // 3000 px apart (outside the view AOI)
    qa.guns[0] = 4; qa.mags[0] = 30; qa.slot = 1;
    a.sent.length = 0; b.sent.length = 0;
    command(a, arena, { buttons: BTN_ATTACK, slot: 1 });
    arena.runTick();
    expect(a.events().some((e) => e.t === 'sh')).toBe(true);
    expect(b.events().some((e) => e.t === 'sh')).toBe(false);
    for (let i = 0; i < 12; i++) arena.runTick(); // bullet reaches the end of its range
    expect(a.events().some((e) => e.t === 'px')).toBe(true);
    expect(b.events().some((e) => e.t === 'px')).toBe(false);
    // Same shot heard when the listener stands inside the AOI.
    qb.x = 2000; qb.y = 3000;
    qa.mags[0] = 30;
    qa.nextGunAttackAt.fill(0);
    b.sent.length = 0;
    command(a, arena, { buttons: BTN_ATTACK, slot: 1 });
    arena.runTick();
    expect(b.events().some((e) => e.t === 'sh')).toBe(true);
  });

  test('normal snapshots use the locked-view rectangle AOI (culling players, loot, vehicles and events outside it)', () => {
    const { arena } = makeArena();
    const viewer = join(arena, 'Viewer', 'viewer_token_123456');
    const target = join(arena, 'Target', 'target_token_123456');
    startMatchNow(arena);
    freezeBots(arena);
    const me = arena.actorFor(viewer);
    const other = arena.actorFor(target);
    me.x = 3000; me.y = 3000;
    // Only the two test actors stay in snapshots; clear world loot/vehicles so positions are controlled.
    for (const q of arena.actors.values()) if (q.id !== me.id && q.id !== other.id) q.state = ST_QUEUED;
    arena.loot.clear();
    arena.vehicles.clear();
    const take = () => { viewer.sent.length = 0; arena.runTick(); return viewer.lastSnap(); };
    const seesActor = (snap: ReturnType<typeof take>) => snap.players.some((p) => p.id === other.id);

    // Inside the new rectangle: sent.
    other.state = ST_ACTIVE;
    other.x = me.x + Math.floor(AOI_HALF_W); other.y = me.y;
    expect(seesActor(take())).toBe(true);
    other.x = me.x; other.y = me.y + Math.floor(AOI_HALF_H);
    expect(seesActor(take())).toBe(true);
    // 1400 px on one axis was inside the old 1450 px circle but is outside the new rectangle.
    other.x = me.x + 1400; other.y = me.y;
    expect(seesActor(take())).toBe(false);
    other.x = me.x; other.y = me.y + 1000;
    expect(seesActor(take())).toBe(false);
    other.x = me.x + 4000; other.y = me.y;

    // Loot uses the same rectangle.
    const lootInW = arena.spawnLoot(LOOT.MEDKIT, me.x + 1300, me.y, 1);
    const lootOutW = arena.spawnLoot(LOOT.MEDKIT, me.x + 1310, me.y, 1);
    const lootInH = arena.spawnLoot(LOOT.MEDKIT, me.x, me.y + 800, 1);
    const lootOutH = arena.spawnLoot(LOOT.MEDKIT, me.x, me.y + 810, 1);
    let snap = take();
    let ids = new Set(snap.loot.map((l) => l.id));
    expect(ids.has(lootInW.id)).toBe(true);
    expect(ids.has(lootOutW.id)).toBe(false);
    expect(ids.has(lootInH.id)).toBe(true);
    expect(ids.has(lootOutH.id)).toBe(false);

    // Vehicles use the same rectangle.
    arena.vehicles.set(25, { id: 25, type: 1, x: me.x + 1300, y: me.y, ang: 0, speed: 0, driverId: 0 });
    arena.vehicles.set(26, { id: 26, type: 1, x: me.x + 1310, y: me.y, ang: 0, speed: 0, driverId: 0 });
    arena.vehicles.set(27, { id: 27, type: 1, x: me.x, y: me.y + 800, ang: 0, speed: 0, driverId: 0 });
    arena.vehicles.set(28, { id: 28, type: 1, x: me.x, y: me.y + 810, ang: 0, speed: 0, driverId: 0 });
    snap = take();
    ids = new Set(snap.vehicles.map((v) => v.id));
    expect(ids.has(25)).toBe(true);
    expect(ids.has(26)).toBe(false);
    expect(ids.has(27)).toBe(true);
    expect(ids.has(28)).toBe(false);

    // Dropping actors render upward from their landing spot: only the downward side gets extra room.
    other.state = ST_DROPPING;
    other.dropUntil = arena.time + DROP_MS;
    other.x = me.x; other.y = me.y + Math.floor(AOI_HALF_H) + 200;
    expect(seesActor(take())).toBe(true);
    other.y = me.y - (Math.floor(AOI_HALF_H) + 200);
    expect(seesActor(take())).toBe(false);
    other.y = me.y + Math.floor(AOI_HALF_H) + AOI_DROP_EXTRA + 20;
    expect(seesActor(take())).toBe(false);

    // Shot events use the same rectangle: a listener 1400 px away on one axis is now culled.
    other.state = ST_ACTIVE;
    other.x = me.x + 1400; other.y = me.y;
    me.guns[0] = 4; me.mags[0] = 30; me.slot = 1; me.nextGunAttackAt.fill(0);
    target.sent.length = 0;
    command(viewer, arena, { buttons: BTN_ATTACK, slot: 1 });
    arena.runTick();
    expect(target.events().some((e) => e.t === 'sh')).toBe(false);
    other.x = me.x + 1300; me.mags[0] = 30; me.nextGunAttackAt.fill(0); target.sent.length = 0;
    command(viewer, arena, { buttons: BTN_ATTACK, slot: 1 });
    arena.runTick();
    expect(target.events().some((e) => e.t === 'sh')).toBe(true);
  });

  test('admin mode requires the server secret and grants full-world snapshots; normal players stay AOI-culled', () => {
    const { arena } = makeArena();
    const normal = join(arena, 'Normal', 'normal_token_123456');
    const admin = join(arena, 'Admin', 'admin_token_1234567', { admin: ADMIN_TEST_KEY });
    const wrong = join(arena, 'WrongKey', 'wrong_token_1234567', { admin: 'nope' });
    startMatchNow(arena);
    freezeBots(arena);
    const qn = arena.actorFor(normal), qa = arena.actorFor(admin), qw = arena.actorFor(wrong);
    qn.x = 1000; qn.y = 3000; qa.x = 4000; qa.y = 3000; qw.x = 4200; qw.y = 3000;
    expect(qa.admin).toBe(true);
    expect(qn.admin).toBe(false);
    expect(qw.admin).toBe(false);

    normal.sent.length = 0; admin.sent.length = 0; wrong.sent.length = 0;
    arena.runTick();
    const normalSnap = normal.lastSnap();
    const adminSnap = admin.lastSnap();
    // Normal view AOI: the normal player at x=1000 cannot see the admin 3000 px away.
    expect(normalSnap.players.some((p) => p.id === qa.id)).toBe(false);
    // Admin sees every other active/dropping actor, every loot item and every vehicle on the map.
    expect(adminSnap.players.some((p) => p.id === qn.id)).toBe(true);
    expect(adminSnap.players.some((p) => p.id === qw.id)).toBe(true);
    const inWorld = [...arena.actors.values()].filter((q: any) => q.id !== qa.id && (q.state === ST_ACTIVE || q.state === ST_DROPPING)).length;
    expect(adminSnap.players.length).toBe(inWorld);
    expect(adminSnap.loot.length).toBe(arena.loot.size);
    expect(adminSnap.vehicles.length).toBe(arena.vehicles.size);
    expect(adminSnap.loot.length).toBeGreaterThan(normalSnap.loot.length);
    expect(wrong.lastSnap().players.some((p) => p.id === qn.id)).toBe(false); // still AOI-culled

    // Live toggle: the admin message flips the flag without reconnecting; wrong keys turn it off.
    wrong.sent.length = 0;
    arena.webSocketMessage(wrong, JSON.stringify({ t: 'admin', key: ADMIN_TEST_KEY }));
    arena.stopLoop();
    expect(qw.admin).toBe(true);
    expect(wrong.events().some((e) => e.t === 'admin' && e.on === true && e.ok === true)).toBe(true);
    arena.runTick();
    expect(wrong.lastSnap().players.some((p) => p.id === qn.id)).toBe(true); // 3200 px away, still sent
    wrong.sent.length = 0;
    arena.webSocketMessage(wrong, JSON.stringify({ t: 'admin', key: 'nope' }));
    arena.stopLoop();
    expect(qw.admin).toBe(false);
    expect(wrong.events().some((e) => e.t === 'admin' && e.on === false && e.ok === false)).toBe(true);
    arena.runTick();
    expect(wrong.lastSnap().players.some((p) => p.id === qn.id)).toBe(false);
    // No server secret configured -> admin mode is disabled for every key.
    const { arena: locked } = makeArena({ adminKey: '' });
    const lw = join(locked, 'Locked', 'locked_token_1234567', { admin: '' });
    expect(locked.actorFor(lw).admin).toBe(false);

    // Shot and impact events reach the far-away admin (3000 px from the shooter), while the
    // normal far listener at x=4200 stays AOI-culled.
    qn.guns[0] = 4; qn.mags[0] = 30; qn.slot = 1;
    normal.sent.length = 0; admin.sent.length = 0; wrong.sent.length = 0;
    command(normal, arena, { buttons: BTN_ATTACK, slot: 1 });
    arena.runTick();
    expect(normal.events().some((e) => e.t === 'sh')).toBe(true);
    expect(admin.events().some((e) => e.t === 'sh')).toBe(true);
    expect(wrong.events().some((e) => e.t === 'sh')).toBe(false);
    for (let i = 0; i < 12; i++) arena.runTick(); // bullet reaches the end of its range
    expect(normal.events().some((e) => e.t === 'px')).toBe(true);
    expect(admin.events().some((e) => e.t === 'px')).toBe(true);
    expect(wrong.events().some((e) => e.t === 'px')).toBe(false);
  });

  test('admin invulnerability toggle is admin-only, blocks all damage/effects, and clears with admin off', () => {
    const { arena } = makeArena();
    const normal = join(arena, 'Normal', 'invuln_normal_12345');
    const admin = join(arena, 'Admin', 'invuln_admin_123456', { admin: ADMIN_TEST_KEY });
    startMatchNow(arena);
    freezeBots(arena);
    const n = arena.actorFor(normal), ad = arena.actorFor(admin);
    n.state = ST_ACTIVE; ad.state = ST_ACTIVE; n.x = 3000; n.y = 3000; ad.x = 3050; ad.y = 3000;
    n.hp = 100; ad.hp = 80; ad.armor = 30;

    normal.sent.length = 0;
    arena.webSocketMessage(normal, JSON.stringify({ t: 'invuln', on: true }));
    expect(n.invulnerable).toBe(false);
    expect(normal.events().some((e) => e.t === 'invuln' && e.ok === false && e.on === false)).toBe(true);

    admin.sent.length = 0;
    arena.webSocketMessage(admin, JSON.stringify({ t: 'invuln', on: true }));
    expect(ad.invulnerable).toBe(true);
    expect((admin.attachment as { invuln?: boolean }).invuln).toBe(true);
    expect(admin.events().some((e) => e.t === 'invuln' && e.ok === true && e.on === true)).toBe(true);

    arena.damageActor(ad, 50, n, 4, 200, 200, false);
    arena.damageActor(ad, 50, null, 4, 0, 0, true); // storm
    expect(ad.hp).toBe(80); expect(ad.armor).toBe(30); expect(ad.kx).toBe(0);
    ad.slowUntil = 0;
    arena.doMelee(n, 0);
    expect(ad.hp).toBe(80);
    expect(ad.slowUntil).toBe(0);
    // Non-admin targets still take normal damage.
    arena.damageActor(n, 10, ad, 4, 0, 0, false);
    expect(n.hp).toBeLessThan(100);

    arena.webSocketMessage(admin, JSON.stringify({ t: 'admin', key: '' }));
    expect(ad.admin).toBe(false);
    expect(ad.invulnerable).toBe(false);
    const hp = ad.hp;
    arena.damageActor(ad, 10, n, 4, 0, 0, false);
    expect(ad.hp).toBeLessThan(hp);
  });

  test('admin test tools are admin-only and support refill, kit, teleport and storm advance', () => {
    const { arena } = makeArena();
    const normal = join(arena, 'Normal', 'tool_normal_12345');
    const admin = join(arena, 'Admin', 'tool_admin_123456', { admin: ADMIN_TEST_KEY });
    startMatchNow(arena);
    freezeBots(arena);
    const n = arena.actorFor(normal), ad = arena.actorFor(admin);
    n.state = ST_ACTIVE; ad.state = ST_ACTIVE;
    n.x = 1000; n.y = 3000; ad.x = 1500; ad.y = 3000;
    n.hp = 10; ad.hp = 10; ad.armor = 0;
    ad.guns.fill(0); ad.mags.fill(0); ad.hasBag = false; ad.slot = 0;
    ad.stim = 0; ad.medkits = 0; ad.regen = 0;
    ad.reserveLight = 0; ad.reserveHeavy = 0; ad.reserveShells = 0;

    // Non-admins cannot use any tool.
    arena.webSocketMessage(normal, JSON.stringify({ t: 'tool', act: 'kit' }));
    expect(n.hasBag).toBe(false);
    expect(n.hp).toBe(10);
    arena.webSocketMessage(normal, JSON.stringify({ t: 'tool', act: 'tp', x: 3000, y: 3000 }));
    expect(n.x).toBe(1000);
    arena.webSocketMessage(normal, JSON.stringify({ t: 'tool', act: 'refill' }));
    expect(n.hp).toBe(10);

    // Refill restores vitals/ammo/heals without changing guns.
    ad.guns[0] = 2; ad.mags[0] = 0;
    ad.armor = 5; ad.hp = 10; ad.stim = 0; ad.reserveLight = 0; ad.stamina = 10; ad.exhausted = true;
    arena.webSocketMessage(admin, JSON.stringify({ t: 'tool', act: 'refill' }));
    expect(ad.hp).toBe(MAX_HP);
    expect(ad.armor).toBe(MAX_ARMOR);
    expect(ad.exhausted).toBe(false);
    expect(ad.stim).toBe(STIM_CAP); expect(ad.medkits).toBe(MEDKIT_CAP); expect(ad.regen).toBe(REGEN_CAP);
    expect(ad.reserveLight).toBe(AMMO_CAP.light);
    expect(ad.guns[0]).toBe(2); expect(ad.mags[0]).toBe(GUNS[2]!.mag);
    expect(ad.hasBag).toBe(false);

    // Give kit equips Bag + four guns with full mags, ammo, heals and armor.
    arena.webSocketMessage(admin, JSON.stringify({ t: 'tool', act: 'kit' }));
    expect(ad.hasBag).toBe(true);
    expect(ad.guns).toEqual([4, 5, 3, 8]);
    expect(ad.mags).toEqual([GUNS[4]!.mag, GUNS[5]!.mag, GUNS[3]!.mag, GUNS[8]!.mag]);
    expect(ad.slot).toBe(1);
    expect(ad.hp).toBe(MAX_HP);
    expect(ad.armor).toBe(MAX_ARMOR);
    expect(ad.reserveHeavy).toBe(AMMO_CAP.heavy);
    expect(ad.reserveShells).toBe(AMMO_CAP.shells);

    // Teleport moves to the requested point and clamps into world bounds.
    arena.webSocketMessage(admin, JSON.stringify({ t: 'tool', act: 'tp', x: 1500, y: 3000 }));
    expect(Math.hypot(ad.x - 1500, ad.y - 3000)).toBeLessThan(40);
    arena.webSocketMessage(admin, JSON.stringify({ t: 'tool', act: 'tp', x: -500, y: 1e9 }));
    expect(ad.x).toBeGreaterThanOrEqual(PLAYER_R);
    expect(ad.y).toBeLessThanOrEqual(6000 - PLAYER_R);

    // Storm tool skips the current wait/shrink on the next tick.
    expect(arena.zone.shrinking).toBe(false);
    arena.webSocketMessage(admin, JSON.stringify({ t: 'tool', act: 'storm' }));
    arena.runTick();
    expect(arena.zone.shrinking).toBe(true);
  });

  test('edge actions arriving while the command queue is full are folded into the newest command', () => {
    const { arena, ws, me } = activeHuman();
    me.hp = 50; me.stim = 2;
    for (let i = 1; i <= 20; i++) {
      command(ws, arena, { seq: i, mx: 0, my: 0, buttons: i === 17 ? BTN_HEAL : 0, arg: i === 17 ? 1 : 0 });
    }
    expect(me.cmds.length).toBe(14);
    arena.runTick();
    expect(me.healType).toBe(1);
    expect(me.ackSeq).toBe(14);
  });

  test('skip vote passes when a connected voter leaves and lowers the threshold', () => {
    const { arena } = makeArena();
    const a = join(arena, 'SkipA', 'skip_a_token_12345');
    const b = join(arena, 'SkipB', 'skip_b_token_12345');
    startMatchNow(arena);
    freezeBots(arena);
    const bots = [...arena.actors.values()].filter((q: any) => q.brain !== null);
    arena.killActor(arena.actorFor(a), bots[0], 4);
    arena.killActor(arena.actorFor(b), bots[0], 4);
    arena.webSocketMessage(a, JSON.stringify({ t: 'skip' }));
    expect(arena.matchPhase).toBe(MP_PLAYING); // 1 of 2 connected voters; need 2
    arena.webSocketClose(b, 1006, '', false); // dead humans are removed immediately
    expect(arena.matchPhase).toBe(MP_ENDED); // now 1 of 1 -> passes without another keypress
  });

  test('duplicate skip votes do not re-broadcast skip state', () => {
    const { arena } = makeArena();
    const a = join(arena, 'DupA', 'dup_a_token_123456');
    const b = join(arena, 'DupB', 'dup_b_token_123456');
    const c = join(arena, 'DupC', 'dup_c_token_123456');
    startMatchNow(arena);
    freezeBots(arena);
    const bots = [...arena.actors.values()].filter((q: any) => q.brain !== null);
    arena.killActor(arena.actorFor(a), bots[0], 4);
    arena.killActor(arena.actorFor(b), bots[0], 4);
    arena.killActor(arena.actorFor(c), bots[0], 4);
    arena.webSocketMessage(a, JSON.stringify({ t: 'skip' })); // 1/2
    const before = c.events().filter((e) => e.t === 'skip').length;
    arena.webSocketMessage(a, JSON.stringify({ t: 'skip' }));
    arena.webSocketMessage(a, JSON.stringify({ t: 'skip' }));
    expect(c.events().filter((e) => e.t === 'skip').length).toBe(before);
  });
});
describe('Arena: gun rarity', () => {
  test('gun spawns follow 60/30/10 tiers and the military base always has a Tier 3 gun', () => {
    const { arena } = makeArena();
    startMatchNow(arena);
    const base = arena.map.base;
    const tierOf = (kind: number): number => (kind === 1 || kind === 2 || kind === 3 ? 0 : kind === 4 || kind === 6 || kind === 8 ? 1 : kind === 5 || kind === 7 ? 2 : -1);
    const counts = [0, 0, 0];
    const perGun = new Map<number, number>();
    const samples = 48;
    for (let m = 0; m < samples; m++) {
      arena.loot.clear();
      arena.matchCount = m;
      arena.populateLoot();
      let milTier3 = 0;
      for (const l of arena.loot.values()) {
        const t = tierOf(l.kind);
        if (t < 0) continue;
        counts[t]++;
        perGun.set(l.kind, (perGun.get(l.kind) ?? 0) + 1);
        if (t === 2 && l.x >= base.x && l.x <= base.x + base.w && l.y >= base.y && l.y <= base.y + base.h) milTier3++;
      }
      // Every match: at least one M4A4 or AWP spawns inside the military base.
      expect(milTier3).toBeGreaterThanOrEqual(1);
    }
    const total = counts[0] + counts[1] + counts[2];
    // 1/5x gun density: about 12-13 guns per match instead of the old ~61.
    const avgPerMatch = total / samples;
    expect(avgPerMatch).toBeGreaterThan(9);
    expect(avgPerMatch).toBeLessThan(17);
    expect(total).toBeGreaterThan(450);
    expect(total).toBeLessThan(800);
    // One forced Tier 3 per match nudges the raw 60/30/10 upward at low gun counts; stay generous.
    expect(counts[0] / total).toBeGreaterThan(0.50);
    expect(counts[0] / total).toBeLessThan(0.62);
    expect(counts[1] / total).toBeGreaterThan(0.23);
    expect(counts[1] / total).toBeLessThan(0.34);
    expect(counts[2] / total).toBeGreaterThan(0.12);
    expect(counts[2] / total).toBeLessThan(0.22);
    for (const id of [1, 2, 3, 4, 5, 6, 7, 8]) expect(perGun.get(id) ?? 0).toBeGreaterThan(0);
  });
});
describe('Arena: clan tags & teams', () => {
  test('clan tags sanitize to 5 uppercase chars, sync via welcome/pj and reveal teammates beyond the AOI', () => {
    const { arena } = makeArena();
    const a = join(arena, 'Alpha1', 'clan_alpha1_token_1', { team: ' alpha!long ' });
    const b = join(arena, 'Alpha2', 'clan_alpha2_token_1', { team: 'alpha' });
    const c = join(arena, 'Bravo', 'clan_bravo_token_12', { team: 'bravo' });
    const d = join(arena, 'Solo', 'clan_solo_token_123');
    startMatchNow(arena);
    freezeBots(arena);
    const qa = arena.actorFor(a), qb = arena.actorFor(b), qc = arena.actorFor(c), qd = arena.actorFor(d);
    expect(qa.team).toBe('ALPHA');
    expect(qb.team).toBe('ALPHA');
    expect(qc.team).toBe('BRAVO');
    expect(qd.team).toBe('');
    // A late joiner's welcome roster carries every actor's clan tag, and existing players get pj.
    const welcomeB = b.events().find((e) => e.t === 'welcome') as { roster: { id: number; team: string }[] };
    expect(welcomeB.roster.find((r) => r.id === qa.id)?.team).toBe('ALPHA');
    expect(welcomeB.roster.find((r) => r.id === qb.id)?.team).toBe('ALPHA');
    expect(a.events().some((e) => e.t === 'pj' && e.id === qb.id && e.team === 'ALPHA')).toBe(true);

    // Teammates 4000 px apart still receive each other's position (for the minimap); an enemy
    // 3300 px away and a tagless solo player far away stay AOI-culled.
    qa.x = 1000; qa.y = 3000; qb.x = 5000; qb.y = 3000; qc.x = 4300; qc.y = 3000; qd.x = 600; qd.y = 600;
    a.sent.length = 0; b.sent.length = 0;
    arena.runTick();
    const snapA = a.lastSnap();
    expect(snapA.players.some((p) => p.id === qb.id)).toBe(true);
    expect(snapA.players.some((p) => p.id === qc.id)).toBe(false);
    expect(snapA.players.some((p) => p.id === qd.id)).toBe(false);
    // The teammate also sees A 4000 px away, even though the nearby enemy C is in range too.
    const snapB = b.lastSnap();
    expect(snapB.players.some((p) => p.id === qa.id)).toBe(true);
  });

  test('teammates cannot hurt, slow, shove or ram each other; bullets pass through to enemies', () => {
    const { arena } = makeArena();
    const wa = join(arena, 'Shooter', 'ff_shooter_token_12', { team: 'ALPHA' });
    const wb = join(arena, 'Ally', 'ff_ally_token_123456', { team: 'alpha' });
    const wc = join(arena, 'Enemy', 'ff_enemy_token_12345', { team: 'BRAVO' });
    startMatchNow(arena);
    freezeBots(arena);
    // Kill the bots; A+B (ALPHA) and C (BRAVO) remain so the match stays live.
    for (const q of [...arena.actors.values()]) if (q.brain !== null) arena.killActor(q, null, 0);
    const qa = arena.actorFor(wa), qb = arena.actorFor(wb), qc = arena.actorFor(wc);
    qa.x = 1500; qa.y = 3000; qb.x = 1650; qb.y = 3000; qc.x = 1800; qc.y = 3000;
    for (const q of [qb, qc]) { q.hp = 100; q.armor = 0; q.slowUntil = 0; q.kx = 0; q.ky = 0; q.lastRamBy = 0; }
    qa.hp = 100; qa.dealt = 0; qa.guns[0] = 4; qa.mags[0] = 30; qa.slot = 1;

    // Bullet fired from A through teammate B hits enemy C behind them; B is untouched.
    command(wa, arena, { aim: 0, slot: 1, buttons: BTN_ATTACK });
    arena.runTick();
    ticks(arena, 2);
    expect(qb.hp).toBe(100);
    expect(qb.armor).toBe(0);
    expect(qc.hp).toBe(73); // AK-47 single hit (27)
    expect(qa.dealt).toBeCloseTo(27, 5);
    // Direct damage to a teammate is ignored (no HP, knockback or dealt stat).
    arena.damageActor(qb, 50, qa, 4, 200, 0, false);
    expect(qb.hp).toBe(100);
    expect(qb.kx).toBe(0);
    expect(qa.dealt).toBeCloseTo(27, 5);

    // Fists: punch both B (teammate) and C (enemy) in the same arc -> only C is hurt/slowed/shoved.
    qa.x = 1500; qa.y = 3000; qb.x = 1550; qb.y = 3000; qc.x = 1550; qc.y = 3000;
    qb.hp = 100; qb.kx = 0; qb.ky = 0; qb.slowUntil = 0;
    qc.hp = 100; qc.kx = 0; qc.ky = 0; qc.slowUntil = 0;
    arena.doMelee(qa, 0);
    expect(qb.hp).toBe(100);
    expect(qb.slowUntil).toBe(0);
    expect(qb.kx).toBe(0);
    expect(qc.hp).toBe(72); // 28-dmg fist
    expect(qc.slowUntil).toBeGreaterThan(arena.time);
    expect(qc.kx).toBeGreaterThan(100);

    // Vehicle ram: driving into teammate B does not shove or damage B; enemy C is rammed.
    const v = [...arena.vehicles.values()].find((q: any) => q.type === 1)!; // jeep 216 x 144
    v.driverId = qa.id; qa.vehicleId = v.id; v.ang = 0; v.speed = 380;
    v.x = 2400; v.y = 3000; qb.x = 2470; qb.y = 3000; qb.hp = 100; qb.kx = 0; qb.lastRamBy = 0;
    arena.driveVehicle(v, qa, 1, 0);
    expect(qb.hp).toBe(100);
    expect(qb.kx).toBe(0);
    expect(qb.x).toBe(2470);
    v.x = 2400; v.y = 3000; v.ang = 0; v.speed = 380;
    qc.x = 2470; qc.y = 3000; qc.hp = 100; qc.armor = 0; qc.kx = 0; qc.lastRamBy = 0;
    arena.driveVehicle(v, qa, 1, 0);
    expect(qc.hp).toBeLessThan(60); // ~47.7 ram damage, no armor
    expect(qc.kx).toBeGreaterThan(150);
  });

  test('all living players on one clan tag is an instant team win; tagless players never team up', () => {
    const sql = new FakeSql();
    const { arena } = makeArena({ sql });
    const a = join(arena, 'AlphaA', 'team_alpha_a_token', { team: 'alpha' });
    const b = join(arena, 'AlphaB', 'team_alpha_b_token', { team: 'ALPHA' });
    const c = join(arena, 'BravoC', 'team_bravo_c_token', { team: 'bravo' });
    startMatchNow(arena);
    freezeBots(arena);
    const ma = arena.actorFor(a), mb = arena.actorFor(b), mc = arena.actorFor(c);
    for (const q of [...arena.actors.values()]) if (q.brain !== null) arena.killActor(q, null, 0);
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_PLAYING); // A+B (ALPHA) vs C (BRAVO) is not a team win

    // Kill the last enemy: only A and B remain, both ALPHA -> immediate team win.
    arena.killActor(mc, ma, 4);
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_ENDED);
    expect(ma.placement).toBe(1);
    expect(mb.placement).toBe(1);
    expect(mc.placement).toBe(3);
    expect(ma.cWins).toBe(1);
    expect(mb.cWins).toBe(1);
    const endA = a.events().find((e) => e.t === 'end') as Record<string, unknown>;
    const endB = b.events().find((e) => e.t === 'end') as Record<string, unknown>;
    const endC = c.events().find((e) => e.t === 'end') as Record<string, unknown>;
    expect(endA).toMatchObject({ wid: ma.id, wname: 'Team ALPHA', win: true, winTeam: 'ALPHA', placement: 1 });
    expect(endB).toMatchObject({ wid: ma.id, wname: 'Team ALPHA', win: true, winTeam: 'ALPHA', placement: 1 });
    expect(endB.kills).toBe(ma.kills + mb.kills); // team total kills (A killed C)
    expect(endC).toMatchObject({ win: false, placement: 3, wname: 'Team ALPHA', winTeam: 'ALPHA' });
    expect(sql.rows.get('team_alpha_a_token')).toMatchObject({ wins: 1, matches: 1 });
    expect(sql.rows.get('team_alpha_b_token')).toMatchObject({ wins: 1, matches: 1 });

    // Reconnecting with the same token cannot change the actor's team mid-match.
    const { arena: mutated } = makeArena();
    const m1 = join(mutated, 'AlphaOne', 'mut_alpha_one_tok1', { team: 'ALPHA' });
    const m2 = join(mutated, 'BravoOne', 'mut_bravo_one_tok1', { team: 'BRAVO' });
    startMatchNow(mutated);
    freezeBots(mutated);
    for (const q of [...mutated.actors.values()]) if (q.brain !== null) mutated.killActor(q, null, 0);
    const q2 = mutated.actorFor(m2);
    expect(mutated.matchPhase).toBe(MP_PLAYING); // ALPHA vs BRAVO
    const takeover = new FakeSocket();
    mutated.ctx.acceptWebSocket(takeover);
    mutated.webSocketMessage(takeover, JSON.stringify({ t: 'hello', name: 'BravoOne', token: 'mut_bravo_one_tok1', v: PROTOCOL_VERSION, team: 'alpha' }));
    mutated.stopLoop();
    expect(q2.team).toBe('BRAVO');
    mutated.runTick();
    expect(mutated.matchPhase).toBe(MP_PLAYING); // did not flip into a Team ALPHA win
    expect(mutated.actorFor(m1).team).toBe('ALPHA');

    // Same-tag lobbies are capped: only MAX_TEAM_SIZE humans share a tag, so 16 clients cannot
    // all be one team and trigger an instant team win.
    const { arena: capped } = makeArena();
    for (let i = 0; i < 16; i++) join(capped, `Crowd${i}`, `crowd_token_${i}_12345678`, { team: 'WIN' });
    const tagged = [...capped.actors.values()].filter((q: any) => q.brain === null && q.team === 'WIN').length;
    expect(tagged).toBe(MAX_TEAM_SIZE);
    startMatchNow(capped);
    capped.runTick();
    expect(capped.matchPhase).toBe(MP_PLAYING);

    // Two tagless players left alone are still enemies: no team win until one is eliminated.
    const { arena: solo } = makeArena();
    const x = join(solo, 'SoloX', 'solo_x_token_123456');
    const y = join(solo, 'SoloY', 'solo_y_token_123456');
    startMatchNow(solo);
    freezeBots(solo);
    const mx = solo.actorFor(x), my = solo.actorFor(y);
    for (const q of [...solo.actors.values()]) if (q.brain !== null) solo.killActor(q, null, 0);
    solo.runTick();
    expect(solo.matchPhase).toBe(MP_PLAYING);
    solo.killActor(my, mx, 1);
    solo.runTick();
    expect(solo.matchPhase).toBe(MP_ENDED);
    const soloEnd = x.events().find((e) => e.t === 'end') as Record<string, unknown>;
    expect(soloEnd).toMatchObject({ wid: mx.id, wname: 'SoloX', win: true, placement: 1 });
    expect(soloEnd.winTeam).toBeUndefined();
  });
});
describe('Arena: lens hardening (ops & status)', () => {
  test('status is healthy during cold start and reports degraded reasons when failing', async () => {
    const { arena } = makeArena();
    join(arena, 'Stat', 'stat_token_123456'); // stops the loop
    arena.startLoop(); // running, but no tick has run yet (lastLoopAt === 0)
    const get = async () => (await arena.fetch(new Request('https://do/status?room=test'))).json() as Promise<Record<string, any>>;
    const cold = await get();
    expect(cold.ok).toBe(true);
    expect(cold.degraded).toBe(false);
    expect(cold.degradedReasons).toEqual([]);
    expect(cold.running).toBe(true);
    expect(cold.lastLoopAgeMs).toBe(null);
    expect(typeof cold.tickCostMs).toBe('number');
    arena.lastErrorAt = Date.now();
    arena.lastErrorMessage = 'tick_error: boom';
    arena.consecutiveTickErrors = 5;
    const bad = await get();
    expect(bad.ok).toBe(false);
    expect(bad.degraded).toBe(true);
    expect(bad.degradedReasons).toContain('tick_failing');
    expect(bad.degradedReasons).not.toContain('tick_error: boom'); // recovered errors are informatics, not outage reasons
    expect(bad.lastErrorMessage).toBe('tick_error: boom');
    expect(bad.consecutiveTickErrors).toBe(5);
    // A recovered single error with no current failure stays healthy.
    arena.consecutiveTickErrors = 0;
    const recovered = await get();
    expect(recovered.ok).toBe(true);
    expect(recovered.lastErrorMessage).toBe('tick_error: boom');
    arena.stopLoop();
  });

  test('storage failures surface on status and unsaved career deltas retry', async () => {
    const sql = new FakeSql();
    const { arena } = makeArena({ sql });
    const ws = join(arena, 'Saved', 'saved_token_123456');
    const me = arena.actorFor(ws);
    const origErr = console.error;
    console.error = () => {};
    try {
      sql.failWrites = true;
      me.cKills = 3; me.cMatches = 1;
      arena.saveCareer(me);
      expect(arena.store.errors).toBeGreaterThan(0);
      const bad = (await (await arena.fetch(new Request('https://do/status?room=test'))).json()) as Record<string, any>;
      expect(bad.ok).toBe(false);
      expect(bad.degradedReasons).toContain('storage_failing');
      expect(bad.pendingCareerSaves).toBe(1);
      expect(typeof bad.lastStorageErrorAt).toBe('number');
      sql.failWrites = false;
      arena.flushCareerSaves();
      expect(sql.rows.get('saved_token_123456')).toMatchObject({ kills: 3, matches: 1 });
      const good = (await (await arena.fetch(new Request('https://do/status?room=test'))).json()) as Record<string, any>;
      expect(good.pendingCareerSaves).toBe(0);
      expect(good.degradedReasons).not.toContain('storage_failing');
    } finally {
      console.error = origErr;
      arena.stopLoop();
    }
  });

  test('per-actor tick faults are isolated: the rest of the room keeps ticking', () => {
    const { arena } = makeArena();
    const wa = join(arena, 'Poison', 'poison_token_123456');
    const wb = join(arena, 'Healthy', 'healthy_token_123456');
    startMatchNow(arena);
    freezeBots(arena);
    const ma = arena.actorFor(wa), mb = arena.actorFor(wb);
    ma.x = 1500; ma.y = 3000; mb.x = 1800; mb.y = 3000;
    mb.guns[0] = 4; mb.mags[0] = 30; mb.slot = 1;
    const origApply = arena.applyCommand.bind(arena);
    arena.applyCommand = (a: any) => { if (a.id === ma.id) throw new Error('poisoned'); return origApply(a); };
    command(wb, arena, { seq: 1, mx: 0, my: 0, buttons: BTN_ATTACK, slot: 1 });
    for (let i = 0; i < 3; i++) {
      command(wa, arena, { seq: i + 1, mx: 127, my: 0 });
      arena.runTick();
      command(wb, arena, { seq: i + 2, mx: 127, my: 0 });
    }
    arena.stopLoop();
    expect(arena.tickResets).toBe(0);
    expect(arena.matchPhase).toBe(MP_PLAYING);
    expect(arena.actorErrors).toBeGreaterThanOrEqual(3);
    expect(mb.ws).toBe(wb);
    expect(wb.events().some((e) => e.t === 'sh')).toBe(true); // healthy actor still fired
    expect(ma.ws).toBe(null); // poisoned actor dropped after 3 consecutive faults
    expect(arena.actorFor(wa)).toBe(ma); // kept in reconnect grace (alive)
  });

  test('tick faults are log-deduped and reset the room after 20 consecutive failures', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Faulty', 'faulty_token_123456');
    startMatchNow(arena);
    const me = arena.actorFor(ws);
    expect(arena.matchPhase).toBe(MP_PLAYING);
    arena.running = true;
    arena.schedule = () => {}; // drive tick() manually without timers
    const origRun = arena.runTick.bind(arena);
    arena.runTick = () => { throw new Error('boom'); };
    const errors: string[] = [];
    const origErr = console.error;
    console.error = (...args: unknown[]) => { errors.push(args.map(String).join(' ')); };
    try {
      for (let i = 0; i < 19; i++) arena.tick();
      expect(arena.tickResets).toBe(0);
      expect(arena.matchPhase).toBe(MP_PLAYING);
      expect(arena.consecutiveTickErrors).toBe(19);
      arena.tick(); // 20th consecutive failure -> reset to a fresh lobby
    } finally {
      console.error = origErr;
    }
    expect(arena.tickResets).toBe(1);
    expect(arena.consecutiveTickErrors).toBe(0);
    expect(arena.matchPhase).toBe(MP_LOBBY);
    expect(me.state).toBe(ST_QUEUED);
    expect(arena.tickErrors).toBe(20);
    // The first error (with suppressed count) plus the reset line only: no 20-line flood.
    expect(errors.filter((l) => l.includes('tick_error')).length).toBe(1);
    expect(errors.some((l) => l.includes('room_reset_after_errors'))).toBe(true);
    // A successful tick resets the consecutive counter.
    arena.runTick = origRun;
    arena.tick();
    expect(arena.consecutiveTickErrors).toBe(0);
    arena.stopLoop();
  });
});
describe('Arena: obstacles, bot lifecycle & pacing', () => {
  test('bullets stop at walls and circle obstacles, emit impacts, and never hit targets behind them', () => {
    const { arena, ws, me } = activeHuman();
    const others = [...arena.actors.values()].filter((a: any) => a.id !== me.id);
    for (const q of others) q.state = ST_QUEUED;
    const wall = arena.map.rects.find((r: any) => r.w >= 20 && r.h >= 14);
    expect(wall).toBeTruthy();
    const target = others[0];
    target.state = ST_ACTIVE;
    target.x = wall.x + wall.w + 40;
    target.y = wall.y + wall.h / 2;
    target.hp = 100; target.armor = 0;
    me.x = wall.x - 120; me.y = wall.y + wall.h / 2;
    ws.sent.length = 0;
    arena.projectiles.push({
      id: 4242, owner: me.id, gun: 4, x: wall.x - 5, y: wall.y + wall.h / 2, dx: 1, dy: 0,
      speed: 2800, dmg: 27, knock: 100, rangeLeft: 850,
    });
    arena.tickProjectiles(0.05); // step = 140 px, crosses the wall long before the target
    (arena as any).sendSnapshots();
    expect(arena.projectiles.some((p: any) => p.id === 4242)).toBe(false);
    expect(target.hp).toBe(100);
    const hit = ws.events().find((e) => e.t === 'px' && e.i === 4242) as { x: number; y: number } | undefined;
    expect(hit).toBeDefined();
    expect(Math.abs(hit!.x - wall.x)).toBeLessThan(0.2);

    const c = arena.map.blockCircles.find((q: any) => q.r >= 14);
    expect(c).toBeTruthy();
    me.x = c.x - c.r - 100; me.y = c.y;
    ws.sent.length = 0;
    arena.projectiles.push({
      id: 4243, owner: me.id, gun: 4, x: c.x - c.r - 5, y: c.y, dx: 1, dy: 0,
      speed: 2800, dmg: 27, knock: 100, rangeLeft: 850,
    });
    arena.tickProjectiles(0.05);
    (arena as any).sendSnapshots();
    expect(arena.projectiles.some((p: any) => p.id === 4243)).toBe(false);
    const circleHit = ws.events().find((e) => e.t === 'px' && e.i === 4243) as { x: number; y: number } | undefined;
    expect(circleHit).toBeDefined();
    expect(Math.abs(circleHit!.x - (c.x - c.r))).toBeLessThan(0.2);

    // Line of sight respects both rects and circle obstacles; a gun behind a circle cannot be grabbed.
    expect(arena.losClear(wall.x - 20, wall.y + wall.h / 2, wall.x + wall.w + 20, wall.y + wall.h / 2)).toBe(false);
    expect(arena.losClear(c.x - c.r - 2, c.y, c.x + c.r + 2, c.y)).toBe(false);
    expect(arena.losClear(c.x - c.r - 2, c.y - c.r - 2, c.x + c.r + 2, c.y - c.r - 2)).toBe(true);
    arena.loot.clear();
    arena.actors.get(target.id)!.state = ST_QUEUED;
    me.x = c.x - c.r - 17; me.y = c.y;
    me.guns.fill(0);
    const hiddenLoot = arena.spawnLoot(2, c.x + c.r + 1, c.y, 30);
    arena.tryInteract(me);
    expect(me.guns[0]).toBe(0);
    expect(arena.loot.has(hiddenLoot.id)).toBe(true);
  });

  test('a bot-filled solo match runs to completion with kills, an end event and career persistence', () => {
    const sql = new FakeSql();
    const { arena } = makeArena({ sql });
    const ws = join(arena, 'Idle', 'idle_botmatch_token1');
    startMatchNow(arena);
    const cap = Math.ceil(600_000 / TICK_MS);
    let ran = 0;
    while (arena.matchPhase === MP_PLAYING && ran < cap) { arena.runTick(); ran++; }
    expect(arena.matchPhase).toBe(MP_ENDED);
    expect(arena.botErrors).toBe(0);
    expect(arena.tickErrors).toBe(0);
    expect(arena.actorErrors).toBe(0);
    expect(ws.events().some((e) => e.t === 'kill')).toBe(true);
    expect(ws.events().some((e) => e.t === 'end')).toBe(true);
    expect(sql.rows.get('idle_botmatch_token1')?.matches).toBe(1);
  });

  test('compressed zone waits fit inside a normal match timeline; shrink time scales with travel distance', () => {
    const waits = ZONE_PHASES.reduce((n, p) => n + p.waitMs, 0);
    expect(waits).toBe(140_000);
    const near = zoneShrinkDurationMs(3000, 3000, 1500, 3000, 3000, 950);
    const far = zoneShrinkDurationMs(3000, 3000, 1500, 1000, 1000, 950);
    expect(far).toBeGreaterThan(near * 4);
  });
});
