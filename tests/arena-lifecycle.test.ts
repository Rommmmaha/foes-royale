import { describe, expect, test } from 'bun:test';
import { BTN_DROP, BTN_HEAL, CLOSE_VERSION_MISMATCH, PROTOCOL_VERSION, DROP_MS, DROP_WINDOW_MS, LOBBY_MS, MP_ENDED, MP_LOBBY, MP_PLAYING, RECONNECT_GRACE_MS, ST_ACTIVE, ST_CHOOSING, ST_DEAD, ST_DROPPING, ST_QUEUED, TICK_MS, ZONE_WEAPON, DEFAULT_SKIN, makeArena, FakeSql, FakeSocket, join, ticks, freezeBots, activeHuman, startMatchNow, command } from './arena-harness';

describe('Arena: match lifecycle & bots', () => {
  test('lobby -> match: solo human gets 12 bots and everyone lands', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Solo');
    expect(ws.events().some((e) => e.t === 'welcome' && e.v === PROTOCOL_VERSION)).toBe(true);
    expect(arena.matchPhase).toBe(MP_LOBBY);
    arena.runTick();
    const snap0 = ws.lastSnap();
    expect(snap0.own.state).toBe(ST_QUEUED);
    expect(snap0.own.matchPhase).toBe(MP_LOBBY);

    startMatchNow(arena);
    const snap = ws.lastSnap();
    expect(snap.own.matchPhase).toBe(MP_PLAYING);
    expect(snap.own.state).toBe(ST_ACTIVE);
    expect(snap.own.aliveCount).toBe(13);
    expect(snap.own.actors).toBe(13);
    expect(arena.actors.size).toBe(13);
    // Bots are visually marked with a robot prefix in every name list.
    const bots = [...arena.actors.values()].filter((a: any) => a.brain !== null);
    expect(bots.length).toBe(12);
    expect(bots.every((a: any) => a.name.startsWith('🤖 '))).toBe(true);
    // Every bot wears the Recruit costume (default skin).
    for (const bot of bots) expect((bot as any).skin).toEqual(DEFAULT_SKIN);
  });

  test('wait for players holds a solo human in the lobby until a second human joins', () => {
    const { arena } = makeArena();
    const a = join(arena, 'Waiter', 'waiter_token_12345', { wait: true });
    expect(arena.actorFor(a).waitForPlayers).toBe(true);
    expect((a.attachment as any).wait).toBe(true);
    // The countdown stops instantly for a solo waiter instead of ticking down 12 s.
    arena.runTick();
    expect(arena.phaseEndsAt).toBeLessThanOrEqual(arena.time);
    expect(a.lastSnap().own.matchMs).toBe(0);
    // Locking in while alone must not start a bot-only match.
    arena.webSocketMessage(a, JSON.stringify({ t: 'drop', x: 3000, y: 3000 }));
    ticks(arena, Math.ceil(LOBBY_MS / TICK_MS) + 2);
    expect(arena.matchPhase).toBe(MP_LOBBY);
    expect(arena.actors.size).toBe(1); // no bots spawned
    expect(arena.actorFor(a).state).toBe(ST_QUEUED);
    expect(a.lastSnap().own.matchMs).toBe(0);
    // A second human joins after the held countdown expired: fresh countdown for both.
    const before = arena.time;
    const b = join(arena, 'Friend', 'friend_token_12345');
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_LOBBY);
    expect(arena.phaseEndsAt).toBeGreaterThan(before);
    expect(arena.phaseEndsAt - arena.time).toBeGreaterThan(LOBBY_MS - 100);
    expect(b.lastSnap().own.matchMs).toBeGreaterThan(LOBBY_MS - 100);
    // Both are locked in -> match starts with bots topping the lobby up.
    arena.webSocketMessage(b, JSON.stringify({ t: 'drop', x: 3200, y: 3000 }));
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_PLAYING);
    expect(arena.actors.size).toBe(14); // 2 humans + 12 bots
    ticks(arena, Math.ceil(DROP_MS / TICK_MS) + 2);
    expect(arena.actorFor(a).state).toBe(ST_ACTIVE);
    expect(arena.actorFor(b).state).toBe(ST_ACTIVE);
  });

  test('wait toggle is stored on the actor and unchecking lets a solo human start with bots', () => {
    const { arena } = makeArena();
    const a = join(arena, 'Toggle', 'toggle_token_12345', { wait: true });
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_LOBBY);
    expect(arena.phaseEndsAt).toBeLessThanOrEqual(arena.time);
    expect(a.lastSnap().own.matchMs).toBe(0);
    // Unchecking without a locked spot restarts the full countdown instead of skipping it.
    arena.webSocketMessage(a, JSON.stringify({ t: 'wait', on: false }));
    expect(arena.actorFor(a).waitForPlayers).toBe(false);
    expect((a.attachment as any).wait).toBe(false);
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_LOBBY);
    expect(arena.phaseEndsAt - arena.time).toBeGreaterThan(LOBBY_MS - 100);
    expect(a.lastSnap().own.matchMs).toBeGreaterThan(LOBBY_MS - 100);
    // The countdown runs normally to the solo bot match.
    ticks(arena, Math.ceil(LOBBY_MS / TICK_MS) + 2);
    expect(arena.matchPhase).toBe(MP_PLAYING);
    expect(arena.actors.size).toBe(13); // solo human + 12 bots
  });

  test('unchecking wait after locking in starts immediately at the locked spot', () => {
    const { arena } = makeArena();
    const a = join(arena, 'LockedWaiter', 'lockedwaiter_token_1234', { wait: true });
    arena.runTick();
    expect(arena.phaseEndsAt).toBeLessThanOrEqual(arena.time);
    arena.webSocketMessage(a, JSON.stringify({ t: 'drop', x: 3000, y: 3000 }));
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_LOBBY); // solo waiter stays held even when locked in
    arena.webSocketMessage(a, JSON.stringify({ t: 'wait', on: false }));
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_PLAYING);
    expect(arena.actors.size).toBe(13); // solo human + 12 bots
    ticks(arena, Math.ceil(DROP_MS / TICK_MS) + 2);
    const me = arena.actorFor(a);
    expect(me.state).toBe(ST_ACTIVE);
    expect(Math.hypot(me.x - 3000, me.y - 3000)).toBeLessThan(25);
  });

  test('solo wait lobby parks the tick loop; hibernation keeps the drop choice and wait:false resumes', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Parker', 'parker_token_123456', { wait: true });
    arena.running = true;
    arena.runTick();
    expect(arena.running).toBe(false);
    expect(arena.parked).toBe(true);
    // Locked-in drop spot is persisted in the socket attachment.
    arena.webSocketMessage(ws, JSON.stringify({ t: 'drop', x: 3200, y: 3100 }));
    const me = arena.actorFor(ws);
    expect(me.hasDropChoice).toBe(true);
    expect((ws.attachment as any).hasDrop).toBe(true);
    // Simulated DO eviction/restore: fresh lobby, parked again, choice intact.
    const { arena: restored, sockets } = makeArena();
    const ws2 = new FakeSocket();
    ws2.attachment = JSON.parse(JSON.stringify(ws.attachment));
    sockets.push(ws2);
    restored.restored = false;
    restored.ensureRestored();
    const me2 = restored.actorFor(ws2);
    expect(me2.hasDropChoice).toBe(true);
    expect(me2.dropChoiceX).toBe(3200);
    expect(me2.dropChoiceY).toBe(3100);
    expect(restored.parked).toBe(true);
    expect(restored.running).toBe(false);
    // Turning Wait off wakes the loop again.
    restored.webSocketMessage(ws2, JSON.stringify({ t: 'wait', on: false }));
    expect(restored.parked).toBe(false);
    expect(restored.running).toBe(true);
    restored.stopLoop();
  });

  test('bots see armed enemies beyond 300 px and react to being shot while unarmed', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Target', 'bot_react_token_1234');
    startMatchNow(arena);
    freezeBots(arena);
    const me = arena.actorFor(ws);
    me.x = 1000; me.y = 3000; me.hp = 100;
    const bot = [...arena.actors.values()].find((a: any) => a.brain !== null) as any;
    expect(bot).toBeDefined();
    bot.x = 1450; bot.y = 3000; bot.hp = 100; bot.guns[0] = 4; bot.mags[0] = 30; bot.slot = 1; // AK-47
    bot.brain.mode = 0; bot.brain.enemyId = 0; bot.brain.thinkAt = arena.time; bot.brain.hitById = 0;
    arena.matchStartedAt = arena.time - 60_000; // past the opening loot truce
    expect(arena.losClear(bot.x, bot.y, me.x, me.y)).toBe(true);
    arena.tickBots();
    expect(bot.brain.enemyId).toBe(me.id); // 450 px away, with LOS, armed
    expect(bot.brain.mode).toBe(3);

    // Unarmed bot hit from 500 px breaks contact instead of standing still / charging with fists.
    bot.x = 1500; bot.y = 3000; bot.guns[0] = 0; bot.mags[0] = 0; bot.slot = 0; bot.hp = 100;
    bot.brain.mode = 0; bot.brain.enemyId = 0; bot.brain.thinkAt = arena.time;
    bot.brain.hitById = me.id; bot.brain.hitAt = arena.time; bot.brain.lastEnemyAt = -1e9;
    arena.tickBots();
    expect(bot.brain.enemyId).toBe(me.id);
    expect(bot.brain.wantFire).toBe(false);
    expect(bot.brain.wantMoveX).toBeGreaterThan(0.5); // runs away from the shooter (to the right)
  });

  test('bots ignore invulnerable players as targets and attackers', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Ghost', 'bot_ghost_token_12345');
    startMatchNow(arena);
    freezeBots(arena);
    const me = arena.actorFor(ws);
    const bot = [...arena.actors.values()].find((a: any) => a.brain !== null) as any;
    for (const a of arena.actors.values()) if (a !== bot && a !== me) a.state = ST_DEAD;
    arena.matchStartedAt = arena.time - 60_000; // past the opening loot truce
    me.state = ST_ACTIVE; me.x = 1500; me.y = 3000; me.hp = 100; me.armor = 0;
    me.slot = 1; me.guns[0] = 4; me.mags[0] = 30;
    me.invulnerable = true;
    bot.state = ST_ACTIVE; bot.x = 1450; bot.y = 3000; bot.hp = 100; bot.armor = 0;
    bot.guns[0] = 4; bot.mags[0] = 30; bot.slot = 1;
    const b = bot.brain;
    Object.assign(b, {
      mode: 0, enemyId: 0, thinkAt: arena.time, hitById: 0, hitAt: -1e9, lastEnemyAt: -1e9,
      wantMoveX: 0, wantMoveY: 0, wantFire: false, hasGoal: false,
    });
    arena.tickBots();
    expect(b.enemyId).toBe(0);
    expect(b.mode).not.toBe(3);
    expect(b.wantFire).toBe(false);

    // Being hit by an invulnerable attacker does not trigger a fight/flee response either.
    bot.slot = 0; bot.guns[0] = 0; bot.mags[0] = 0;
    b.mode = 0; b.enemyId = 0; b.thinkAt = arena.time; b.hitById = me.id; b.hitAt = arena.time;
    arena.tickBots();
    expect(b.enemyId).toBe(0);
    expect(b.mode).not.toBe(3);
    expect(b.wantFire).toBe(false);

    // Once invulnerability is off, the same nearby armed player is targetable again.
    me.invulnerable = false;
    bot.slot = 1; bot.guns[0] = 4; bot.mags[0] = 30;
    b.mode = 0; b.enemyId = 0; b.thinkAt = arena.time; b.hitById = 0;
    arena.tickBots();
    expect(b.enemyId).toBe(me.id);
    expect(b.mode).toBe(3);
  });

  test('bot count tops the lobby up to TARGET_ACTORS and never exceeds 16 actors', () => {
    const { arena } = makeArena();
    for (let i = 0; i < 11; i++) join(arena, `P${i}`);
    startMatchNow(arena);
    // 11 humans -> 16 - 11 = 5 bots -> 16 actors total.
    expect(arena.actors.size).toBe(16);
    const bots = [...arena.actors.values()].filter((a: any) => a.brain !== null);
    expect(bots.length).toBe(5);

    const { arena: full } = makeArena();
    for (let i = 0; i < 16; i++) join(full, `H${i}`);
    startMatchNow(full);
    expect(full.actors.size).toBe(16); // no bots once 16 humans are present
    expect([...full.actors.values()].filter((a: any) => a.brain !== null).length).toBe(0);
  });

  test('match end -> career update -> next lobby -> next match', () => {
    const sql = new FakeSql();
    const { arena } = makeArena({ sql });
    const ws = join(arena, 'Winner', 'winner_token_12345');
    startMatchNow(arena);
    const me = arena.actorFor(ws);

    // Eliminate every bot so the human is the last one standing.
    for (const a of [...arena.actors.values()]) {
      if (a.id === me.id) continue;
      arena.killActor(a, me, 4);
    }
    arena.runTick(); // end check sees countAlive() <= 1 -> endMatch()
    expect(arena.matchPhase).toBe(MP_ENDED);
    const endEv = ws.events().find((e) => e.t === 'end') as { wid: number; wname: string } | undefined;
    expect(endEv?.wid).toBe(me.id);
    expect(me.cWins).toBe(1);
    expect(me.cMatches).toBe(1);
    expect(me.cKills).toBeGreaterThan(0);
    const row = sql.rows.get('winner_token_12345');
    expect(row).toMatchObject({ wins: 1, matches: 1 });
    expect(row!.kills).toBe(me.cKills);
    expect(ws.lastSnap().own.matchPhase).toBe(MP_ENDED);

    // Ended phase elapses -> bots removed, lobby opens again.
    ticks(arena, Math.ceil(7000 / TICK_MS) + 2);
    expect(arena.matchPhase).toBe(MP_LOBBY);
    expect(arena.actors.size).toBe(1);
    expect(arena.loot.size).toBe(0);
    expect(arena.actorFor(ws).state).toBe(ST_QUEUED);
    expect(arena.actorFor(ws).kills).toBe(0);

    // Lobby countdown elapses -> a fresh match starts with fresh bots.
    ticks(arena, Math.ceil(RECONNECT_GRACE_MS / TICK_MS) + 2);
    expect(arena.matchPhase).toBe(MP_PLAYING);
    expect(arena.actors.size).toBe(13);
    expect(arena.actorFor(ws).cWins).toBe(1);
    ticks(arena, Math.ceil(DROP_MS / TICK_MS) + 2);
    expect(arena.actorFor(ws).state).toBe(ST_ACTIVE);
  });

  test('leaving mid-match holds the character for the grace window, then cleans the empty room', () => {
    const sql = new FakeSql();
    const { arena } = makeArena({ sql });
    const a = join(arena, 'Leaver', 'leaver_token_1234');
    startMatchNow(arena);
    freezeBots(arena);
    expect(arena.actors.size).toBe(13);
    const me = arena.actorFor(a);
    arena.webSocketClose(a, 1005, '', false); // browser ws.close() sends status 1005 (no status)
    // Grace: the character stays in the world (vulnerable) for RECONNECT_GRACE_MS.
    expect(arena.actorFor(a)).toBe(me);
    expect(me.ws).toBe(null);
    expect(me.detachedUntil).toBeGreaterThan(arena.time);
    expect(arena.actors.size).toBe(13);
    expect(sql.rows.get('leaver_token_1234')?.deaths ?? 0).toBe(0); // not dead yet

    // Grace runs out: the actor is removed, an abandoned death + match are recorded, bots go too.
    ticks(arena, Math.ceil(RECONNECT_GRACE_MS / TICK_MS) + 2);
    expect(arena.actors.size).toBe(0);
    expect(arena.loot.size).toBe(0);
    expect(sql.rows.get('leaver_token_1234')).toMatchObject({ deaths: 1, matches: 1 });

    const b = new FakeSocket();
    arena.ctx.acceptWebSocket(b);
    arena.webSocketMessage(b, JSON.stringify({ t: 'hello', name: 'Returner', token: 'returner_token_1234', v: PROTOCOL_VERSION }));
    arena.stopLoop();
    expect(arena.matchPhase).toBe(MP_LOBBY);
    expect(arena.actors.size).toBe(1);
    expect(arena.actorFor(b).state).toBe(ST_QUEUED);
  });

  test('reconnecting inside the grace window rebinds to the same character', () => {
    const { arena } = makeArena();
    const a = join(arena, 'Hero', 'hero_token_123456');
    startMatchNow(arena);
    freezeBots(arena);
    const me = arena.actorFor(a);
    me.hp = 63; me.armor = 25; me.guns[0] = 4; me.mags[0] = 17; me.slot = 1; me.kills = 2;
    const oldId = me.id;
    arena.webSocketClose(a, 1006, '', false);
    expect(me.ws).toBe(null);
    ticks(arena, 60); // 3 s later, still inside the 12 s grace
    const b = new FakeSocket();
    arena.ctx.acceptWebSocket(b);
    arena.webSocketMessage(b, JSON.stringify({ t: 'hello', name: 'SomebodyElse', token: 'hero_token_123456', v: PROTOCOL_VERSION }));
    arena.stopLoop();
    expect(arena.actors.size).toBe(13); // no extra actor created
    const reborn = arena.actorFor(b);
    expect(reborn).toBe(me);
    expect(reborn.id).toBe(oldId);
    expect(reborn.ws).toBe(b);
    expect(reborn.detachedUntil).toBe(0);
    expect(reborn.state).toBe(ST_ACTIVE);
    expect(reborn.hp).toBe(63);
    expect(reborn.armor).toBe(25);
    expect(reborn.guns[0]).toBe(4);
    expect(reborn.mags[0]).toBe(17);
    expect(reborn.kills).toBe(2);
    const welcome = b.events().find((e) => e.t === 'welcome') as { id: number; v: number } | undefined;
    expect(welcome?.id).toBe(oldId);
    expect(welcome?.v).toBe(PROTOCOL_VERSION);
    // The command timeline restarts cleanly at seq 1 for the rebound socket.
    ticks(arena, 2);
    command(b, arena, { seq: 1, mx: 127, my: 0 });
    ticks(arena, 2);
    expect(reborn.ackSeq).toBe(1);
  });

  test('a second tab with the same token takes over the character (old socket gets 4003)', () => {
    const { arena } = makeArena();
    const first = join(arena, 'Tabber', 'tabber_token_12345');
    startMatchNow(arena);
    const me = arena.actorFor(first);
    const second = new FakeSocket();
    arena.ctx.acceptWebSocket(second);
    arena.webSocketMessage(second, JSON.stringify({ t: 'hello', name: 'Tabber', token: 'tabber_token_12345', v: PROTOCOL_VERSION }));
    arena.stopLoop();
    expect(first.closed?.code).toBe(4003);
    expect(arena.actors.size).toBe(13);
    expect(arena.actorFor(second)).toBe(me);
    expect(me.ws).toBe(second);
    expect(arena.actorFor(first)).toBe(me); // attachment still resolves, but first is no longer bound
  });

  test('abandoning past the grace window forfeits a fresh mid-match drop with the same token', () => {
    const { arena } = makeArena();
    const stay = join(arena, 'Stay', 'stay_token_1234567');
    const leaver = join(arena, 'Leaver', 'leaver_token_12345');
    startMatchNow(arena);
    freezeBots(arena);
    arena.webSocketClose(leaver, 1006, '', false);
    ticks(arena, Math.ceil(RECONNECT_GRACE_MS / TICK_MS) + 2);
    expect(arena.matchPhase).toBe(MP_PLAYING);
    expect(arena.actorFor(stay)).toBeTruthy();
    // Same token returns inside the drop window: spectates instead of dropping with a fresh character.
    const back = new FakeSocket();
    arena.ctx.acceptWebSocket(back);
    arena.webSocketMessage(back, JSON.stringify({ t: 'hello', name: 'Leaver', token: 'leaver_token_12345', v: PROTOCOL_VERSION }));
    arena.stopLoop();
    expect(arena.actorFor(back).state).toBe(ST_QUEUED);
    // A different token can still drop in normally.
    const fresh = new FakeSocket();
    arena.ctx.acceptWebSocket(fresh);
    arena.webSocketMessage(fresh, JSON.stringify({ t: 'hello', name: 'Fresh', token: 'fresh_token_123456', v: PROTOCOL_VERSION }));
    arena.stopLoop();
    expect(arena.actorFor(fresh).state).toBe(ST_CHOOSING);
  });

  test('a stalled command backlog is fast-forwarded instead of lingering as input lag', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Laggy');
    startMatchNow(arena);
    const me = arena.actorFor(ws);
    // Simulate a server stall: the client kept sending 30 Hz commands; 12 pile up.
    for (let i = 1; i <= 12; i++) command(ws, arena, { seq: i, mx: 127, my: 0 });
    expect(me.cmds.length).toBe(12);
    arena.runTick();
    expect(me.cmds.length).toBeLessThanOrEqual(1);
    expect(me.ackSeq).toBe(12); // skipped slots are acknowledged in one jump
    // Keep sending at 30 Hz (2 cmds, 1, 2, 1, 2, …) for 60 ticks: the backlog stays tiny.
    let seq = 12;
    for (let tick = 0; tick < 60; tick++) {
      const n = tick % 2 === 0 ? 2 : 1;
      for (let k = 0; k < n; k++) {
        seq++;
        command(ws, arena, { seq, mx: 127, my: 0 });
      }
      arena.runTick();
    }
    expect(seq - me.ackSeq).toBeLessThanOrEqual(3);
  });

  test('edge actions in skipped backlog commands are folded into the newest command', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Edger');
    startMatchNow(arena);
    const me = arena.actorFor(ws);
    me.hp = 50; me.stim = 2;
    for (let i = 1; i <= 10; i++) {
      command(ws, arena, { seq: i, mx: 0, my: 0, buttons: i === 3 ? BTN_HEAL : 0, arg: i === 3 ? 1 : 0 });
    }
    arena.runTick();
    expect(me.healType).toBe(1); // the heal pressed mid-backlog still started
    expect(me.ackSeq).toBe(10);
  });

  test('BTN_DROP is folded when the command queue is full or a backlog is drained', () => {
    const { arena, ws, me } = activeHuman();
    me.guns[0] = 4; me.guns[1] = 7; me.mags[0] = 30; me.mags[1] = 30; me.slot = 1;
    for (let i = 1; i <= 20; i++) {
      command(ws, arena, { seq: i, mx: 0, my: 0, buttons: i === 17 ? BTN_DROP : 0, slot: 1 });
    }
    arena.runTick();
    expect(me.guns[0]).toBe(7); // AK dropped, M4 compacted into slot 1
    expect(me.guns[1]).toBe(0);

    const second = activeHuman();
    second.me.guns[0] = 4; second.me.guns[1] = 7; second.me.mags[0] = 30; second.me.mags[1] = 30; second.me.slot = 1;
    for (let i = 1; i <= 9; i++) {
      command(second.ws, second.arena, { seq: i, mx: 0, my: 0, buttons: i === 2 ? BTN_DROP : 0, slot: 1 });
    }
    second.arena.runTick();
    expect(second.me.guns[0]).toBe(7);
    expect(second.me.guns[1]).toBe(0);
  });

  test('a dead player removed mid-match cannot reconnect to drop again during the drop window', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Fallen', 'fallen_token_123456');
    startMatchNow(arena);
    freezeBots(arena);
    const me = arena.actorFor(ws);
    arena.killActor(me, null, ZONE_WEAPON); // dies while connected; dead actors are removed immediately on close
    arena.webSocketClose(ws, 1006, '', false);
    expect(arena.actors.has(me.id)).toBe(false);
    const back = new FakeSocket();
    arena.ctx.acceptWebSocket(back);
    arena.webSocketMessage(back, JSON.stringify({ t: 'hello', name: 'Fallen', token: 'fallen_token_123456', v: PROTOCOL_VERSION }));
    arena.stopLoop();
    expect(arena.actorFor(back).state).toBe(ST_QUEUED); // no fresh second life
  });

  test('grace-expiry disconnect drops loot and broadcasts a kill like Escape leave', () => {
    const sql = new FakeSql();
    const { arena } = makeArena({ sql });
    const stay = join(arena, 'Stay', 'stay_grace_token_1234');
    const drop = join(arena, 'Dropout', 'dropout_grace_token_1');
    startMatchNow(arena);
    freezeBots(arena);
    const md = arena.actorFor(drop);
    const ms = arena.actorFor(stay);
    md.x = 1500; md.y = 3000; ms.x = 1700; ms.y = 3000;
    md.guns[0] = 4; md.mags[0] = 30; md.hasBag = true; md.medkits = 2;
    arena.webSocketClose(drop, 1006, '', false);
    stay.sent.length = 0;
    const lootBefore = arena.loot.size;
    ticks(arena, Math.ceil(RECONNECT_GRACE_MS / TICK_MS) + 2);
    expect(arena.actors.has(md.id)).toBe(false);
    expect(arena.matchPhase).toBe(MP_PLAYING);
    expect(arena.loot.size).toBeGreaterThan(lootBefore);
    expect(stay.events().some((e) => e.t === 'kill' && e.vid === md.id)).toBe(true);
    expect(sql.rows.get('dropout_grace_token_1')).toMatchObject({ deaths: 1, matches: 1 });
  });

  test('simultaneous final deaths produce no winner and no placement #1', () => {
    const { arena } = makeArena();
    const wa = join(arena, 'FinalA', 'final_a_token_123456');
    const wb = join(arena, 'FinalB', 'final_b_token_123456');
    startMatchNow(arena);
    freezeBots(arena);
    const ma = arena.actorFor(wa), mb = arena.actorFor(wb);
    for (const q of [...arena.actors.values()]) if (q.brain !== null) arena.killActor(q, null, 0);
    arena.killActor(ma, null, ZONE_WEAPON);
    arena.killActor(mb, null, ZONE_WEAPON);
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_ENDED);
    expect(arena.winnerId).toBe(0);
    expect(arena.winnerName).toBe('Nobody');
    const endA = wa.events().find((e) => e.t === 'end') as Record<string, unknown>;
    const endB = wb.events().find((e) => e.t === 'end') as Record<string, unknown>;
    expect(endA.win).toBe(false);
    expect(endB.win).toBe(false);
    expect(endA.placement).not.toBe(1);
    expect(endB.placement).not.toBe(1);
  });

  test('client command rate is token-bucketed (cannot speed-hack)', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Speedy');
    arena.phaseEndsAt = arena.time;
    arena.runTick();
    ticks(arena, 50); // human is active
    const me = arena.actorFor(ws);
    const x0 = me.x;
    // Flood 50 move-right commands in one tick; only ~2 fit the 1.5/tick allowance.
    for (let i = 0; i < 50; i++) command(ws, arena, { seq: i + 1, mx: 127, my: 0 });
    arena.runTick();
    const moved = me.x - x0;
    // The burst allowance is capped at 4 commands (4 * 33.3 ms * 265 px/s ≈ 35.3 px), and the
    // sustained rate is 1.5 commands/tick - nowhere near 50 commands (≈ 440 px).
    expect(moved).toBeGreaterThan(4);
    expect(moved).toBeLessThan(45);
  });
});
describe('Arena: joining rules', () => {
  test('mid-match join inside the drop window can choose a spot, outside it spectates', () => {
    const { arena } = makeArena();
    join(arena, 'Early');
    startMatchNow(arena);
    freezeBots(arena);
    ticks(arena, 100); // +5 s, well inside the 20 s drop window
    const chooser = join(arena, 'Chooser');
    arena.runTick();
    expect(arena.actorFor(chooser).state).toBe(ST_CHOOSING);
    expect(chooser.lastSnap().own.state).toBe(ST_CHOOSING);
    arena.webSocketMessage(chooser, JSON.stringify({ t: 'drop', x: 2000, y: 2000 }));
    expect(arena.actorFor(chooser).state).toBe(ST_DROPPING);
    ticks(arena, Math.ceil(DROP_MS / TICK_MS) + 2);
    expect(arena.actorFor(chooser).state).toBe(ST_ACTIVE);
    expect(arena.matchActors).toBe(14);
    expect(chooser.lastSnap().own.aliveCount).toBe(14);

    // Past the drop window: new arrivals wait as spectators.
    ticks(arena, Math.ceil((DROP_WINDOW_MS - 5000) / TICK_MS));
    const late = join(arena, 'Late');
    const la = arena.actorFor(late);
    expect(la.state).toBe(ST_QUEUED);
    // A drop request while queued during PLAYING is ignored.
    arena.webSocketMessage(late, JSON.stringify({ t: 'drop', x: 2100, y: 2100 }));
    expect(la.state).toBe(ST_QUEUED);
  });

  test('choosing humans auto-drop after AUTO_DROP_MS', () => {
    const { arena } = makeArena();
    join(arena, 'Early');
    startMatchNow(arena);
    freezeBots(arena);
    ticks(arena, 40);
    const chooser = join(arena, 'AFK');
    arena.runTick();
    expect(arena.actorFor(chooser).state).toBe(ST_CHOOSING);
    ticks(arena, Math.ceil(8000 / TICK_MS) + 2);
    expect(arena.actorFor(chooser).state).toBe(ST_DROPPING);
    ticks(arena, Math.ceil(DROP_MS / TICK_MS) + 2);
    expect(arena.actorFor(chooser).state).toBe(ST_ACTIVE);
  });

  test('drop choice made during the lobby is honoured at match start', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Planner');
    arena.webSocketMessage(ws, JSON.stringify({ t: 'drop', x: 3000, y: 3000 }));
    startMatchNow(arena);
    const me = arena.actorFor(ws);
    expect(me.state).toBe(ST_ACTIVE);
    // The road crossroads at the centre is open ground: only the ±12 px scatter applies.
    expect(Math.hypot(me.x - 3000, me.y - 3000)).toBeLessThan(25);
  });

  test('room capacity is enforced on hello with close code 4001 (no pre-upgrade 503)', () => {
    const { arena } = makeArena();
    for (let i = 0; i < 24; i++) join(arena, `P${i}`);
    // A 25th hello on an accepted socket is rejected with 4001 (browsers can read this close
    // code and back off, unlike an HTTP 503 during the handshake which surfaces as 1006).
    const ws = new FakeSocket();
    arena.ctx.acceptWebSocket(ws);
    arena.webSocketMessage(ws, JSON.stringify({ t: 'hello', name: 'Late', token: 'late_token_123456', v: PROTOCOL_VERSION }));
    expect(ws.closed?.code).toBe(4001);
    expect(arena.actors.size).toBe(24);
  });

  test('protocol version mismatch is rejected with close code 4002', () => {
    const { arena } = makeArena();
    const ws = new FakeSocket();
    arena.ctx.acceptWebSocket(ws);
    arena.webSocketMessage(ws, JSON.stringify({ t: 'hello', name: 'Old', token: 'old_token_1234567', v: PROTOCOL_VERSION + 1 }));
    expect(ws.closed?.code).toBe(CLOSE_VERSION_MISMATCH);
    expect(arena.actors.size).toBe(0);
    // Clients that predate the handshake (no v) are treated as version 1 and still accepted.
    const legacy = new FakeSocket();
    arena.ctx.acceptWebSocket(legacy);
    arena.webSocketMessage(legacy, JSON.stringify({ t: 'hello', name: 'Legacy', token: 'legacy_token_1234' }));
    arena.stopLoop();
    expect(arena.actors.size).toBe(1);
  });
});
