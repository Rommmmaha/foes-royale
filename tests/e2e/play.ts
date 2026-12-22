// End-to-end browser test: landing -> drop map -> parachute -> move -> loot -> shoot -> reload ->
// pickups -> weapon switch -> help. Requires a running server (bun run dev) and Chromium.
// Usage: bun run tests/e2e/play.ts            (BASE=https://your.domain to target a deployment)

import { getMap } from '../../src/shared/mapgen';
import { WalkGrid } from '../../src/server/path';
import { GUNS, LOOT, WORLD_W } from '../../src/shared/config';
import { PROTOCOL_VERSION, encodePing } from '../../src/shared/protocol';
import { BASE, launchBrowser, SHOTS_DIR } from './common';

const room = 'e2e' + Date.now().toString(36);
const map = getMap();
const walk = new WalkGrid(map);

const browser = await launchBrowser();
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
const logs: string[] = [];
page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));

const shot = async (name: string) => { const p = `${SHOTS_DIR}/${name}.png`; await page.screenshot({ path: p }); console.log('  shot:', p); };
const sleep = (ms: number) => page.waitForTimeout(ms);
const wsUrl = `${BASE.replace(/^http/, 'ws')}/ws?room=${encodeURIComponent(room)}`;

/** Lightweight bot-free filler: 15 idle WebSocket humans keep the 16-actor lobby bot-free. */
function openDummy(name: string, token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => reject(new Error(`dummy ${name} hello timeout`)), 8000);
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({ t: 'hello', name, token, v: PROTOCOL_VERSION, wait: false }));
    });
    ws.addEventListener('message', (ev) => {
      if (typeof ev.data !== 'string') return;
      try {
        const m = JSON.parse(ev.data) as { t?: string };
        if (m.t === 'welcome') { clearTimeout(timer); resolve(ws); }
      } catch { /* ignore */ }
    });
    ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`dummy ${name} ws error`)); });
  });
}
const state = () => page.evaluate(() => {
  const g = (window as any).__foes;
  const own = g.own;
  if (!own) return null;
  const v = g.ownVisual(performance.now());
  const snap = g.snaps[g.snaps.length - 1];
  return {
    state: own.state, phase: own.matchPhase, hp: own.hp, armor: own.armor, x: v.x, y: v.y, sx: own.x, sy: own.y,
    w1: own.w1, w2: own.w2, mag1: own.mag1, mag2: own.mag2, slot: g.selectedSlot, ownSlot: own.slot,
    kills: own.kills, alive: own.aliveCount, actors: own.actors, reloadMs: own.reloadMs, healType: own.healType,
    dropMs: own.dropMs, matchMs: own.matchMs, zonePhase: own.zonePhase, zoneMsLeft: own.zoneMsLeft, zoneCr: own.zoneCr,
    loot: snap ? snap.loot : [], players: snap ? snap.players : [], dropUIMode: g.dropUIMode,
  };
});

async function steer(tx: number, ty: number, stopDist: number, timeoutMs: number, sprint = true): Promise<boolean> {
  const t0 = Date.now();
  const held = new Set<string>();
  let lastX = 0, lastY = 0, stuckAt = Date.now();
  try {
    while (Date.now() - t0 < timeoutMs) {
      const st = await page.evaluate(() => {
        const g = (window as any).__foes;
        const v = g.ownVisual(performance.now());
        return { x: v.x, y: v.y, state: g.own?.state };
      });
      if (st.state !== 2) return false;
      const dx = tx - st.x, dy = ty - st.y;
      if (Math.hypot(dx, dy) < stopDist) return true;
      const want = new Set<string>();
      if (dx > 10) want.add('KeyD'); else if (dx < -10) want.add('KeyA');
      if (dy > 10) want.add('KeyS'); else if (dy < -10) want.add('KeyW');
      if (sprint && want.size > 0) want.add('ShiftLeft'); else if (held.has('ShiftLeft')) want.delete('ShiftLeft');
      // stuck detection: if barely moving, wiggle perpendicular for a moment
      if (Math.hypot(st.x - lastX, st.y - lastY) > 6) { lastX = st.x; lastY = st.y; stuckAt = Date.now(); }
      if (Date.now() - stuckAt > 650) {
        stuckAt = Date.now();
        want.clear();
        const pl = [[10, -10], [-10, 10], [10, 10], [-10, -10]][Math.floor(Math.random() * 4)];
        want.add(pl[0] > 0 ? 'KeyD' : 'KeyA');
        want.add(pl[1] > 0 ? 'KeyS' : 'KeyW');
      }
      for (const k of [...held]) if (!want.has(k)) { await page.keyboard.up(k); held.delete(k); }
      for (const k of want) if (!held.has(k)) { await page.keyboard.down(k); held.add(k); }
      await sleep(55);
    }
    return false;
  } finally {
    for (const k of [...held]) await page.keyboard.up(k);
  }
}

const dummySockets: WebSocket[] = [];
let dummyPinger: ReturnType<typeof setInterval> | null = null;
let failed = false;
try {
  console.log('room:', room);
  await page.goto(`${BASE}/?room=${room}`, { waitUntil: 'domcontentloaded' });
  await sleep(1300);
  console.log('landing status:', await page.locator('#landing-status').innerText());
  // --- Clean Foes-style menu: bundled font, one central card (name selector + customization
  // underneath).
  if (!(await page.evaluate(() => document.fonts.check('30px GameFont')))) throw new Error('GameFont did not load');
  const nameBox = await page.locator('#nameInputParent').boundingBox();
  const teamInputBox = await page.locator('#team-input').boundingBox();
  const nickInputBox = await page.locator('#name-input').boundingBox();
  if (!nameBox || !teamInputBox || !nickInputBox) throw new Error('team/name inputs missing');
  if (Math.abs(teamInputBox.width * 2 - nickInputBox.width) > 2) throw new Error(`team/name inputs are not split 1/3 : 2/3 (${teamInputBox.width} vs ${nickInputBox.width})`);
  if ((await page.locator('#team-input').getAttribute('maxlength')) !== '5') throw new Error('clan tag input is not capped at 5 characters');
  await page.fill('#team-input', 'a-b c');
  if ((await page.locator('#team-input').inputValue()) !== 'ABC') throw new Error('clan tag input did not sanitise punctuation');
  await page.fill('#team-input', 'abcde');
  if ((await page.locator('#team-input').inputValue()) !== 'ABCDE') throw new Error('clan tag input did not uppercase/cap at 5 chars');
  await page.fill('#team-input', '');
  const skinBox = await page.locator('#skin-rows').boundingBox();
  if (!skinBox || skinBox.y < nameBox.y + nameBox.height) throw new Error('customize editor is not under the nickname selector');
  if (!(await page.locator('#landing .button-card #character-card').count())) throw new Error('customize editor is not inside the central play card');
  // Field guide is still reachable with H (no on-screen field-guide button).
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('KeyH');
  await sleep(200);
  if (!(await page.locator('#help-overlay').isVisible())) throw new Error('H did not open the field guide');
  await page.keyboard.press('Escape');
  await sleep(200);
  if (await page.locator('#help-overlay').isVisible()) throw new Error('help modal did not close with Escape');
  // --- Top-right gear-shield admin unlock: the key is checked server-side and stored locally
  // until the server rejects it. A wrong key on the landing page stays unverified until the join.
  await page.click('#btn-admin');
  if (!(await page.locator('#admin-panel').isVisible())) throw new Error('admin shield did not open the password field');
  await page.fill('#admin-password', 'wrong');
  await page.press('#admin-password', 'Enter');
  if (await page.evaluate(() => (window as any).__foes.admin)) throw new Error('wrong admin password enabled admin mode on the client');
  if ((await page.evaluate(() => localStorage.getItem('foes-admin-key'))) !== 'wrong') throw new Error('submitted admin key should be stored locally until rejected');
  if (!(await page.locator('#admin-panel').isHidden())) throw new Error('admin panel stayed open after submitting');
  // --- Skin editor: costume, skin tone, gloves color — each with prev / next / Select picker + live preview.
  const partIds = await page.locator('.skin-row').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.part));
  if (JSON.stringify(partIds) !== JSON.stringify(['body', 'color', 'gloves'])) throw new Error(`skin parts wrong: ${partIds}`);
  if (await page.locator('[data-action="random"]').count()) throw new Error('random buttons were not replaced by Select');
  for (const part of partIds) {
    const row = page.locator(`.skin-row[data-part="${part}"]`);
    const before = await row.locator('.skin-value').innerText();
    if (!before) throw new Error(`empty skin value for ${part}`);
    await row.locator('[data-action="next"]').click();
    const afterNext = await row.locator('.skin-value').innerText();
    if (afterNext === before) throw new Error(`next did not change ${part}`);
    await row.locator('[data-action="prev"]').click();
    if ((await row.locator('.skin-value').innerText()) !== before) throw new Error(`prev did not restore ${part}`);
    // Select opens the picker modal; Escape closes it without changing the value.
    await row.locator('[data-action="select"]').click();
    if (!(await page.locator('#skin-picker-overlay').isVisible())) throw new Error(`Select did not open picker for ${part}`);
    const title = await page.locator('#skin-picker-title').innerText();
    if (!title.toLowerCase().includes(part === 'body' ? 'costume' : part === 'color' ? 'skin tone' : 'gloves')) {
      throw new Error(`picker title wrong for ${part}: ${title}`);
    }
    await page.keyboard.press('Escape');
    if (await page.locator('#skin-picker-overlay').isVisible()) throw new Error('Escape did not close skin picker');
    if ((await row.locator('.skin-value').innerText()) !== before) throw new Error(`Escape changed ${part}`);
    // Pick the last option in the picker (for gloves that is None); it updates the row and closes.
    await row.locator('[data-action="select"]').click();
    const opts = page.locator('#skin-picker-grid .skin-pick-option');
    const count = await opts.count();
    if (count < 2) throw new Error(`picker has too few options for ${part}: ${count}`);
    await opts.nth(count - 1).click();
    if (await page.locator('#skin-picker-overlay').isVisible()) throw new Error('picker stayed open after picking');
    const picked = await row.locator('.skin-value').innerText();
    if (!picked || picked === before) throw new Error(`picking in ${part} picker did not change the value`);
  }
  const glovesRow = page.locator('.skin-row[data-part="gloves"]');
  if ((await glovesRow.locator('.skin-value').innerText()) !== 'None') throw new Error('gloves picker did not offer None');
  if (!(await glovesRow.locator('.skin-swatch.none').count())) throw new Error('gloves None swatch not dashed');
  const savedSkin = await page.evaluate(() => JSON.parse(localStorage.getItem('foes-skin') ?? 'null'));
  if (!Array.isArray(savedSkin) || savedSkin.length !== 4 || savedSkin[1] !== 17) {
    throw new Error(`skin not persisted: ${JSON.stringify(savedSkin)}`);
  }
  const previewPixels = await page.evaluate(() => {
    const c = document.getElementById('skin-preview') as HTMLCanvasElement;
    const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
    return n;
  });
  if (previewPixels < 1000) throw new Error('skin preview is blank');
  await shot('02b-skin-editor');
  await page.fill('#name-input', 'Roma');
  await page.click('#btn-play');
  await page.waitForSelector('#drop-overlay:not(.hidden)', { timeout: 8000 });
  await sleep(350);
  if (await page.evaluate(() => localStorage.getItem('foes-admin-key')) !== null) throw new Error('rejected admin key should be cleared after joining');
  console.log('drop overlay open; own:', JSON.stringify(await page.evaluate(() => { const g = (window as any).__foes; return { state: g.own?.state, phase: g.own?.matchPhase, matchMs: g.own?.matchMs, mode: g.dropUIMode }; })));
  // Wait for players is ON by default: a solo human's countdown stops instantly in the waiting state.
  const waitToggle = page.locator('#drop-wait-toggle');
  if (!(await waitToggle.isVisible()) || !(await waitToggle.isChecked())) throw new Error('wait for players should default ON');
  await page.waitForFunction(() => document.getElementById('drop-timer-label')?.textContent === 'Waiting for players', undefined, { timeout: 2000 });
  const waitState = await page.evaluate(() => ({
    ms: (window as any).__foes.own?.matchMs,
    checked: (document.getElementById('drop-wait-toggle') as HTMLInputElement).checked,
    phase: (window as any).__foes.own?.matchPhase,
  }));
  if (waitState.ms !== 0 || !waitState.checked || waitState.phase !== 0) throw new Error(`wait state wrong: ${JSON.stringify(waitState)}`);

  // Drop directly onto the military base's guaranteed Tier 3 gun spot: every match fills it, so
  // the scripted flow always has a gun at its feet (no bot race and no RNG dependency).
  const forcedGun = map.lootSpots.find((s) => s.pool === 'military' && s.g)!;
  const target = { x: forcedGun.x, y: forcedGun.y };
  const dm = await page.locator('#dropmap').boundingBox();
  if (!dm) throw new Error('no drop map box');
  const toPx = (wx: number, wy: number) => ({ x: dm.x + (wx / WORLD_W) * dm.width, y: dm.y + (wy / WORLD_W) * dm.height });
  let p = toPx(target.x, target.y);
  await page.mouse.move(p.x, p.y);
  await sleep(150);
  await page.mouse.click(p.x, p.y);
  await sleep(250);
  console.log('marker set; confirm enabled:', await page.locator('#btn-drop-confirm').isEnabled(), '| choice:', await page.locator('#drop-choice').innerText());
  await shot('03-drop-map-picked');
  await page.click('#btn-drop-confirm');
  await sleep(200);
  console.log('after confirm:', await page.locator('#drop-choice').innerText());
  if ((await page.evaluate(() => (window as any).__foes.own?.matchPhase)) !== 0) throw new Error('solo waiter should still be in the lobby after lock-in');

  // Open 15 lightweight human WebSockets (16 actors total -> zero bots). They join first and
  // only drop after the wait toggle is unchecked; their spots are far away from our target.
  const spots: { x: number; y: number }[] = [];
  for (const gx of [400, 1500, 3000, 4500, 5600]) for (const gy of [400, 1500, 3000, 4500, 5600]) spots.push({ x: gx, y: gy });
  const dummySpots = spots.toSorted((a, b) => Math.hypot(b.x - target.x, b.y - target.y) - Math.hypot(a.x - target.x, a.y - target.y)).slice(0, 15);
  for (let i = 0; i < 15; i++) {
    dummySockets.push(await openDummy(`Filler${i}`, `e2e_filler_${i}_${room}`.slice(0, 60)));
  }
  await waitToggle.uncheck();
  await sleep(150);
  if ((await page.evaluate(() => localStorage.getItem('foes-wait'))) !== '0') throw new Error('wait preference not persisted');
  for (let i = 0; i < 15; i++) {
    const spot = dummySpots[i]!;
    dummySockets[i]!.send(JSON.stringify({ t: 'drop', x: spot.x, y: spot.y }));
  }
  dummyPinger = setInterval(() => {
    const ping = encodePing(Date.now() & 0xffffffff);
    for (const ws of dummySockets) if (ws.readyState === 1) ws.send(ping);
  }, 8000);

  // Wait for drop start.
  await page.waitForFunction(() => (window as any).__foes?.own?.state === 1, undefined, { timeout: 20000 });
  await sleep(650);
  await shot('04-parachute');
  await page.waitForFunction(() => (window as any).__foes?.own?.state === 2, undefined, { timeout: 8000 });
  await sleep(500);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  let st = (await state())!;
  console.log(`landed: pos=(${st.x.toFixed(0)}, ${st.y.toFixed(0)}) server=(${st.sx.toFixed(0)}, ${st.sy.toFixed(0)}) alive=${st.alive}/${st.actors} visiblePlayers=${st.players.length} visibleLoot=${st.loot.length}`);
  if (st.actors !== 16) throw new Error(`expected a bot-free 16-actor room, got ${st.actors}`);
  await shot('05-landed');
  // Grab the guaranteed gun at our feet.
  for (let k = 0; k < 3; k++) {
    const cur = (await state())!;
    if (cur.w1 || cur.w2) break;
    await page.keyboard.press('KeyE');
    await sleep(180);
  }
  st = (await state())!;

  // HUD sanity (incl. split armor/stamina row and hidden 4th weapon slot without a Bag).
  console.log('hud:', JSON.stringify(await page.evaluate(() => ({
    stamina: document.getElementById('stamina-text')?.textContent,
    staminaVisible: !!document.getElementById('stamina-bar') && document.getElementById('stamina-bar')!.getBoundingClientRect().width > 40,
    bagSlotHidden: document.getElementById('wslot-4')?.classList.contains('hidden'),
    alive: document.getElementById('alive-count')?.textContent,
    total: document.getElementById('total-count')?.textContent,
    zone: document.getElementById('zone-text')?.textContent,
    kills: document.getElementById('kill-chip')?.textContent?.trim(),
    minimapW: Math.round(document.getElementById('minimap')?.getBoundingClientRect().width ?? 0),
    hidden: document.getElementById('hud')?.classList.contains('hidden'),
  }))));
  if (!(await page.evaluate(() => document.getElementById('stamina-bar')!.getBoundingClientRect().width > 40))) throw new Error('stamina bar half missing');
  if (!(await page.locator('#wslot-4').evaluate((el) => el.classList.contains('hidden')))) throw new Error('slot 4 should be hidden without a Bag');
  if (!(await page.evaluate(() => document.getElementById('minimap')!.getBoundingClientRect().width >= 100))) throw new Error('minimap missing or collapsed');

  // --- Move for a moment to verify movement & prediction (try another direction if a wall blocks).
  let moved = 0;
  for (const [key, axis, sign] of [['KeyD', 'x', 1], ['KeyA', 'x', -1], ['KeyS', 'y', 1], ['KeyW', 'y', -1]] as const) {
    const before = (await state())!;
    await page.keyboard.down(key);
    await sleep(450);
    await page.keyboard.up(key);
    await sleep(250);
    st = (await state())!;
    moved = (st[axis] - before[axis]) * sign;
    console.log(`moved ${key}: d${axis}=${moved.toFixed(1)} (pred) state=${st.state}`);
    if (moved > 40) break;
  }
  if (moved <= 40) throw new Error('movement failed');

  // --- Find and collect a gun, steering with real keyboard input along an A* path.
  // (Usually already picked up right after landing; otherwise walk to the nearest gun in the AOI.)
  let gotGun = Boolean(st.w1 || st.w2);
  for (let attempt = 0; attempt < 4 && !gotGun; attempt++) {
    st = (await state())!;
    if (st.state !== 2) throw new Error('player was eliminated before looting');
    const guns = st.loot.filter((l: any) => l.kind >= 1 && l.kind <= 8)
      .map((l: any) => ({ ...l, d: Math.hypot(l.x - st.x, l.y - st.y) }))
      .toSorted((a: any, b: any) => a.d - b.d);
    if (guns.length === 0) { await sleep(400); continue; }
    const g = guns[0];
    console.log(`loot target: kind=${g.kind} at (${g.x.toFixed(0)}, ${g.y.toFixed(0)}) dist=${g.d.toFixed(0)}`);
    const path = walk.findPath(map, st.x, st.y, g.x, g.y) ?? [{ x: g.x, y: g.y }];
    for (let i = 0; i < path.length; i++) {
      const s2 = (await state())!;
      if (s2.state !== 2) throw new Error('player was eliminated while walking to loot');
      // If the loot vanished (someone else took it), bail.
      if (!s2.loot.some((l: any) => l.id === g.id) && Math.hypot(s2.x - g.x, s2.y - g.y) > 60) { console.log('  loot vanished'); break; }
      if (Math.hypot(s2.x - g.x, s2.y - g.y) < 58) break;
      const last = i === path.length - 1;
      await steer(path[i].x, path[i].y, last ? 30 : 22, 6000);
      const s3 = (await state())!;
      if (Math.hypot(s3.x - g.x, s3.y - g.y) < 80) break;
    }
    let s4 = (await state())!;
    if (Math.hypot(s4.x - g.x, s4.y - g.y) < 95) {
      // Interact; if the first attempt doesn't register, press again.
      for (let k = 0; k < 3; k++) {
        await page.keyboard.press('KeyE');
        await sleep(220);
        s4 = (await state())!;
        if (s4.w1 || s4.w2) break;
      }
    }
    if (s4.w1 || s4.w2) gotGun = true;
    console.log(`  after interact: w1=${s4.w1} w2=${s4.w2} dist=${Math.hypot(s4.x - g.x, s4.y - g.y).toFixed(0)} slot=${s4.slot}`);
  }
  if (!gotGun) throw new Error('did not manage to pick up a gun');
  await sleep(350);
  await shot('06-gun-picked');
  st = (await state())!;
  console.log(`armed: w1=${st.w1} mag1=${st.mag1} w2=${st.w2} mag2=${st.mag2} slot=${st.slot} ownSlot=${st.ownSlot}`);

  const gunId = st.w1 || st.w2;
  const gunDef = gunId ? GUNS[gunId] : null;
  if (!gunDef) throw new Error('no gun definition after pickup (eliminated before the firing check?)');
  const ammoKind = gunDef.ammo === 'light' ? LOOT.AMMO_LIGHT : gunDef.ammo === 'heavy' ? LOOT.AMMO_HEAVY : LOOT.AMMO_SHELLS;
  const inv = () => page.evaluate(() => { const o = (window as any).__foes.own; return { l: o.reserveLight, h: o.reserveHeavy, s: o.reserveShells, st: o.stim, m: o.medkits, rg: o.regen, a: o.armor }; });

  async function walkToLoot(kind: number, stopDist = 30): Promise<boolean> {
    const s0 = (await state())!;
    const items = s0.loot.filter((l: any) => l.kind === kind)
      .map((l: any) => ({ ...l, d: Math.hypot(l.x - s0.x, l.y - s0.y) }))
      .toSorted((a: any, b: any) => a.d - b.d);
    console.log(`auto-pickup kind ${kind}: ${items.length} candidate(s)${items[0] ? `, nearest ${items[0].d.toFixed(0)}px` : ''}`);
    if (!items.length) return false;
    const it = items[0];
    const path = walk.findPath(map, s0.x, s0.y, it.x, it.y) ?? [{ x: it.x, y: it.y }];
    for (let i = 0; i < path.length; i++) {
      const s2 = (await state())!;
      if (s2.state !== 2) return false;
      if (Math.hypot(s2.x - it.x, s2.y - it.y) < stopDist) break;
      if (!s2.loot.some((l: any) => l.id === it.id)) break;
      await steer(path[i].x, path[i].y, i === path.length - 1 ? 12 : 22, 6000);
    }
    await sleep(260);
    return true;
  }

  // --- Auto-pickup: walk over an ammo box matching our gun (no key needed).
  const invBefore = await inv();
  await walkToLoot(ammoKind, 26);
  const invAfterAmmo = await inv();
  console.log('inventory before/after ammo box:', JSON.stringify(invBefore), '->', JSON.stringify(invAfterAmmo));
  const gotAmmo = invAfterAmmo.l + invAfterAmmo.h + invAfterAmmo.s > invBefore.l + invBefore.h + invBefore.s;
  if (!gotAmmo) throw new Error('could not reach a matching ammo box for the reload check');

  // --- Aim and hold fire (two bursts, one screenshot mid-burst).
  await page.mouse.move(900, 470);
  await sleep(200);
  st = (await state())!;
  const magBefore = st.w1 ? st.mag1 : st.mag2;
  await page.mouse.down();
  await sleep(260);
  await shot('07-firing');
  await sleep(420);
  await page.mouse.up();
  await sleep(220);
  st = (await state())!;
  const magAfter = st.w1 ? st.mag1 : st.mag2;
  console.log(`fired: mag ${magBefore} -> ${magAfter} (server mag)`);
  if (magAfter >= magBefore) throw new Error('shooting did not consume ammo');
  await shot('08-after-firing');

  // --- Reload with R, check cast bar and refill.
  await page.keyboard.press('KeyR');
  await sleep(420);
  st = (await state())!;
  const castHidden = await page.locator('#cast-bar').evaluate((el) => el.classList.contains('hidden'));
  const castLabel = await page.locator('#cast-label').innerText();
  console.log(`reloading: reloadMs=${st.reloadMs} castBarHidden=${castHidden} label="${castLabel}"`);
  await shot('09-reloading');
  if (st.reloadMs <= 0) throw new Error('reload did not start');
  if (castHidden) throw new Error('cast bar not visible while reloading');
  await page.waitForFunction(
    ({ slot, minMag }) => {
      const o = (window as any).__foes?.own;
      if (!o) return false;
      const mag = slot === 1 ? o.mag1 : o.mag2;
      return o.reloadMs === 0 && mag > minMag;
    },
    { slot: st.w1 ? 1 : 2, minMag: magAfter },
    { timeout: 8000 },
  );
  await sleep(150);
  st = (await state())!;
  const magAfterReload = st.w1 ? st.mag1 : st.mag2;
  console.log(`reloaded: mag ${magAfter} -> ${magAfterReload} (mag size ${gunDef.mag})`);
  if (magAfterReload <= magAfter) throw new Error('reload did not refill the magazine');

  // --- Stim auto-pickup (loot exists in a deterministic first match; walk to it if present).
  if ((await state())!.state === 2) {
    await walkToLoot(LOOT.STIM, 26);
    console.log('inventory after stim walk:', JSON.stringify(await inv()));
  }

  // --- Weapon switching: fists (Q) then back to the gun (1).
  st = (await state())!;
  if (st.state !== 2) throw new Error('player was eliminated before the weapon-switch check');
  await page.keyboard.press('KeyQ');
  await sleep(200);
  if ((await state())!.slot !== 0) throw new Error('Q did not switch to fists');
  if (!(await page.locator('.wslot[data-slot="0"]').evaluate((el) => el.classList.contains('active')))) throw new Error('fists tile did not become active');
  await shot('10-fists');
  await page.keyboard.press('Digit1');
  await sleep(200);
  if ((await state())!.slot !== 1) throw new Error('1 did not switch back to the gun slot');

  // --- Help overlay + minimap + wider look.
  await page.keyboard.press('KeyH');
  await sleep(300);
  await shot('11-help');
  await page.keyboard.press('Escape');
  await sleep(200);
  const helpClosed = await page.locator('#help-overlay').evaluate((el) => el.classList.contains('hidden'));
  console.log('help closed with Escape:', helpClosed);
  if (!helpClosed) throw new Error('help modal did not close with Escape');

  const badLogs = logs.filter((l) => l.startsWith('[error]') || l.startsWith('[pageerror]'));
  console.log('console problems:', logs.length ? logs.join('\n') : '(none)');
  if (badLogs.length) throw new Error(`browser reported errors:\n${badLogs.join('\n')}`);
  console.log('PASS');
} catch (err) {
  failed = true;
  console.error('FAIL:', err instanceof Error ? err.message : err);
  try { await shot('99-failure'); } catch { /* ignore */ }
  console.error('state at failure:', JSON.stringify(await page.evaluate(() => { const g = (window as any).__foes; const o = g?.own; return o ? { state: o.state, phase: o.matchPhase, hp: o.hp, x: o.x, y: o.y, alive: o.aliveCount, dropUI: g.dropUIMode, w1: o.w1, w2: o.w2 } : null; })));
  if (logs.length) console.error(logs.join('\n'));
} finally {
  if (dummyPinger) clearInterval(dummyPinger);
  for (const ws of dummySockets) { try { ws.close(); } catch { /* ignore */ } }
  await browser.close();
  process.exit(failed ? 1 : 0);
}
