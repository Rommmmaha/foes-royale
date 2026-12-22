// Browser test: full match with an early participant and a late spectator, through the end
// overlay and into the next lobby. Takes ~2-3 minutes (real match timers). Requires a running
// server (bun run dev) and Chromium.
// Usage: bun run tests/e2e/fullmatch.ts

import { launchBrowser, BASE, SHOTS_DIR, sleep } from './common';

const room = 'full' + Date.now().toString(36);
const log = (...a: unknown[]) => console.log(`[full ${new Date().toISOString().slice(14, 19)}]`, ...a);

const browser = await launchBrowser();
const errs: string[] = [];
async function openPlayer(name: string) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(`[${name}] ${e.message}`));
  await page.goto(`${BASE}/?room=${room}`, { waitUntil: 'domcontentloaded' });
  await sleep(1000);
  await page.fill('#name-input', name);
  await page.click('#btn-play');
  return page;
}

try {
  const a = await openPlayer('EarlyBird');
  await a.waitForSelector('#drop-overlay:not(.hidden)', { timeout: 8000 });
  await a.waitForTimeout(400);
  // Solo lobby defaults to Wait for players ON; uncheck it so the match starts with bots.
  await a.uncheck('#drop-wait-toggle');
  await a.waitForTimeout(150);
  // Pick the map centre area and lock it in.
  const box = await a.locator('#dropmap').boundingBox();
  if (!box) throw new Error('no drop map');
  await a.mouse.click(box.x + box.width * 0.52, box.y + box.height * 0.5);
  await a.waitForTimeout(150);
  await a.click('#btn-drop-confirm');
  await a.waitForSelector('#drop-overlay.hidden', { state: 'attached', timeout: 25000 });
  log('EarlyBird locked in; waiting for the match to start...');
  await a.waitForFunction(() => (window as any).__foes?.own?.state === 2, undefined, { timeout: 25000 });
  const startedAt = Date.now();
  log('EarlyBird landed in a live match; alive =', await a.evaluate(() => (window as any).__foes.own.aliveCount));
  await a.screenshot({ path: `${SHOTS_DIR}/30-early-landed.png` });

  // Wait until 20s after landing (~22s into the match, past the 20 s drop window), then open the late joiner.
  await sleep(Math.max(0, 20000 - (Date.now() - startedAt)));
  const phaseNow = await a.evaluate(() => (window as any).__foes.own.matchPhase);
  log('phase after 20s (early player):', phaseNow, 'early state:', await a.evaluate(() => (window as any).__foes.own.state));
  if (phaseNow !== 1) throw new Error('match already ended before the late-join window elapsed');

  const b = await openPlayer('LateFoe');
  await b.waitForFunction(() => (window as any).__foes?.own != null, undefined, { timeout: 8000 });
  await sleep(1800);
  const bInfo = await b.evaluate(() => {
    const g = (window as any).__foes;
    return {
      state: g.own.state, phase: g.own.matchPhase, alive: g.own.aliveCount, actors: g.own.actors,
      spectating: document.getElementById('hud')?.classList.contains('spectating'),
      specBarHidden: document.getElementById('spectate-bar')?.classList.contains('hidden'),
      specText: document.getElementById('spectate-text')?.textContent,
    };
  });
  log('LateFoe joined:', JSON.stringify(bInfo));
  if (bInfo.state !== 0 || bInfo.phase !== 1) throw new Error('late joiner was not queued as spectator');
  if (!bInfo.spectating || bInfo.specBarHidden) throw new Error('spectator HUD state wrong');
  await sleep(1200);
  await b.screenshot({ path: `${SHOTS_DIR}/31-late-spectating.png` });

  // Wait for the match to end.
  log('waiting for match end...');
  await a.waitForFunction(() => (window as any).__foes?.own?.matchPhase === 2, undefined, { timeout: 480000 });
  await sleep(900);
  const aEnd = await a.evaluate(() => ({
    hidden: document.getElementById('end-overlay')?.classList.contains('hidden'),
    title: document.getElementById('end-title')?.textContent,
    sub: document.getElementById('end-sub')?.textContent,
    timer: document.getElementById('end-timer')?.textContent,
    win: document.querySelector('.end-card')?.classList.contains('win'),
    stats: document.getElementById('end-stats')?.textContent,
    alive: (window as any).__foes.own.aliveCount,
    myState: (window as any).__foes.own.state,
  }));
  log('EarlyBird end overlay:', JSON.stringify(aEnd));
  if (aEnd.hidden) throw new Error('participant did not see the end overlay');
  if (!/Placement/.test(aEnd.stats ?? '') || !/Damage dealt/.test(aEnd.stats ?? '') || !/Survived/.test(aEnd.stats ?? '')) {
    throw new Error(`participant end card is missing personal stats: ${aEnd.stats}`);
  }
  await a.screenshot({ path: `${SHOTS_DIR}/32-early-end-overlay.png` });

  const bEnd = await b.evaluate(() => ({
    hidden: document.getElementById('end-overlay')?.classList.contains('hidden'),
    title: document.getElementById('end-title')?.textContent,
    win: document.querySelector('.end-card')?.classList.contains('win'),
    specBarHidden: document.getElementById('spectate-bar')?.classList.contains('hidden'),
  }));
  log('LateFoe end phase:', JSON.stringify(bEnd));
  // Late joiners also receive the end event (so they know who won while waiting for the next lobby).
  if (bEnd.hidden) throw new Error('late joiner should see the result overlay');
  // Foes-style titles: only the winner sees VICTORY; everyone else (including late spectators) sees GAME OVER.
  if (aEnd.title !== (aEnd.win ? 'VICTORY' : 'GAME OVER')) throw new Error(`participant end title mismatch: win=${aEnd.win} title=${aEnd.title}`);
  if (bEnd.title !== 'GAME OVER') throw new Error(`late joiner end title should be GAME OVER, got ${bEnd.title}`);
  if (bEnd.win) throw new Error('late joiner should never get the win card');
  await sleep(500);
  await b.screenshot({ path: `${SHOTS_DIR}/33-late-end-phase.png` });

  // Next lobby: both should get the drop overlay back.
  log('waiting for next lobby...');
  await a.waitForFunction(() => (window as any).__foes?.own?.matchPhase === 0, undefined, { timeout: 20000 });
  await a.waitForSelector('#drop-overlay:not(.hidden)', { timeout: 5000 });
  await sleep(900);
  await a.screenshot({ path: `${SHOTS_DIR}/34-next-lobby.png` });
  const aLobby = await a.evaluate(() => ({
    dropUI: (window as any).__foes.dropUIMode, endHidden: document.getElementById('end-overlay')?.classList.contains('hidden'),
    title: document.getElementById('drop-title')?.textContent, career: (window as any).__foes.career,
  }));
  const bLobby = await b.evaluate(() => ({ dropUI: (window as any).__foes.dropUIMode, loop: (window as any).__foes.own.matchPhase }));
  log('next lobby: EarlyBird', JSON.stringify(aLobby), '| LateFoe', JSON.stringify(bLobby));
  if (aLobby.dropUI !== 'lobby' || bLobby.dropUI !== 'lobby') throw new Error('drop overlay did not return for both players');
  log('console/page errors:', errs.length ? errs.join('\n') : '(none)');
  log('PASS');
  await browser.close();
  process.exit(0);
} catch (err) {
  console.error('FAIL:', err instanceof Error ? err.message : err);
  if (errs.length) console.error(errs.join('\n'));
  await browser.close();
  process.exit(1);
}
