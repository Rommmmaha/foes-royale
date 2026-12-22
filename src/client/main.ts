import './style.css';
import { Game } from './game';
import { loadSpritesAsync } from './sprites';
import { perf } from './perf';
import { SessionProfiler, copyTextToClipboard } from './profiler';
import { resolveRoomName } from '../shared/config';

const params = new URLSearchParams(location.search);
// Invalid room names are resolved to "arena"; the welcome event reports the real room.
const room = resolveRoomName(params.get('room') ?? '');

const canvas = document.getElementById('game') as HTMLCanvasElement;
const game = new Game(room, canvas, true);
void loadSpritesAsync().then((sprites) => game.renderer.setSprites(sprites));
const profiler = new SessionProfiler();

// Handy for debugging and the automated browser tests.
(window as unknown as { __foes?: Game }).__foes = game;

window.addEventListener('resize', () => game.renderer.resize());
// ---- Tab visibility: don't pin a Durable Object for hidden tabs; pause landing polls ----
const HIDDEN_CLOSE_MS = 60_000;
let hiddenTimer = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    game.input.clear();
    window.clearTimeout(hiddenTimer);
    hiddenTimer = window.setTimeout(() => {
      if (document.hidden) game.idleClose();
    }, HIDDEN_CLOSE_MS);
  } else {
    window.clearTimeout(hiddenTimer);
    game.resumeFromIdle();
    game.resetFrameClock();
    if (game.mode === 'landing') void refreshStatus(false);
  }
});

interface StatusPayload {
  online?: number;
  reconnecting?: number;
  phase?: number;
  lobbyInMs?: number;
  dropWindowOpen?: boolean;
  legend?: { name: string; kills: number; wins: number } | null;
}

let statusBusy = false;
let statusPayload: { data: StatusPayload; at: number } | null = null;

/** Paint the landing status from the last /api/status payload, ticking the lobby countdown locally. */
function renderStatus(): void {
  if (game.mode !== 'landing' || !statusPayload) return;
  const s = statusPayload.data;
  const elapsed = Date.now() - statusPayload.at;
  let text = 'waiting for players';
  if (s.phase === 1) {
    text = s.dropWindowOpen ? 'match in progress — drop in while you can' : 'match in progress';
  } else if (s.phase === 0 && typeof s.lobbyInMs === 'number' && s.lobbyInMs > 0) {
    const left = Math.ceil((s.lobbyInMs - elapsed) / 1000);
    text = left > 0 ? `match starting in :${left}` : 'waiting for players';
  } else if (s.phase === 2) {
    text = 'match over — next round soon';
  }
  game.ui.setLandingStatus({
    online: typeof s.online === 'number' ? s.online : undefined,
    legend: s.legend ?? null,
    text,
    live: true,
  });
}

async function fetchStatus(): Promise<Response> {
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 4000);
  try {
    return await fetch(`/api/status?room=${encodeURIComponent(room)}`, { cache: 'no-store', signal: ctrl.signal });
  } finally {
    window.clearTimeout(timer);
  }
}

async function refreshStatus(first: boolean): Promise<void> {
  if (statusBusy || game.mode !== 'landing') return;
  statusBusy = true;
  try {
    const res = await fetchStatus();
    if (!res.ok) throw new Error(`status ${res.status}`);
    const s = (await res.json()) as StatusPayload;
    statusPayload = { data: s, at: Date.now() };
    renderStatus();
  } catch {
    if (first && game.mode === 'landing') {
      game.ui.setLandingStatus({ text: 'waiting for the server to answer…', live: false, error: false });
    }
  } finally {
    statusBusy = false;
  }
}

window.addEventListener('foes-landing', () => {
  if (game.mode !== 'landing') return;
  statusPayload = null;
  void refreshStatus(false);
});

void refreshStatus(true);
// The Worker caches /api/status for 60 s; polling once a minute keeps idle landing tabs cheap.
window.setInterval(() => {
  if (game.mode === 'landing' && !document.hidden) void refreshStatus(false);
}, 60_000);
window.setInterval(() => {
  if (game.mode === 'landing' && statusPayload && !document.hidden) renderStatus();
}, 1000);

if (window.innerWidth > 820 && !game.ui.loadName()) {
  window.setTimeout(() => {
    if (game.mode === 'landing') game.ui.nameInput.focus({ preventScroll: true });
  }, 250);
}

// Idle warm-up after first paint: pre-layout modals, skin picker previews and map caches.
const idle = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
if (typeof idle === 'function') idle(() => game.prewarm(), { timeout: 1500 });
else window.setTimeout(() => game.prewarm(), 600);

async function toggleProfiling(): Promise<void> {
  if (!profiler.active) {
    profiler.start();
    game.ui.setProfiling(true);
    game.ui.toast('Profiling started — click again to copy logs', 'info', 1600);
    return;
  }
  const exp = profiler.stop({
    room: game.room,
    net: game.net.stats(),
    renderer: {
      backingW: canvas.width, backingH: canvas.height,
      dpr: game.renderer.dpr, dprCap: game.renderer.dprCap,
    },
  });
  game.ui.setProfiling(false);
  const ok = await copyTextToClipboard(exp.text);
  if (ok) {
    const kb = Math.max(1, Math.round(exp.bytes / 1024));
    game.ui.toast(`Profile copied to clipboard (${exp.frames} frames, ${kb} KB)`, 'info', 2400);
  } else {
    console.log(exp.text);
    game.ui.toast('Clipboard unavailable — profile logged to console', 'warn', 3000);
  }
}
game.ui.btnProfile.addEventListener('click', () => { void toggleProfiling(); });

let lastErrLog = 0;
function frame(now: number): void {
  try {
    if (!document.hidden) {
      if (perf.enabled || profiler.active) {
        const t0 = performance.now();
        game.update(now);
        const t1 = performance.now();
        game.render(now);
        const t2 = performance.now();
        const c = game.perfCounts();
        const updateMs = t1 - t0;
        const renderMs = t2 - t1;
        if (perf.enabled) {
          perf.record(now, updateMs, renderMs, canvas.width, canvas.height, game.renderer.dpr, c.actors, c.loot, c.vehicles, c.particles);
        }
        if (profiler.active) {
          profiler.record(now, updateMs, renderMs, canvas.width, canvas.height, game.renderer.dpr, c.actors, c.loot, c.vehicles, c.particles);
        }
      } else {
        game.update(now);
        game.render(now);
      }
    }
  } catch (err) {
    // A single bad frame must never stop the loop (reconnect scheduling and input live in update()).
    if (now - lastErrLog > 5000) {
      lastErrLog = now;
      console.error('frame error', err);
    }
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
