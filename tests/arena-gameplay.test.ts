import { describe, expect, test } from 'bun:test';
import { BTN_ATTACK, BTN_DROP, BTN_INTERACT, BTN_RELOAD, BTN_SPRINT, BTN_VEHICLE, PROTOCOL_VERSION, qAng, DROP_MS, GUNS, HEAL_CAST_MS, LOOT, MAX_HP, MEDKIT_CAP, MEDKIT_HEAL, MP_ENDED, MP_LOBBY, MP_PLAYING, HIT_R, PLAYER_R, REGEN_CAP, REGEN_HEAL, ST_ACTIVE, ST_CHOOSING, ST_DEAD, ST_QUEUED, STAMINA_RECOVER, STIM_CAP, STIM_HEAL, TICK_MS, VEHICLE_WEAPON, WORLD_H, WORLD_W, ZONE_PHASES, ZONE_WEAPON, applyArmorDamage, zoneShrinkDurationMs, makeArena, FakeSocket, join, ticks, freezeBots, activeHuman, startMatchNow, command } from './arena-harness';

describe('Arena: combat, gear & healing', () => {
  test('armor soaks damage point-for-point with 10% leak and excess hits HP in full', () => {
    const { arena, me } = activeHuman();
    me.armor = 45;
    me.hp = 100;
    me.guns[0] = 4; me.mags[0] = 30;
    arena.damageActor(me, 50, null, 4, 0, 0, false);
    expect(me.armor).toBe(0);
    expect(me.hp).toBeCloseTo(100 - 9.5, 5); // 45 soaked -> 4.5 leaks, 5 excess hits HP
    // Formula helper checks the documented example exactly.
    expect(applyArmorDamage(45, 50)).toEqual({ armor: 0, hpLoss: 9.5 });
    // While armor remains, only 10% of soaked damage reaches HP.
    me.armor = 80; me.hp = 100;
    arena.damageActor(me, 30, null, 4, 0, 0, false);
    expect(me.armor).toBe(50);
    expect(me.hp).toBeCloseTo(97, 5);
    // Lethal hit: armor broken, dies, drops loot (gun + leftover armor tier).
    me.armor = 10; me.hp = 5;
    const lootBefore = arena.loot.size;
    arena.damageActor(me, 25, null, 4, 0, 0, false);
    expect(me.state).toBe(ST_DEAD);
    expect(me.cDeaths).toBe(1);
    expect(arena.loot.size).toBeGreaterThan(lootBefore);
    const dropped = [...arena.loot.values()].map((l: any) => l.kind);
    expect(dropped).toContain(4);
  });

  test('armor tiers add 25 / 50 / 100 up to 100 with no 50 cap', () => {
    const { arena, me } = activeHuman();
    me.armor = 0; me.x = 1500; me.y = 3000;
    arena.spawnLoot(LOOT.ARMOR_T1, me.x, me.y, 1); // +25 -> 25
    arena.tickWorld();
    expect(me.armor).toBe(25);
    arena.spawnLoot(LOOT.ARMOR_T1, me.x, me.y, 1); // +25 -> 50
    arena.tickWorld();
    expect(me.armor).toBe(50);
    arena.spawnLoot(LOOT.ARMOR_T1, me.x, me.y, 1); // +25 -> 75: light can pass 50
    arena.tickWorld();
    expect(me.armor).toBe(75);
    arena.spawnLoot(LOOT.ARMOR_T1, me.x, me.y, 1); // +25 -> 100
    arena.tickWorld();
    expect(me.armor).toBe(100);
    arena.spawnLoot(LOOT.ARMOR_T1, me.x, me.y, 1); // at cap, stays on ground
    arena.tickWorld();
    expect(me.armor).toBe(100);
    expect([...arena.loot.values()].filter((l: any) => l.kind === LOOT.ARMOR_T1).length).toBe(1);

    me.armor = 0;
    arena.loot.clear();
    arena.spawnLoot(LOOT.ARMOR_T2, me.x, me.y, 1); // +50 -> 50
    arena.tickWorld();
    expect(me.armor).toBe(50);
    arena.spawnLoot(LOOT.ARMOR_T2, me.x, me.y, 1); // +50 -> 100
    arena.tickWorld();
    expect(me.armor).toBe(100);

    me.armor = 10;
    arena.loot.clear();
    arena.spawnLoot(LOOT.ARMOR_T3, me.x, me.y, 1); // +100 -> 100 from any armor
    arena.tickWorld();
    expect(me.armor).toBe(100);
  });

  test('storm damage ignores armor and credits "The Storm"', () => {
    const { arena, ws, me } = activeHuman();
    me.armor = 60;
    me.hp = 10;
    arena.zoneView = { ...arena.zoneView, cx: 2000, cy: 2000, cr: 1 };
    me.x = 4000; me.y = 4000;
    arena.tickWorld();
    expect(me.armor).toBe(60);
    expect(me.hp).toBeLessThan(10);
    me.hp = 0.01;
    arena.tickWorld();
    expect(me.state).toBe(ST_DEAD);
    const kill = ws.events().find((e) => e.t === 'kill' && e.vid === me.id) as { kn: string; w: number } | undefined;
    expect(kill?.w).toBe(ZONE_WEAPON);
    expect(kill?.kn).toBe('The Storm');
  });

  test('stim (+20) and medkit (+40) heal instantly after their cast; damage interrupts without consuming', () => {
    const { arena, me } = activeHuman();
    me.hp = 50;
    me.stim = 2;
    arena.tryHeal(me, 1);
    expect(me.healType).toBe(1);
    ticks(arena, 3);
    expect(me.hp).toBe(50); // still in the short use animation
    // Interrupt with a hit.
    arena.damageActor(me, 5, null, 1, 0, 0, false);
    expect(me.healType).toBe(0);
    expect(me.hp).toBe(45);
    expect(me.stim).toBe(2); // not consumed
    // Start again and let the animation finish: +20 applies in one jump.
    arena.tryHeal(me, 1);
    ticks(arena, Math.ceil(HEAL_CAST_MS[1] / TICK_MS) + 2);
    expect(me.healType).toBe(0);
    expect(me.hp).toBeCloseTo(45 + STIM_HEAL, 5);
    expect(me.stim).toBe(1);
    // Medkit: +40 after its longer animation.
    me.hp = 10; me.medkits = 1;
    arena.tryHeal(me, 2);
    expect(me.healType).toBe(2);
    ticks(arena, Math.ceil(HEAL_CAST_MS[2] / TICK_MS) + 2);
    expect(me.hp).toBeCloseTo(10 + MEDKIT_HEAL, 5);
    expect(me.medkits).toBe(0);
    // Healing at full health is refused; no item is consumed.
    me.hp = MAX_HP;
    me.stim = 1;
    arena.tryHeal(me, 1);
    expect(me.healType).toBe(0);
    expect(me.stim).toBe(1);
  });

  test('regen drip heals +50 over 5 seconds, is consumed on start and interrupted by damage', () => {
    const { arena, ws, me } = activeHuman();
    me.hp = 20;
    me.regen = 1;
    arena.tryHeal(me, 3);
    expect(me.regenUntil).toBeGreaterThan(arena.time);
    expect(me.healType).toBe(0); // non-blocking: it is not a stim/medkit cast
    expect(me.regen).toBe(0); // consumed up front
    ticks(arena, 40); // 2 s -> +20 HP
    expect(me.hp).toBeGreaterThan(38);
    expect(me.hp).toBeLessThan(42);
    expect(me.regenUntil).toBeGreaterThan(arena.time);
    expect(ws.lastSnap().own.healType).toBe(3); // HUD still shows the regen status bar
    expect(ws.lastSnap().own.healMs).toBeGreaterThan(2500);
    // Duration completes: +50 total spread over the channel, capped at MAX_HP.
    ticks(arena, Math.ceil((HEAL_CAST_MS[3] - 2000) / TICK_MS) + 2);
    expect(me.regenUntil).toBe(0);
    expect(me.hp).toBeCloseTo(20 + REGEN_HEAL, 1);
    expect(me.regen).toBe(0);
    expect(ws.lastSnap().own.healType).toBe(0);

    // Interruption stops the trickle and loses the rest of the drip.
    me.hp = 30;
    me.regen = 1;
    arena.tryHeal(me, 3);
    ticks(arena, 20); // 1 s -> ~+10
    const mid = me.hp;
    expect(mid).toBeGreaterThan(38);
    arena.damageActor(me, 1, null, 1, 0, 0, false);
    expect(me.regenUntil).toBe(0);
    const afterHit = me.hp;
    ticks(arena, 40);
    expect(me.hp).toBe(afterHit); // no more healing
    expect(me.regen).toBe(0);
  });

  test('regen drip does not lock actions: move, sprint, shoot, reload, heal and drive while it ticks', () => {
    const { arena, ws, me } = activeHuman();
    me.x = 1500; me.y = 3000; me.hp = 20; me.regen = 1; me.regenUntil = 0; me.healType = 0;
    me.stamina = 100; me.exhausted = false; me.slowUntil = 0; me.armor = 0;
    arena.tryHeal(me, 3);
    expect(me.regenUntil).toBeGreaterThan(arena.time);
    // A second regen while one is active is refused without consuming the item.
    me.regen = 1;
    arena.tryHeal(me, 3);
    expect(me.regen).toBe(1);
    expect(me.regenUntil).toBeGreaterThan(arena.time + 4500);

    // Sprinting + moving at full speed (not 50% heal-slow): 265 * 1.28 / 30 = 11.3 px.
    me.guns = [0, 0, 0, 0]; me.mags = [0, 0, 0, 0]; me.slot = 0;
    const x0 = me.x;
    command(ws, arena, { mx: 127, my: 0, buttons: BTN_SPRINT, slot: 0 });
    arena.runTick();
    expect(me.x - x0).toBeGreaterThan(10.5);
    expect(me.stamina).toBeLessThan(100);

    // Shooting works during the drip.
    me.x = 1500; me.y = 3000; me.guns[0] = 4; me.mags[0] = 30; me.slot = 1; me.stamina = 100;
    ws.sent.length = 0;
    command(ws, arena, { aim: qAng(0), buttons: BTN_ATTACK, slot: 1 });
    arena.runTick();
    expect(me.mags[0]).toBe(29);
    expect(ws.events().some((e) => e.t === 'sh' && e.o === me.id)).toBe(true);

    // Reloading works during the drip.
    me.mags[0] = 5; me.reserveHeavy = 30; me.reloadUntil = 0; me.reloadSlot = 0;
    command(ws, arena, { buttons: BTN_RELOAD, slot: 1 });
    arena.runTick();
    expect(me.reloadUntil).toBeGreaterThan(arena.time);
    arena.cancelReload(me);

    // A stim cast can start while the regen keeps ticking; both heal.
    me.hp = 40; me.stim = 1;
    arena.tryHeal(me, 1);
    expect(me.healType).toBe(1);
    ticks(arena, Math.ceil(HEAL_CAST_MS[1] / TICK_MS) + 2);
    expect(me.healType).toBe(0);
    expect(me.regenUntil).toBeGreaterThan(arena.time); // drip still has time left
    expect(me.hp).toBeGreaterThan(40 + STIM_HEAL + 4);

    // Entering a vehicle no longer cancels the regen drip.
    const v = [...arena.vehicles.values()][0];
    v.x = me.x + 24; v.y = me.y; v.ang = 0; v.speed = 0; v.driverId = 0;
    me.slot = 0;
    command(ws, arena, { buttons: BTN_VEHICLE, slot: 0 });
    arena.runTick();
    expect(me.vehicleId).toBe(v.id);
    expect(me.regenUntil).toBeGreaterThan(arena.time);
  });

  test('healer inventory caps (5 stims / 3 medkits / 2 regen) stop auto-pickup', () => {
    const { arena, me } = activeHuman();
    me.stim = 0; me.medkits = 0; me.regen = 0;
    arena.loot.clear();
    arena.spawnLoot(LOOT.STIM, me.x, me.y, 9);
    arena.spawnLoot(LOOT.MEDKIT, me.x, me.y, 9);
    arena.spawnLoot(LOOT.REGEN, me.x, me.y, 9);
    arena.tickWorld();
    expect(me.stim).toBe(STIM_CAP);
    expect(me.medkits).toBe(MEDKIT_CAP);
    expect(me.regen).toBe(REGEN_CAP);
    // Partial stacks stay on the ground.
    expect([...arena.loot.values()].some((l: any) => l.kind === LOOT.STIM)).toBe(true);
  });

  test('reload moves rounds from reserve into the magazine after the reload time', () => {
    const { arena, me } = activeHuman();
    me.guns[0] = 4; me.mags[0] = 3; me.reserveHeavy = 20; me.slot = 1;
    arena.startReload(me);
    expect(me.reloadUntil).toBeGreaterThan(arena.time);
    ticks(arena, 10);
    expect(me.mags[0]).toBe(3); // still reloading
    ticks(arena, Math.ceil((GUNS[4]!.reload * 1000) / TICK_MS));
    expect(me.mags[0]).toBe(23); // 3 + min(27 needed, 20 in reserve)
    expect(me.reserveHeavy).toBe(0);
    // No reserve -> reload refuses.
    me.mags[0] = 5;
    arena.startReload(me);
    expect(me.reloadUntil).toBe(0);
  });

  test('E fills 3 default gun slots; a 4th pickup replaces the active slot and drops the old gun', () => {
    const { arena, ws, me } = activeHuman();
    const gunLoot = arena.spawnLoot(2, me.x + 20, me.y, 30); // MP9
    command(ws, arena, { buttons: BTN_INTERACT, slot: 0 });
    arena.runTick();
    expect(me.guns[0]).toBe(2);
    expect(me.mags[0]).toBe(30);
    expect(me.slot).toBe(1);
    expect(arena.loot.has(gunLoot.id)).toBe(false);

    // Second and third guns fill slots 2 and 3.
    arena.spawnLoot(4, me.x + 20, me.y, 30);
    command(ws, arena, { buttons: BTN_INTERACT, slot: 1 });
    arena.runTick();
    expect(me.guns[1]).toBe(4);
    expect(me.slot).toBe(2);
    arena.spawnLoot(1, me.x + 20, me.y, 20);
    command(ws, arena, { buttons: BTN_INTERACT, slot: 2 });
    arena.runTick();
    expect(me.guns[2]).toBe(1);
    expect(me.slot).toBe(3);

    // Without a Bag there is no slot 4: the fourth gun replaces the selected slot 1 and drops the MP9.
    arena.spawnLoot(3, me.x + 20, me.y, 6);
    command(ws, arena, { buttons: BTN_INTERACT, slot: 1 });
    arena.runTick();
    expect(me.guns[0]).toBe(3);
    expect(me.guns[3]).toBe(0);
    expect(me.hasBag).toBe(false);
    const droppedKinds = [...arena.loot.values()].map((l: any) => l.kind);
    expect(droppedKinds).toContain(2);

    // Selecting slot 4 without a bag is ignored.
    command(ws, arena, { slot: 4 });
    arena.runTick();
    expect(me.slot).toBe(1);
  });

  test('G unloads the gun into storage, drops it empty, compacts later slots and selects the previous slot', () => {
    const { arena, ws, me } = activeHuman();
    me.hasBag = true;
    // Slots 1-4: AK-47 (23), Deagle (7), MP9 (30), M4A4 (12).
    me.guns = [4, 6, 2, 7]; me.mags = [23, 7, 30, 12];
    me.nextGunAttackAt = [5, 10, 15, 20];
    me.reserveHeavy = 100; me.reserveLight = 5; me.slot = 1;
    // Dropping with fists selected does nothing.
    command(ws, arena, { slot: 0, buttons: BTN_DROP });
    arena.runTick();
    expect(arena.loot.size).toBe(0);
    // Drop slot 2 (Deagle, 7 heavy rounds) aiming right: every round moves to storage, the gun
    // lands empty in front of the player pointing along the aim, slots compact [1,2,3,4] -> [1,3,4].
    command(ws, arena, { aim: 0, slot: 2, buttons: BTN_DROP });
    arena.runTick();
    expect(me.guns).toEqual([4, 2, 7, 0]);
    expect(me.mags).toEqual([23, 30, 12, 0]);
    expect(me.nextGunAttackAt).toEqual([5, 15, 20, 0]); // each gun's cooldown moves with it
    expect(me.slot).toBe(1); // switches to the slot before the dropped one (AK-47)
    expect(me.reserveHeavy).toBe(107);
    expect(me.reserveLight).toBe(5);
    const dropped = [...arena.loot.values()].find((l: any) => l.kind === 6)!;
    expect(dropped).toBeDefined();
    expect(dropped.qty).toBe(0);
    expect(dropped.x).toBeGreaterThan(me.x + 20);
    expect(Math.abs(dropped.y - me.y)).toBeLessThan(2);
    expect(dropped.ang).toBeCloseTo(0, 2);
    // Picking the empty dropped gun back up fills the first empty slot (4), with 0 rounds.
    command(ws, arena, { buttons: BTN_INTERACT, slot: 0, aim: 0 });
    arena.runTick();
    expect(me.guns).toEqual([4, 2, 7, 6]);
    expect(me.mags).toEqual([23, 30, 12, 0]);
    expect(me.slot).toBe(4);
    // Dropping into a nearly full reserve still unloads everything into storage (above the
    // pickup cap); the gun drops empty either way.
    arena.loot.clear();
    me.guns = [4, 0, 0, 0]; me.mags = [30, 0, 0, 0]; me.slot = 1; me.reserveHeavy = 170; // heavy cap 180
    command(ws, arena, { aim: qAng(Math.PI / 2), slot: 1, buttons: BTN_DROP });
    arena.runTick();
    const dropped2 = [...arena.loot.values()].find((l: any) => l.kind === 4)!;
    expect(me.reserveHeavy).toBe(200);
    expect(dropped2.qty).toBe(0);
    expect(dropped2.ang).toBeCloseTo(Math.PI / 2, 2);
    expect(me.guns).toEqual([0, 0, 0, 0]);
    expect(me.slot).toBe(0); // dropping slot 1 has no slot before it -> fists
    // World-spawned guns get a random floor direction.
    const worldGun = arena.spawnLoot(2, me.x + 200, me.y, 30);
    expect(worldGun.ang).toBeGreaterThanOrEqual(0);
    expect(worldGun.ang).toBeLessThan(Math.PI * 2);
  });

  test('fists punch hard, shove, chill (slow) the victim, and let the puncher sprint', () => {
    const { arena } = makeArena();
    const wsA = join(arena, 'Puncher', 'puncher_token_12345');
    const wsB = join(arena, 'Runner', 'runner_token_123456');
    startMatchNow(arena);
    for (const a of arena.actors.values()) if (a.brain !== null) a.brain = null; // freeze bots
    arena.loot.clear();
    const A = arena.actorFor(wsA);
    const B = arena.actorFor(wsB);
    A.x = 1500; A.y = 3000; A.stamina = 100; A.exhausted = false; A.slowUntil = 0;
    B.x = 1560; B.y = 3000; B.hp = 100; B.armor = 0; B.stamina = 100; B.exhausted = false; B.slowUntil = 0;
    ticks(arena, 1);
    // Baseline walk: 265 px/s * 0.05 s = 13.25 px per server tick.
    command(wsB, arena, { mx: 0, my: 127 });
    arena.runTick();
    const walk1 = B.y - 3000;
    expect(walk1).toBeGreaterThan(12.5);
    expect(walk1).toBeLessThan(14);

    // A punches while holding Sprint + moving: 28 damage, chill debuff, heavy shove.
    const ay0 = A.y;
    const aim = Math.atan2(B.y - A.y, B.x - A.x);
    command(wsA, arena, { aim: qAng(aim), mx: 0, my: 127, buttons: BTN_ATTACK | BTN_SPRINT, slot: 0 });
    arena.runTick();
    expect(B.hp).toBe(72); // 28 dmg per punch (was 14)
    expect(B.slowUntil).toBeGreaterThan(arena.time + 1000); // chilled for 1.6 s
    expect(B.kx).toBeGreaterThan(150); // heavy shove (decayed once by the movement tick)
    // A kept sprinting while punching: 265 * 1.28 * 0.05 = 16.96 px (walking would be 13.25 px).
    expect(A.y - ay0).toBeGreaterThan(10.5);
    expect(A.stamina).toBeLessThan(100);
    // Snapshots carry the debuff: B sees own.slowMs, A sees B's slowed flag.
    expect(wsB.lastSnap().own.slowMs).toBeGreaterThan(1000);
    expect(wsA.lastSnap().players.find((p) => p.id === B.id)?.slowed).toBe(true);

    // Chilled target walks 80% slower: 265 * 0.2 * 0.05 = 2.65 px per tick.
    B.x = 1560; B.y = 3000; B.kx = 0; B.ky = 0;
    command(wsB, arena, { mx: 0, my: 127 });
    arena.runTick();
    const walkSlow = B.y - 3000;
    expect(walkSlow).toBeGreaterThan(2.4);
    expect(walkSlow).toBeLessThan(2.9);
    // Expiry restores full walking speed.
    B.y = 3000; B.slowUntil = arena.time - 1;
    command(wsB, arena, { mx: 0, my: 127 });
    arena.runTick();
    expect(B.y - 3000).toBeGreaterThan(8);

    // Faster 0.32 s cooldown: an immediate follow-up punch is refused, one after ~0.33 s lands.
    // First let A's command clock advance past the debuff-test window (commands only advance when sent).
    for (let i = 0; i < 11; i++) { command(wsA, arena, { aim: 0, slot: 0 }); arena.runTick(); }
    command(wsB, arena, { mx: 0, my: 0, buttons: 0 });
    arena.runTick();
    A.x = 1500; A.y = 3000; B.x = 1560; B.y = 3000; B.kx = 0; B.ky = 0; B.hp = 100;
    command(wsA, arena, { aim: 0, buttons: BTN_ATTACK, slot: 0 });
    arena.runTick();
    expect(B.hp).toBe(72);
    command(wsA, arena, { aim: 0, buttons: BTN_ATTACK, slot: 0 });
    arena.runTick();
    expect(B.hp).toBe(72); // still on cooldown
    B.x = 1560; B.y = 3000; B.kx = 0; B.ky = 0; // stay in punch reach through knockback
    for (let i = 0; i < 10; i++) {
      command(wsA, arena, { aim: 0, buttons: BTN_ATTACK, slot: 0 });
      arena.runTick();
    }
    expect(B.hp).toBe(44); // second punch landed 0.33 s later
  });

  test('a Bag unlocks gun slot 4 (and drops again with all four guns on death)', () => {
    const { arena, ws, me } = activeHuman();
    expect(me.hasBag).toBe(false);
    arena.spawnLoot(LOOT.BAG, me.x, me.y, 1);
    arena.tickWorld();
    expect(me.hasBag).toBe(true);
    // A second bag is left on the ground once carried.
    arena.spawnLoot(LOOT.BAG, me.x, me.y, 1);
    arena.tickWorld();
    expect([...arena.loot.values()].filter((l: any) => l.kind === LOOT.BAG).length).toBe(1);
    arena.loot.clear();
    // Four guns now fill slots 1..4 without replacing anything.
    for (const gun of [2, 4, 1, 6]) {
      arena.spawnLoot(gun, me.x + 20, me.y, GUNS[gun]!.mag);
      command(ws, arena, { buttons: BTN_INTERACT, slot: me.slot });
      arena.runTick();
    }
    expect(me.guns).toEqual([2, 4, 1, 6]);
    expect(me.slot).toBe(4);
    // Slot 4 is selectable with the bag; switch away and back.
    command(ws, arena, { slot: 1 });
    arena.runTick();
    command(ws, arena, { slot: 4 });
    arena.runTick();
    expect(me.slot).toBe(4);
    // Death drops the bag and all four guns.
    arena.killActor(me, null, 1);
    const kinds = [...arena.loot.values()].map((l: any) => l.kind);
    expect(kinds).toContain(LOOT.BAG);
    for (const gun of [2, 4, 1, 6]) expect(kinds).toContain(gun);
    expect(me.hasBag).toBe(false);
  });

  test('auto-pickup collects ammo, healers and armor tiers when walking over them', () => {
    const { arena, me } = activeHuman();
    me.guns[0] = 1; me.mags[0] = 12; me.slot = 1;
    me.reserveLight = 0; me.stim = 0; me.medkits = 0; me.regen = 0; me.armor = 0;
    arena.loot.clear();
    arena.spawnLoot(LOOT.AMMO_LIGHT, me.x + 5, me.y, 30);
    arena.spawnLoot(LOOT.STIM, me.x, me.y + 5, 2);
    arena.spawnLoot(LOOT.MEDKIT, me.x, me.y, 1);
    arena.spawnLoot(LOOT.REGEN, me.x, me.y, 1);
    arena.spawnLoot(LOOT.ARMOR_T1, me.x + 2, me.y + 2, 1);
    arena.tickWorld();
    expect(me.reserveLight).toBe(30);
    expect(me.stim).toBe(2);
    expect(me.medkits).toBe(1);
    expect(me.regen).toBe(1);
    expect(me.armor).toBe(25);
    // Light vests stack past 50 and are only left on the ground at full armor.
    me.armor = 50;
    arena.spawnLoot(LOOT.ARMOR_T1, me.x, me.y, 1);
    arena.tickWorld();
    expect(me.armor).toBe(75);
    me.armor = 100;
    arena.spawnLoot(LOOT.ARMOR_T1, me.x, me.y, 1);
    arena.tickWorld();
    expect([...arena.loot.values()].filter((l: any) => l.kind === LOOT.ARMOR_T1).length).toBe(1);
  });

  test('firing consumes ammo, spawns the right pellet count and respects the fire rate', () => {
    const { arena, ws, me } = activeHuman();
    me.guns[0] = 3; me.mags[0] = 5; me.slot = 1; // Nova: 8 pellets, 0.95 s between shots
    const before = arena.projectiles.length;
    const shots = () => ws.events().filter((e) => e.t === 'sh' && e.o === me.id);
    const fireLoop = (fromSeq: number, count: number): number => {
      let seq = fromSeq;
      for (let i = 0; i < count; i++) {
        seq++;
        command(ws, arena, { seq, buttons: BTN_ATTACK, slot: 1 });
        arena.runTick();
      }
      return seq;
    };
    // First trigger pull.
    let seq = fireLoop(0, 1);
    expect(me.mags[0]).toBe(4);
    expect(arena.projectiles.length - before).toBe(8);
    expect(shots().length).toBe(1);
    expect((shots()[0].a as number[]).length).toBe(8);
    // Holding fire for the next ~1.1 s of commands (30 Hz): only the second shot fires once the
    // 0.95 s command-clock cooldown has elapsed.
    seq = fireLoop(seq, 36);
    expect(shots().length).toBe(2);
    expect(me.mags[0]).toBe(3);
    expect(shots().reduce((n, e) => n + (e.a as number[]).length, 0)).toBe(16);
  });

  test('between-shots delay is per gun slot: three loaded AWPs fire instantly by switching', () => {
    const { arena, ws, me } = activeHuman();
    me.x = 1500; me.y = 3000;
    me.guns = [5, 5, 5, 0]; me.mags = [5, 5, 5, 0]; me.slot = 1; // three loaded AWPs (1.7 s each)
    me.nextGunAttackAt = [0, 0, 0, 0];
    ws.sent.length = 0;
    const shots = () => ws.events().filter((e) => e.t === 'sh' && e.o === me.id).length;
    for (const sl of [1, 2, 3]) {
      command(ws, arena, { aim: qAng(0), buttons: BTN_ATTACK, slot: sl });
      arena.runTick();
    }
    expect(shots()).toBe(3); // all three AWPs fire on consecutive commands
    expect(me.mags).toEqual([4, 4, 4, 0]);
    // Switching back to slot 1 before its own 1.7 s cooldown ends is still refused.
    command(ws, arena, { aim: qAng(0), buttons: BTN_ATTACK, slot: 1 });
    arena.runTick();
    expect(shots()).toBe(3);
    expect(me.mags[0]).toBe(4);
    // Once slot 1's own cooldown elapses it fires again (other slots' cooldowns do not matter).
    for (let i = 0; i < 55; i++) { command(ws, arena, { slot: 1 }); arena.runTick(); }
    command(ws, arena, { aim: qAng(0), buttons: BTN_ATTACK, slot: 1 });
    arena.runTick();
    expect(shots()).toBe(4);
    expect(me.mags[0]).toBe(3);
  });

  test('dropping a middle gun selects the slot before it, not the compacted next gun', () => {
    const { arena, ws, me } = activeHuman();
    me.hasBag = true;
    me.guns = [4, 6, 2, 7]; me.mags = [10, 10, 10, 10]; me.nextGunAttackAt = [1, 2, 3, 4]; me.slot = 1;
    // Drop slot 3 (MP9): old slot 4 (M4A4) compacts into slot 3, but selection goes to slot 2 (Deagle).
    command(ws, arena, { slot: 3, buttons: BTN_DROP });
    arena.runTick();
    expect(me.guns).toEqual([4, 6, 7, 0]);
    expect(me.slot).toBe(2);
    expect(me.nextGunAttackAt).toEqual([1, 2, 4, 0]);
    // Drop slot 1: no earlier slot -> fists.
    command(ws, arena, { slot: 1, buttons: BTN_DROP });
    arena.runTick();
    expect(me.guns).toEqual([6, 7, 0, 0]);
    expect(me.slot).toBe(0);
  });
});
describe('Arena: zone', () => {
  test('zone walks through wait -> shrink -> next target and finishes at radius 0', () => {
    const { arena } = makeArena();
    join(arena, 'Zoner');
    startMatchNow(arena);
    // Phase 0 waiting: full radius, target is the phase radius.
    arena.updateZoneView();
    expect(arena.zoneView.phase).toBe(0);
    expect(arena.zoneView.shrinking).toBe(false);
    expect(arena.zoneView.cr).toBeGreaterThan(2500);
    expect(arena.zoneView.tr).toBe(ZONE_PHASES[0].radius);
    const waitEnd = arena.zone.modeEndsAt as number;

    // Just before the wait ends, nothing has shrunk yet.
    arena.time = waitEnd - 100;
    arena.updateZoneView();
    expect(arena.zoneView.shrinking).toBe(false);

    // Wait ends -> shrinking begins; shrink time scales with the furthest corner's travel.
    arena.time = waitEnd + 1;
    arena.updateZoneView();
    expect(arena.zoneView.shrinking).toBe(true);
    const shrinkMs = zoneShrinkDurationMs(arena.zone.cx, arena.zone.cy, arena.zone.cr, arena.zone.tx, arena.zone.ty, arena.zone.tr);
    expect(shrinkMs).toBeGreaterThan(0);
    expect(arena.zone.modeEndsAt).toBeCloseTo(waitEnd + shrinkMs, 5);
    const rStart = arena.zoneView.cr as number;
    arena.time = waitEnd + shrinkMs / 2;
    arena.updateZoneView();
    const rMid = arena.zoneView.cr as number;
    expect(rMid).toBeLessThan(rStart);
    expect(rMid).toBeGreaterThan(ZONE_PHASES[0].radius);

    // Shrink completes -> anchor is now the phase-0 radius, phase 1 target picked.
    arena.time = waitEnd + shrinkMs + 1;
    arena.updateZoneView();
    expect(arena.zoneView.phase).toBe(1);
    expect(arena.zoneView.shrinking).toBe(false);
    expect(arena.zoneView.cr).toBeCloseTo(ZONE_PHASES[0].radius, 5);
    expect(arena.zoneView.tr).toBe(ZONE_PHASES[1].radius);
    const margin = ZONE_PHASES[1].radius + 150;
    expect(arena.zoneView.tx).toBeGreaterThanOrEqual(margin);
    expect(arena.zoneView.tx).toBeLessThanOrEqual(WORLD_W - margin);
    expect(arena.zoneView.ty).toBeGreaterThanOrEqual(margin);
    expect(arena.zoneView.ty).toBeLessThanOrEqual(WORLD_H - margin);

    // Jump to each phase deadline (wait -> shrink -> next wait) until the storm finishes.
    for (let i = 0; i < 60 && !arena.zone.done; i++) {
      arena.time = arena.zone.modeEndsAt + 1;
      arena.updateZoneView();
    }
    expect(arena.zoneView.phase).toBe(ZONE_PHASES.length - 1);
    expect(arena.zoneView.cr).toBe(0);
    expect(arena.zoneView.shrinking).toBe(false);
    expect(arena.zone.done).toBe(true);
    expect(arena.zoneView.msLeft).toBe(0);
  });

  test('zone targets are placed across the whole map, not nested inside the current zone', () => {
    const { arena } = makeArena();
    join(arena, 'CrossMap');
    startMatchNow(arena);
    const origRandom = Math.random;
    try {
      arena.zone.cx = 3000; arena.zone.cy = 3000; arena.zone.cr = 1500;
      Math.random = () => 0;
      arena.pickZoneTarget(550);
      const margin = 550 + 150;
      expect(arena.zone.tx).toBe(margin);
      expect(arena.zone.ty).toBe(margin);
      // Old nested targeting could only move the centre by cr - newR (~950 px); this is far outside.
      expect(Math.abs(arena.zone.tx - arena.zone.cx)).toBeGreaterThan(1500 - 550);
    } finally {
      Math.random = origRandom;
    }
  });

  test('bots chase the current safe zone, not a distant future target', () => {
    const { arena } = makeArena();
    join(arena, 'Watcher');
    startMatchNow(arena);
    freezeBots(arena);
    const bot = [...arena.actors.values()].find((a: any) => a.brain !== null) as any;
    for (const q of arena.actors.values()) if (q.id !== bot.id) q.state = ST_DEAD;
    arena.zoneView = { phase: 0, shrinking: false, msLeft: 10000, cx: 3000, cy: 3000, cr: 600, tx: 500, ty: 500, tr: 300 };
    bot.x = 3500; bot.y = 3000; // near the current square's edge
    bot.hp = 100; bot.armor = 0; bot.slot = 0;
    const b = bot.brain;
    b.mode = 0; b.enemyId = 0; b.hasGoal = false; b.path = []; b.pathIdx = 0;
    arena.bots.botThink(bot, b);
    expect(b.hasGoal).toBe(true);
    expect(Math.max(Math.abs(b.goalX - 3000), Math.abs(b.goalY - 3000))).toBeLessThanOrEqual(600);
    expect(Math.hypot(b.goalX - 500, b.goalY - 500)).toBeGreaterThan(1000);
  });

  test('storm damage scales with the active phase DPS and ignores dropping/dead players', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Latecomer');
    startMatchNow(arena);
    const me = arena.actorFor(ws);
    me.x = 50; me.y = 50; // corners are outside the first shrink target
    // Put the zone in phase 3 shrinking with a tiny radius so the human is far outside.
    arena.zone.phase = 3;
    arena.zone.shrinking = false;
    arena.zone.done = false;
    arena.zone.cx = 2000; arena.zone.cy = 2000; arena.zone.cr = 50;
    arena.zone.tx = 2000; arena.zone.ty = 2000; arena.zone.tr = 40;
    arena.zone.modeEndsAt = arena.time + 999999;
    arena.updateZoneView();
    me.hp = 100;
    arena.tickWorld();
    expect(me.hp).toBeCloseTo(100 - ZONE_PHASES[3].dps * (TICK_MS / 1000), 5);
    // A dead player is never damaged again.
    me.state = ST_DEAD;
    const hpDead = me.hp;
    arena.tickWorld();
    expect(me.hp).toBe(hpDead);
  });
});
describe('Arena: lock-in, skip vote, vehicles & armor weight', () => {
  test('match starts the moment every connected human locks in a drop spot', () => {
    const { arena } = makeArena();
    const a = join(arena, 'LockerA');
    const b = join(arena, 'LockerB');
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_LOBBY);
    arena.webSocketMessage(a, JSON.stringify({ t: 'drop', x: 3000, y: 3000 }));
    ticks(arena, 3);
    expect(arena.matchPhase).toBe(MP_LOBBY); // B has not locked in yet
    arena.webSocketMessage(b, JSON.stringify({ t: 'drop', x: 3200, y: 3000 }));
    arena.runTick();
    expect(arena.matchPhase).toBe(MP_PLAYING);
    expect(arena.actors.size).toBe(14);
    ticks(arena, Math.ceil(DROP_MS / TICK_MS) + 2);
    expect(arena.actorFor(a).state).toBe(ST_ACTIVE);
    expect(arena.actorFor(b).state).toBe(ST_ACTIVE);
  });

  test('skip vote needs 50%+1 of real players and only works once every living actor is a bot', () => {
    const { arena } = makeArena();
    const a = join(arena, 'VoterA', 'votera_token_12345');
    const b = join(arena, 'VoterB', 'voterb_token_12345');
    const c = join(arena, 'VoterC', 'voterc_token_12345');
    startMatchNow(arena);
    freezeBots(arena);
    const bots = [...arena.actors.values()].filter((q: any) => q.brain !== null);
    const [ma, mb, mc] = [arena.actorFor(a), arena.actorFor(b), arena.actorFor(c)];

    // Humans still alive: voting is ignored.
    arena.webSocketMessage(a, JSON.stringify({ t: 'skip' }));
    expect(arena.matchPhase).toBe(MP_PLAYING);

    // Killing one human is not enough: the skip becomes available only once every human is dead.
    arena.killActor(ma, bots[0], 4);
    const lastSkipA = () => (a.events().filter((e) => e.t === 'skip') as Record<string, unknown>[]).pop();
    expect(lastSkipA()).toMatchObject({ active: false, votes: 0, need: 0, voted: false });

    // Kill the other two humans (bots survive): 3 real players remain, 2 votes needed.
    arena.killActor(mb, bots[0], 4);
    arena.killActor(mc, bots[0], 4);
    expect(lastSkipA()).toMatchObject({ active: true, votes: 0, need: 2, voted: false });

    arena.webSocketMessage(a, JSON.stringify({ t: 'skip' }));
    expect(arena.matchPhase).toBe(MP_PLAYING);
    expect(lastSkipA()).toMatchObject({ active: true, votes: 1, need: 2, voted: true });
    expect((a.events().filter((e) => e.t === 'skip') as Record<string, unknown>[]).pop()).toMatchObject({ active: true, votes: 1, need: 2, voted: true });
    const bLast = b.events().filter((e) => e.t === 'skip').pop() as Record<string, unknown>;
    expect(bLast).toMatchObject({ active: true, votes: 1, need: 2, voted: false });

    // Second vote reaches 50%+1 (2 of 3) and ends the match immediately with a bot winner.
    arena.webSocketMessage(b, JSON.stringify({ t: 'skip' }));
    expect(arena.matchPhase).toBe(MP_ENDED);
    const end = a.events().find((e) => e.t === 'end') as Record<string, unknown>;
    expect(bots.some((q: any) => q.id === end.wid)).toBe(true);
    expect(end.played).toBe(true);
    expect((a.events().filter((e) => e.t === 'skip') as Record<string, unknown>[]).pop()).toMatchObject({ active: false });
  });

  test('a solo player can skip once only bots remain (1/1 vote)', () => {
    const { arena } = makeArena();
    const ws = join(arena, 'Solo', 'solo_skip_token_12');
    startMatchNow(arena);
    freezeBots(arena);
    const me = arena.actorFor(ws);
    const bot = [...arena.actors.values()].find((q: any) => q.brain !== null && q.id !== me.id);
    arena.killActor(me, bot, 4);
    arena.webSocketMessage(ws, JSON.stringify({ t: 'skip' }));
    expect(arena.matchPhase).toBe(MP_ENDED);
  });

  test('active players and vehicles softly push each other instead of overlapping', () => {
    const { arena } = makeArena();
    const wsA = join(arena, 'PusherA', 'pusher_a_token_123456');
    const wsB = join(arena, 'PusherB', 'pusher_b_token_123456');
    startMatchNow(arena);
    freezeBots(arena);
    for (const q of arena.actors.values()) if (q.brain !== null) q.state = ST_QUEUED;
    const A = arena.actorFor(wsA), B = arena.actorFor(wsB);
    A.state = ST_ACTIVE; B.state = ST_ACTIVE;
    A.x = 1500; A.y = 3000; B.x = 1510; B.y = 3000;
    A.kx = 0; A.ky = 0; B.kx = 0; B.ky = 0;
    arena.loot.clear(); arena.vehicles.clear();
    ticks(arena, 1);
    // Overlapping players separate evenly (both move) to 2 * HIT_R (drawn body diameter).
    expect(Math.hypot(B.x - A.x, B.y - A.y)).toBeGreaterThanOrEqual(HIT_R * 2 - 0.05);
    expect(A.x).toBeLessThan(1500);
    expect(B.x).toBeGreaterThan(1510);

    // A player standing inside a parked vehicle is pushed out; the heavy vehicle is nudged only a little.
    arena.vehicles.set(1, { id: 1, type: 1, x: 2000, y: 3000, ang: 0, speed: 0, driverId: 0 });
    A.x = 2000; A.y = 3000;
    ticks(arena, 1);
    const v = arena.vehicles.get(1)!;
    expect(Math.hypot(A.x - 2000, A.y - 3000)).toBeGreaterThan(60);
    expect(Math.hypot(v.x - 2000, v.y - 3000)).toBeGreaterThan(0.5);
    expect(Math.hypot(v.x - 2000, v.y - 3000)).toBeLessThan(8);

    // Overlapping vehicles separate too, weighted by mass.
    arena.vehicles.clear();
    arena.vehicles.set(2, { id: 2, type: 1, x: 2400, y: 3000, ang: 0, speed: 0, driverId: 0 });
    arena.vehicles.set(3, { id: 3, type: 0, x: 2400, y: 3000, ang: 0, speed: 0, driverId: 0 });
    A.x = 1500; A.y = 3000; B.x = 1560; B.y = 3000;
    ticks(arena, 1);
    const v2 = arena.vehicles.get(2)!, v3 = arena.vehicles.get(3)!;
    expect(Math.hypot(v2.x - v3.x, v2.y - v3.y)).toBeGreaterThan(80);
  });

  test('F enters the nearest vehicle, W drives it, snapshots carry vehicles and F exits', () => {
    const { arena, ws, me } = activeHuman();
    const vehicles = [...arena.vehicles.values()];
    expect(vehicles.length).toBeGreaterThan(5);
    const v = vehicles[0];
    v.x = 1720; v.y = 3000; v.ang = 0; v.speed = 0; v.driverId = 0;
    me.x = 1680; me.y = 3000; me.guns[0] = 2; me.mags[0] = 30; me.slot = 1;

    command(ws, arena, { buttons: BTN_VEHICLE, slot: 1 });
    arena.runTick();
    expect(me.vehicleId).toBe(v.id);
    expect(v.driverId).toBe(me.id);
    expect(me.slot).toBe(0); // driving forces fists
    const snapIn = ws.lastSnap();
    expect(snapIn.own.vehId).toBe(v.id);
    const vrec = snapIn.vehicles.find((q) => q.id === v.id);
    expect(vrec).toBeTruthy();
    expect(vrec!.driverId).toBe(me.id);
    expect(vrec!.type).toBe(v.type);

    // Advance along the open road for a handful of ticks (W = negative my).
    for (let i = 0; i < 14; i++) {
      command(ws, arena, { mx: 0, my: -127, slot: 0 });
      arena.runTick();
    }
    expect(v.speed).toBeGreaterThan(100);
    expect(v.x).toBeGreaterThan(1770);
    expect(Math.abs(me.x - v.x)).toBeLessThan(0.001);
    expect(Math.abs(me.y - 3000)).toBeLessThan(1);
    // Vehicles are within reach (AOI) of the driver, and far-away players do not see them.
    expect(ws.lastSnap().vehicles.some((q) => q.id === v.id)).toBe(true);

    // F again exits beside the vehicle; the vehicle stays parked.
    command(ws, arena, { buttons: BTN_VEHICLE, slot: 0 });
    arena.runTick();
    expect(me.vehicleId).toBe(0);
    expect(v.driverId).toBe(0);
    expect(v.speed).toBe(0);
    expect(ws.lastSnap().own.vehId).toBe(0);
    expect(arena.vehicles.has(v.id)).toBe(true);
  });

  test('each armor point slows movement by 0.2%', () => {
    const { arena, ws, me } = activeHuman();
    const run = (armor: number): number => {
      me.x = 2600; me.y = 3000; me.armor = armor; me.kx = 0; me.ky = 0;
      for (let i = 0; i < 12; i++) {
        command(ws, arena, { mx: 127, my: 0, slot: 0 });
        arena.runTick();
      }
      return me.x - 2600;
    };
    const d0 = run(0);
    const d50 = run(50);
    const d100 = run(100);
    expect(d0).toBeGreaterThan(80);
    expect(d50 / d0).toBeGreaterThan(0.86);
    expect(d50 / d0).toBeLessThan(0.95);
    expect(d100 / d0).toBeCloseTo(0.8, 1);
    expect(d100 / d0).toBeLessThan(0.86);
  });

  test('skins are sanitised, updated on reconnect and broadcast in snapshots', () => {
    const { arena } = makeArena();
    const a = join(arena, 'SkinA', 'skina_token_123456', { skin: [2, 1, 3, 4] });
    const b = join(arena, 'SkinB', 'skinb_token_123456', { skin: [5, 4, 2, 1] });
    // (the 4th skin byte is reserved and always normalised to 0)
    startMatchNow(arena);
    freezeBots(arena);
    const ma = arena.actorFor(a);
    const mb = arena.actorFor(b);
    // Put both players next to each other so they are inside each other's AOI.
    ma.x = 2900; ma.y = 3000; mb.x = 2960; mb.y = 3000;
    ticks(arena, 1);
    const seenByB = b.events().find((e) => e.t === 'welcome') as { roster: { id: number; skin: number[] }[] };
    expect(seenByB.roster.find((r) => r.id === ma.id)?.skin).toEqual([2, 1, 3, 0]);
    expect(a.events().filter((e) => e.t === 'pj').some((e) => e.id === mb.id && JSON.stringify(e.skin) === '[5,4,2,0]')).toBe(true);
    // Out-of-range / malformed skin values are coerced instead of rejected.
    const c = new FakeSocket();
    arena.ctx.acceptWebSocket(c);
    arena.webSocketMessage(c, JSON.stringify({ t: 'hello', name: 'SkinC', token: 'skinc_token_123456', v: PROTOCOL_VERSION, skin: [99, -1, 'x', 4.9] }));
    arena.stopLoop();
    expect(arena.actorFor(c).skin).toEqual([99 % 8, 17, 0, 0]);
    // A reconnect (same token) can apply a new skin to the same character.
    arena.webSocketClose(a, 1006, '', false);
    const a2 = new FakeSocket();
    arena.ctx.acceptWebSocket(a2);
    arena.webSocketMessage(a2, JSON.stringify({ t: 'hello', name: 'SkinA', token: 'skina_token_123456', v: PROTOCOL_VERSION, skin: [1, 1, 1, 1] }));
    arena.stopLoop();
    expect(arena.actorFor(a2)).toBe(ma);
    expect(ma.skin).toEqual([1, 1, 1, 0]);
  });

  test('bot aim leads consistent movement but is not baited by rapid direction flipping', () => {
    const shotAngle = (mode: 'up' | 'flip'): { angle: number; vy: number } => {
      const { arena } = makeArena();
      const ws = join(arena, 'Target', 'target_token_12345');
      arena.phaseEndsAt = arena.time;
      arena.runTick();
      arena.stopLoop();
      const human = arena.actorFor(ws);
      const bots = [...arena.actors.values()].filter((q: any) => q.brain !== null);
      const shooter = bots[0];
      for (const a of arena.actors.values()) if (a !== shooter && a.id !== human.id) a.state = ST_DEAD;
      shooter.state = ST_ACTIVE; shooter.x = 1500; shooter.y = 3000; shooter.hp = 100; shooter.armor = 0;
      shooter.guns[0] = 2; shooter.mags[0] = 30; shooter.slot = 1; // MP9: 1000 px/s
      human.state = ST_ACTIVE; human.x = 1800; human.y = 3000; human.hp = 100; human.armor = 0;
      human.brain = null;
      const b = shooter.brain;
      Object.assign(b, {
        mode: 3, enemyId: human.id, thinkAt: 1e15, reactAt: 1e15, wantMoveX: 0, wantMoveY: 0, sprint: false,
        burstUntil: 0, pauseUntil: 0, aimErr: 0, wantFire: false, trackId: 0,
      });
      b.trackT.length = 0; b.trackX.length = 0; b.trackY.length = 0;
      ws.sent.length = 0;
      for (let i = 0; i <= 6; i++) {
        arena.time += TICK_MS;
        if (mode === 'up') human.y -= 15;
        else human.y = 3000 + (i % 2 === 0 ? -12 : 0);
        if (i === 6) { b.reactAt = -1e9; b.wantFire = true; }
        arena.bots.tickBot(shooter, b);
      }
      (arena as any).sendSnapshots();
      const shots = ws.events().filter((e) => e.t === 'sh' && e.o === shooter.id) as { a: number[] }[];
      const n = b.trackT.length;
      const span = (b.trackT[n - 1] - b.trackT[0]) / 1000;
      return { angle: (shots[0].a[0] / 65536) * Math.PI * 2, vy: (b.trackY[n - 1] - b.trackY[0]) / span };
    };
    const up = shotAngle('up');
    const flip = shotAngle('flip');
    // Moving up at 300 px/s at 300 px range with a 1000 px/s bullet: the aim vector swings well ahead of the target.
    expect(up.vy).toBeCloseTo(-300, 0);
    let a = up.angle; if (a > Math.PI) a -= Math.PI * 2;
    expect(a).toBeLessThan(-0.32);
    // Flipping +-12 px every tick nets almost zero displacement over the window, so the aim stays near the target.
    expect(Math.abs(flip.vy)).toBeLessThan(80);
    let f = flip.angle; if (f > Math.PI) f -= Math.PI * 2;
    expect(f).toBeGreaterThan(-0.15);
    expect(Math.abs(f)).toBeLessThan(Math.abs(a) * 0.5);
  });

  test('vehicles ram foot players: oriented hitbox, 2x speed-scaled damage, armor soak, knockback and kill credit', () => {
    const { arena, ws, me } = activeHuman();
    const v = [...arena.vehicles.values()].find((q: any) => q.type === 1)!; // jeep (1.5x: 216 x 144)
    v.x = 1600; v.y = 3000; v.ang = 0; v.speed = 0; v.driverId = 0;
    me.x = 1560; me.y = 3000; me.guns[0] = 2; me.mags[0] = 30; me.slot = 1;
    command(ws, arena, { buttons: BTN_VEHICLE, slot: 1 });
    arena.runTick();
    expect(me.vehicleId).toBe(v.id);
    const target = [...arena.actors.values()].find((q: any) => q.id !== me.id && q.state === ST_ACTIVE)!;
    target.x = 1720; target.y = 3000; target.hp = 100; target.armor = 20; target.kx = 0; target.ky = 0;
    target.lastRamBy = 0;
    // Drive forward at speed straight into the target.
    v.speed = 380;
    v.x = target.x - 70; v.y = target.y;
    arena.driveVehicle(v, me, 1, 0);
    // 2x damage: (speed - 55) * 0.14 -> ~47.7 at ~396 px/s; 20 armor is soaked (2 leaks) and the
    // excess hits HP in full, so HP loses roughly 30 points.
    expect(target.armor).toBeLessThan(1);
    const hpLost = 100 - target.hp;
    expect(hpLost).toBeGreaterThan(26);
    expect(hpLost).toBeLessThan(34);
    // Knocked back: pushed out of the jeep footprint and given a knockback impulse along +x.
    expect(target.x).toBeGreaterThan(1720 + 10);
    expect(target.kx).toBeGreaterThan(150);
    // Same vehicle cannot re-hit within the 500 ms cooldown.
    const hpAfter = target.hp, xAfter = target.x;
    arena.driveVehicle(v, me, 1, 0);
    expect(target.hp).toBe(hpAfter);
    expect(target.x).toBe(xAfter);

    // Hitbox follows the 1.5x car body: a player just past the front bumper is hit even though they
    // sit far outside the old centre-circle reach, while someone off the flank is not touched.
    v.x = 1600; v.y = 3000; v.ang = 0; v.speed = 380;
    target.x = 1600 + 108 + PLAYER_R + 6; // 30 px ahead of the bumper; the step closes to ~17 px
    target.y = 3000; target.hp = 100; target.armor = 0; target.kx = 0; target.ky = 0; target.lastRamBy = 0;
    const flank = [...arena.actors.values()].find((q: any) => q.id !== me.id && q.id !== target.id && q.state === ST_ACTIVE)!;
    flank.x = 1600; flank.y = 3000 + 72 + PLAYER_R + 12;
    flank.hp = 100; flank.armor = 0; flank.kx = 0; flank.ky = 0; flank.lastRamBy = 0;
    arena.driveVehicle(v, me, 1, 0);
    expect(100 - target.hp).toBeGreaterThan(35); // ~47.7 at ~396 px/s without armor
    expect(flank.hp).toBe(100);

    // Lethal ram credits the driver with a Vehicle kill event.
    target.lastRamBy = 0; target.x = v.x + 30; target.y = v.y; target.hp = 2; target.armor = 0;
    ws.sent.length = 0;
    const killsBefore = me.kills;
    arena.driveVehicle(v, me, 1, 0);
    expect(target.state).toBe(ST_DEAD);
    expect(me.kills).toBe(killsBefore + 1);
    const kill = ws.events().find((e) => e.t === 'kill' && e.vid === target.id) as Record<string, unknown>;
    expect(kill).toMatchObject({ kid: me.id, w: VEHICLE_WEAPON });
  });

  test('bullets that hit an occupied vehicle hit its driver at the car body hitbox', () => {
    const { arena, ws, me } = activeHuman();
    const v = [...arena.vehicles.values()].find((q: any) => q.type === 1)!; // jeep 216 x 144
    const driver = [...arena.actors.values()].find((q: any) => q.id !== me.id && q.state === ST_ACTIVE)!;
    // Jeep parked broadside in front of me on the open road; the other actor is at the wheel.
    v.x = me.x + 150; v.y = me.y; v.ang = Math.PI / 2; v.driverId = driver.id; v.speed = 0;
    driver.vehicleId = v.id; driver.x = v.x; driver.y = v.y; driver.hp = 100; driver.armor = 0;
    me.guns[0] = 4; me.mags[0] = 30; me.slot = 1; // AK-47: 27 dmg, 2800 px/s
    ws.sent.length = 0;
    command(ws, arena, { aim: qAng(0), slot: 1, buttons: BTN_ATTACK });
    arena.runTick();
    // The jeep's near flank is at me.x + 150 - 72 = me.x + 78; the bullet stops there and hits the driver.
    expect(driver.hp).toBe(73);
    const px = ws.events().filter((e) => e.t === 'px').pop() as Record<string, unknown> | undefined;
    expect(px).toBeTruthy();
    expect(Math.abs((px!.x as number) - (me.x + 150 - 72))).toBeLessThan(6);
  });

  test('sprinting drains stamina, exhaustion stops sprint speed and stamina recovers when resting', () => {
    const { arena, ws, me } = activeHuman();
    me.x = 1500; me.y = 3000; me.stamina = 20; me.exhausted = false; // partial bar keeps the test under the 150 cmd/s budget
    const startX = me.x;
    // 15 sprint ticks (0.75 s at 20/s) drain 15 stamina: still sprinting, not exhausted.
    for (let i = 0; i < 15; i++) {
      command(ws, arena, { mx: 127, my: 0, buttons: BTN_SPRINT });
      arena.runTick();
    }
    expect(me.stamina).toBeLessThan(10);
    expect(me.stamina).toBeGreaterThan(0);
    expect(me.exhausted).toBe(false);
    // Keep holding sprint: within a few more ticks stamina hits 0 and exhaustion kicks in.
    for (let i = 0; i < 20 && !me.exhausted; i++) {
      command(ws, arena, { mx: 127, my: 0, buttons: BTN_SPRINT });
      arena.runTick();
    }
    expect(me.stamina).toBe(0);
    expect(me.exhausted).toBe(true);
    // Exhausted: holding sprint now moves at walking speed (265 px/s * 0.05 s = 13.25 px per tick).
    const exX = me.x;
    for (let i = 0; i < 6; i++) {
      command(ws, arena, { mx: 127, my: 0, buttons: BTN_SPRINT });
      arena.runTick();
    }
    const exhaustedDx = me.x - exX;
    expect(exhaustedDx).toBeGreaterThan(70);
    expect(exhaustedDx).toBeLessThan(90);
    expect(me.stamina).toBe(0); // holding sprint while exhausted does not recover stamina
    // Releasing sprint regenerates stamina; exhaustion clears once it reaches STAMINA_RECOVER.
    for (let i = 0; i < 50; i++) {
      command(ws, arena, { mx: 0, my: 0, buttons: 0 });
      arena.runTick();
    }
    expect(me.stamina).toBeGreaterThanOrEqual(STAMINA_RECOVER);
    expect(me.exhausted).toBe(false);
    // Sprinting works again (faster than the exhausted walk).
    const reX = me.x;
    for (let i = 0; i < 6; i++) {
      command(ws, arena, { mx: 127, my: 0, buttons: BTN_SPRINT });
      arena.runTick();
    }
    expect(me.x - reX).toBeGreaterThan(exhaustedDx * 1.15);
    expect(me.x).toBeGreaterThan(startX + exhaustedDx);
  });

  test('storm zone is square: inside by one axis, damaged outside either axis', () => {
    const { arena, me } = activeHuman();
    arena.zoneView = { phase: 0, shrinking: false, msLeft: 9999, cx: 3000, cy: 3000, cr: 500, tx: 3000, ty: 3000, tr: 500 };
    me.armor = 0;
    // Euclidean distance ~693 > 500, but Chebyshev distance 490 <= 500: still safe inside the square.
    me.x = 3490; me.y = 3490; me.hp = 100;
    arena.tickWorld();
    expect(me.hp).toBe(100);
    // Just beyond the right edge: storm damage applies.
    me.x = 3510; me.y = 3000; me.hp = 100;
    arena.tickWorld();
    expect(me.hp).toBeCloseTo(100 - ZONE_PHASES[0].dps * (TICK_MS / 1000), 5);
  });

  test('leave message suicides a living player instantly, drops loot and removes them', () => {
    const { arena } = makeArena();
    const a = join(arena, 'Quitter', 'quitter_token_1234');
    const b = join(arena, 'Stayer', 'stayer_token_123456');
    startMatchNow(arena);
    freezeBots(arena);
    const qa = arena.actorFor(a);
    const sb = arena.actorFor(b);
    qa.guns[0] = 4; qa.mags[0] = 30; qa.slot = 1;
    const qid = qa.id;
    arena.webSocketMessage(a, JSON.stringify({ t: 'leave' }));
    expect(a.closed?.code).toBe(1000);
    expect(arena.actors.has(qid)).toBe(false);
    expect(arena.actorFor(a)).toBe(null);
    expect(qa.state).toBe(ST_DEAD);
    expect(qa.cDeaths).toBe(1);
    expect(qa.cMatches).toBe(1);
    expect(qa.placement).toBeGreaterThan(1);
    expect([...arena.loot.values()].some((l: any) => l.kind === 4)).toBe(true);
    const kill = sb && b.events().find((e) => e.t === 'kill' && e.vid === qid) as Record<string, unknown>;
    expect(kill).toBeTruthy();
    expect(kill.kid).toBe(0);
    expect(arena.matchPhase).toBe(MP_PLAYING); // the other human keeps the match running
    expect(sb.state).toBe(ST_ACTIVE);
    // Leaving while choosing a late drop removes the actor without a death.
    const c = new FakeSocket();
    arena.ctx.acceptWebSocket(c);
    arena.webSocketMessage(c, JSON.stringify({ t: 'hello', name: 'Chooser', token: 'chooser_token_1234', v: PROTOCOL_VERSION }));
    arena.stopLoop();
    const ca = arena.actorFor(c);
    expect(ca.state).toBe(ST_CHOOSING);
    arena.webSocketMessage(c, JSON.stringify({ t: 'leave' }));
    expect(arena.actors.has(ca.id)).toBe(false);
    expect(ca.cDeaths).toBe(0);
  });
});
