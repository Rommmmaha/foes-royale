// Deterministic synthetic performance bench for the Foes Royale client.
// Serves dist/client (or --url), launches Chromium through the GPU-attested launch helper,
// injects the deterministic 16-actor scene through window.__foes networking, measures native
// rAF cadence for --duration, then a paced-144 work-budget loop (real update/render once per
// rAF with synthetic 6.944 ms timestamps and a synthetic performance.now clock).
//
// Usage: bun tests/perf/bench.ts [flags]; see --help or tests/perf/README.md.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CDPSession, Page } from 'playwright-core';
import { launchPerfBrowser, type PerfBackendInfo, type PerfBrowser } from './launch';
import {
  summarize, summarizeFrames, summarizeWork,
  type FrameSummary, type PerfMetricsSnapshot, type StatSummary, type WorkSummary,
} from '../../src/client/perf';
import type { SceneCounts, SceneInfo } from './scene';

const ROOT = path.resolve(import.meta.dir, '../..');
const CLIENT_DIR = path.join(ROOT, 'dist/client');
const SCENE_ENTRY = path.join(import.meta.dir, 'scene.ts');
const PERF_ENTRY = path.join(ROOT, 'src/client/perf.ts');
const PACE_FRAME_MS = 1000 / 144;
const TRACE_DIR = path.join(os.tmpdir(), 'foes-royale-perf');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
};

interface BenchOptions {
  url: string | undefined;
  build: boolean;
  viewport: { width: number; height: number };
  dpr: number;
  dprCap: number | undefined;
  software: boolean;
  trace: boolean;
  traceOut: string | undefined;
  durationMs: number;
  warmupMs: number;
  steps: number;
  seed: number;
  json: boolean;
  out: string | undefined;
  headed: boolean;
  requireHardware: boolean;
  help: boolean;
}

function defaultOptions(): BenchOptions {
  return {
    url: undefined,
    build: false,
    viewport: { width: 1920, height: 1080 },
    dpr: 1,
    dprCap: undefined,
    software: false,
    trace: false,
    traceOut: undefined,
    durationMs: 5000,
    warmupMs: 1500,
    steps: 300,
    seed: 1,
    json: false,
    out: undefined,
    headed: false,
    requireHardware: false,
    help: false,
  };
}

function printHelp(): void {
  console.log(`Foes Royale performance bench

Usage: bun tests/perf/bench.ts [options]

Options:
  --url <base>            Benchmark an already-served base URL instead of dist/client
  --build                 Run "bun run build" before serving dist/client
  --viewport <WxH>        Viewport size (default 1920x1080)
  --dpr <n>               Device scale factor (default 1)
  --dpr-cap <n>           Pin renderer dprCap (default: app's initial cap, 1.5)
  --software              Use SwiftShader explicitly (skip hardware GPU attestation)
  --duration <ms>         Native rAF sampling duration (default 5000)
  --warmup <ms>           Warmup before sampling (default 1500)
  --steps <n>             Paced-144 work-budget steps (default 300)
  --seed <n>              Deterministic scene seed (default 1)
  --trace                 Capture a CDP trace during native sampling and summarize it
  --trace-out <path>      Trace output path (implies --trace)
  --json                  Print only the JSON result to stdout
  --out <path>            Write the JSON result to a file
  --headed                Run Chromium headed (requires a display)
  --require-hardware      Fail instead of falling back to SwiftShader
  -h, --help              Show this help

If dist/client is missing (or --build is passed), the client is built with "bun run build".
A stale dist/client is reported in the result/logs but not rebuilt unless --build is passed.`);
}

function parsePositiveInt(key: string, value: string): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${key} expects a positive number, got ${value}`);
  return Math.floor(n);
}

function parseArgs(argv: string[]): BenchOptions {
  const opts = defaultOptions();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    let key = arg;
    let inline: string | undefined;
    const eq = arg.indexOf('=');
    if (arg.startsWith('--') && eq > 0) {
      key = arg.slice(0, eq);
      inline = arg.slice(eq + 1);
    }
    const take = (): string => {
      if (inline !== undefined) return inline;
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`missing value for ${key}`);
      i++;
      return next;
    };
    switch (key) {
      case '--url': opts.url = take(); break;
      case '--build': opts.build = true; break;
      case '--viewport': {
        const raw = take();
        const match = /^(\d+)x(\d+)$/i.exec(raw);
        if (!match) throw new Error(`--viewport expects WxH, got ${raw}`);
        opts.viewport = { width: Number(match[1]), height: Number(match[2]) };
        break;
      }
      case '--dpr': {
        const n = Number(take());
        if (!Number.isFinite(n) || n <= 0) throw new Error('--dpr expects a positive number');
        opts.dpr = n;
        break;
      }
      case '--dpr-cap': {
        const n = Number(take());
        if (!Number.isFinite(n) || n <= 0) throw new Error('--dpr-cap expects a positive number');
        opts.dprCap = n;
        break;
      }
      case '--software': opts.software = true; break;
      case '--trace': opts.trace = true; break;
      case '--trace-out': opts.traceOut = take(); opts.trace = true; break;
      case '--duration': opts.durationMs = parsePositiveInt('--duration', take()); break;
      case '--warmup': opts.warmupMs = parsePositiveInt('--warmup', take()); break;
      case '--steps': opts.steps = parsePositiveInt('--steps', take()); break;
      case '--seed': {
        const n = Number(take());
        if (!Number.isFinite(n)) throw new Error('--seed expects a number');
        opts.seed = Math.trunc(n);
        break;
      }
      case '--json': opts.json = true; break;
      case '--out': opts.out = take(); break;
      case '--headed': opts.headed = true; break;
      case '--require-hardware': opts.requireHardware = true; break;
      case '-h':
      case '--help': opts.help = true; break;
      default: throw new Error(`unknown option ${arg} (try --help)`);
    }
  }
  return opts;
}

function latestMtime(target: string, skip?: string): number {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(target);
  } catch {
    return 0;
  }
  if (stat.isFile()) return stat.mtimeMs;
  let max = 0;
  for (const name of fs.readdirSync(target)) {
    const full = path.join(target, name);
    if (skip && full === skip) continue;
    const m = latestMtime(full);
    if (m > max) max = m;
  }
  return max;
}

function distIsStale(): boolean {
  const index = path.join(CLIENT_DIR, 'index.html');
  if (!fs.existsSync(index)) return true;
  const built = fs.statSync(index).mtimeMs;
  const inputs = [
    path.join(ROOT, 'index.html'),
    path.join(ROOT, 'vite.config.ts'),
    path.join(ROOT, 'package.json'),
    path.join(ROOT, 'src/shared'),
  ];
  let newest = 0;
  for (const input of inputs) newest = Math.max(newest, latestMtime(input));
  // perf.ts is a new-file deliverable that may not be imported by the client yet; edits to the
  // app that wire it in touch main.ts/game.ts and are caught there.
  newest = Math.max(newest, latestMtime(path.join(ROOT, 'src/client'), path.join(ROOT, 'src/client/perf.ts')));
  return newest > built + 1000;
}

function runBuild(): void {
  console.error('bench: running bun run build ...');
  const result = Bun.spawnSync({
    cmd: ['bun', 'run', 'build'],
    cwd: ROOT,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (result.exitCode !== 0) throw new Error(`build failed with exit code ${result.exitCode}`);
}

function serveClientDir(dir: string): { url: string; stop: () => void } {
  const index = path.join(dir, 'index.html');
  if (!fs.existsSync(index)) throw new Error(`missing ${index}; run bun run build first`);
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/api/status') {
        return Response.json({ online: 1, reconnecting: 0, phase: 0, lobbyInMs: 0 });
      }
      if (url.pathname.startsWith('/api/')) {
        return Response.json({ error: 'static bench server' }, { status: 404 });
      }
      let decoded: string;
      try {
        decoded = decodeURIComponent(url.pathname);
      } catch {
        return new Response('bad request', { status: 400 });
      }
      const rel = decoded === '/' ? '/index.html' : decoded;
      const filePath = path.resolve(dir, `.${rel}`);
      if (filePath !== dir && !filePath.startsWith(dir + path.sep)) {
        return new Response('forbidden', { status: 403 });
      }
      const file = Bun.file(filePath);
      if (!(await file.exists())) return new Response('not found', { status: 404 });
      const type = MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
      return new Response(file, {
        headers: { 'content-type': type, 'cache-control': 'no-store' },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => { server.stop(true); },
  };
}

async function bundleToScript(entry: string): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    target: 'browser',
    format: 'iife',
    minify: false,
  });
  if (!result.success) {
    const detail = result.logs.map((log) => String(log)).join('\n');
    throw new Error(`bundle failed for ${entry}:\n${detail}`);
  }
  const output = result.outputs[0];
  if (!output) throw new Error(`bundle produced no output for ${entry}`);
  return await output.text();
}

// Runs in the page before any app script. Captures original update/render and wraps them for
// timing + optional perf.ts recording; avoids touching the app bundle itself.
function pageHook(): void {
  const W = window as unknown as Record<string, unknown>;
  interface BenchHook {
    manual: boolean;
    active: boolean;
    feedPerf: boolean;
    updateMs: number[];
    renderMs: number[];
    frameDeltas: number[];
    longtasks: Array<{ startTime: number; duration: number }>;
    loafs: Array<Record<string, unknown>>;
    origUpdate: ((now: number) => void) | null;
    origRender: ((now: number) => void) | null;
    pendingUpdateMs: number;
    startNative: () => void;
    stopNative: () => Record<string, unknown>;
  }
  let B: BenchHook;
  const startNative = (): void => {
    B.updateMs.length = 0;
    B.renderMs.length = 0;
    B.frameDeltas.length = 0;
    B.longtasks.length = 0;
    B.loafs.length = 0;
    const perf = W.__foesPerf as { reset?: () => void } | undefined;
    if (perf && typeof perf.reset === 'function') perf.reset();
    B.active = true;
    let last = 0;
    const probe = (ts: number): void => {
      if (!B.active) return;
      if (last > 0) B.frameDeltas.push(ts - last);
      last = ts;
      requestAnimationFrame(probe);
    };
    requestAnimationFrame(probe);
  };
  const stopNative = (): Record<string, unknown> => {
    B.active = false;
    return {
      updateMs: B.updateMs.slice(),
      renderMs: B.renderMs.slice(),
      frameDeltas: B.frameDeltas.slice(),
      longtasks: B.longtasks.slice(),
      loafs: B.loafs.slice(),
    };
  };
  B = {
    manual: false,
    active: false,
    feedPerf: false,
    updateMs: [],
    renderMs: [],
    frameDeltas: [],
    longtasks: [],
    loafs: [],
    origUpdate: null,
    origRender: null,
    pendingUpdateMs: 0,
    startNative,
    stopNative,
  };
  W.__perfBench = B;

  let game: unknown = null;
  Object.defineProperty(W, '__foes', {
    configurable: true,
    get() { return game; },
    set(value: unknown) {
      game = value;
      const g = value as { update?: (now: number) => void; render?: (now: number) => void } | null;
      if (!g || typeof g.update !== 'function' || typeof g.render !== 'function') return;
      const origUpdate = g.update.bind(g);
      const origRender = g.render.bind(g);
      B.origUpdate = origUpdate;
      B.origRender = origRender;
      g.update = function update(now: number): void {
        if (B.manual) return;
        const t0 = performance.now();
        origUpdate(now);
        if (B.active) {
          const dt = performance.now() - t0;
          B.updateMs.push(dt);
          B.pendingUpdateMs = dt;
        }
      };
      g.render = function render(now: number): void {
        if (B.manual) return;
        const t0 = performance.now();
        origRender(now);
        if (!B.active) return;
        const dt = performance.now() - t0;
        B.renderMs.push(dt);
        if (!B.feedPerf) return;
        const perf = W.__foesPerf as { record?: (...args: number[]) => void; enabled?: boolean } | undefined;
        if (!perf || typeof perf.record !== 'function' || !perf.enabled) return;
        const live = W.__foes as {
          renderer?: { canvas?: { width?: number; height?: number }; dpr?: number };
          snaps?: Array<{ loot?: unknown[]; vehicles?: unknown[]; players?: unknown[] }>;
          lastViewActors?: unknown[];
          fx?: { particles?: unknown[] };
        } | undefined;
        const renderer = live?.renderer;
        const canvas = renderer?.canvas;
        const snaps = live?.snaps;
        const latest = snaps && snaps.length > 0 ? snaps[snaps.length - 1] : null;
        const actors = Array.isArray(live?.lastViewActors)
          ? live.lastViewActors.length
          : Math.max(0, (latest?.players?.length ?? 1) - 1);
        perf.record(
          now, B.pendingUpdateMs, dt,
          canvas?.width ?? 0, canvas?.height ?? 0, renderer?.dpr ?? 1,
          actors, latest?.loot?.length ?? 0, latest?.vehicles?.length ?? 0,
          Array.isArray(live?.fx?.particles) ? live.fx.particles.length : 0,
        );
      };
    },
  });

  try {
    const supported = (PerformanceObserver as unknown as { supportedEntryTypes?: string[] }).supportedEntryTypes ?? [];
    if (supported.includes('longtask')) {
      new PerformanceObserver((list) => {
        if (!B.active) return;
        for (const entry of list.getEntries()) {
          B.longtasks.push({ startTime: entry.startTime, duration: entry.duration });
        }
      }).observe({ type: 'longtask', buffered: false });
    }
    if (supported.includes('long-animation-frame')) {
      new PerformanceObserver((list) => {
        if (!B.active) return;
        for (const entry of list.getEntries()) {
          const e = entry as PerformanceEntry & {
            blockingDuration?: number;
            renderStart?: number;
            styleAndLayoutStart?: number;
            scripts?: Array<{
              sourceFunctionName?: string;
              invoker?: string;
              duration?: number;
              forcedStyleAndLayoutDuration?: number;
            }>;
          };
          B.loafs.push({
            startTime: e.startTime,
            duration: e.duration,
            blockingDuration: e.blockingDuration,
            renderStart: e.renderStart,
            styleAndLayoutStart: e.styleAndLayoutStart,
            scripts: (e.scripts ?? []).map((s) => ({
              name: s.sourceFunctionName,
              invoker: s.invoker,
              duration: s.duration,
              forcedLayout: s.forcedStyleAndLayoutDuration,
            })),
          });
        }
      }).observe({ type: 'long-animation-frame', buffered: false });
    }
  } catch { /* observers unavailable */ }
}

interface TraceSummary {
  path: string;
  sizeBytes: number;
  eventCount: number;
  top: Array<{ name: string; count: number; totalMs: number; meanMs: number }>;
  rendererFrames: number | null;
  gpuTaskTotalMs: number | null;
  error?: string;
}

interface ActiveTrace {
  cdp: CDPSession;
  complete: Promise<string>;
  ended: boolean;
}

async function beginTrace(page: Page): Promise<ActiveTrace> {
  const cdp = await page.context().newCDPSession(page);
  const complete = new Promise<string>((resolve, reject) => {
    cdp.once('Tracing.tracingComplete', (event: { stream?: string }) => {
      const stream = event.stream;
      if (!stream) { resolve(''); return; }
      void (async () => {
        const chunks: string[] = [];
        try {
          for (;;) {
            const r = await cdp.send('IO.read', { handle: stream, size: 4 * 1024 * 1024 }) as { data?: string; eof?: boolean };
            if (r.data) chunks.push(r.data);
            if (r.eof) break;
          }
          await cdp.send('IO.close', { handle: stream });
          resolve(chunks.join(''));
        } catch (err) {
          reject(err);
        }
      })();
    });
  });
  await cdp.send('Tracing.start', {
    categories: 'devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.frame,blink,cc,v8,disabled-by-default-v8.gc',
    transferMode: 'ReturnAsStream',
  });
  return { cdp, complete, ended: false };
}

async function finishTrace(active: ActiveTrace): Promise<string> {
  if (active.ended) return active.complete;
  active.ended = true;
  await active.cdp.send('Tracing.end');
  return await Promise.race([
    active.complete,
    new Promise<string>((resolve) => setTimeout(() => resolve(''), 15_000)),
  ]);
}

function summarizeTraceJson(jsonText: string): Pick<TraceSummary, 'eventCount' | 'top' | 'rendererFrames' | 'gpuTaskTotalMs'> {
  if (!jsonText) return { eventCount: 0, top: [], rendererFrames: null, gpuTaskTotalMs: null };
  const parsed = JSON.parse(jsonText) as { traceEvents?: unknown[] };
  const events = Array.isArray(parsed.traceEvents) ? parsed.traceEvents : [];
  const byName = new Map<string, { count: number; dur: number }>();
  for (const raw of events) {
    const e = raw as { ph?: string; name?: string; dur?: number };
    if (e.ph !== 'X' || typeof e.dur !== 'number' || typeof e.name !== 'string') continue;
    const entry = byName.get(e.name) ?? { count: 0, dur: 0 };
    entry.count++;
    entry.dur += e.dur;
    byName.set(e.name, entry);
  }
  const top = [...byName.entries()]
    .toSorted((a, b) => b[1].dur - a[1].dur)
    .slice(0, 12)
    .map(([name, v]) => ({
      name,
      count: v.count,
      totalMs: Math.round((v.dur / 1000) * 100) / 100,
      meanMs: Math.round((v.dur / 1000 / v.count) * 1000) / 1000,
    }));
  const frames = byName.get('FireAnimationFrame');
  const gpu = byName.get('GPUTask');
  return {
    eventCount: events.length,
    top,
    rendererFrames: frames?.count ?? null,
    gpuTaskTotalMs: gpu ? Math.round((gpu.dur / 1000) * 100) / 100 : null,
  };
}

function round(v: number, digits: number): number {
  const p = 10 ** digits;
  const r = Math.round(v * p) / p;
  return Object.is(r, -0) ? 0 : r;
}

function roundStats<T extends StatSummary>(s: T, digits = 3): T {
  return {
    ...s,
    mean: round(s.mean, digits),
    p50: round(s.p50, digits),
    p95: round(s.p95, digits),
    p99: round(s.p99, digits),
    p999: round(s.p999, digits),
    max: round(s.max, digits),
  };
}

function roundFrameSummary(s: FrameSummary): FrameSummary {
  return {
    ...roundStats(s),
    worstMs: round(s.worstMs, 3),
    fpsMean: round(s.fpsMean, 2),
    fpsLow01: s.fpsLow01 === null ? null : round(s.fpsLow01, 2),
  };
}

function roundWorkSummary(s: WorkSummary): WorkSummary {
  return {
    ...roundStats(s),
    overBudgetPct: round(s.overBudgetPct, 2),
    over10Pct: round(s.over10Pct, 2),
  };
}

interface NativeRaw {
  updateMs: number[];
  renderMs: number[];
  frameDeltas: number[];
  longtasks: Array<{ startTime: number; duration: number }>;
  loafs: Array<Record<string, unknown>>;
}

interface NativeSummary {
  durationMs: number;
  frameMs: FrameSummary;
  updateMs: StatSummary;
  renderMs: StatSummary;
  workMs: WorkSummary;
  longtasks: { count: number; totalMs: number; maxMs: number };
  loaf: {
    count: number;
    maxMs: number;
    withRender: number;
    withStyleLayout: number;
    top: Array<{ durationMs: number; renderStartMs: number; scripts: Array<{ name: string; invoker: string; durationMs: number }> }>;
  };
}

interface PacedRaw {
  steps: number;
  frameStepMs: number;
  updates: number[];
  renders: number[];
  work: number[];
  rafGaps: number[];
  flushMs: number;
  pixelSum: number;
  patchedClock: boolean;
  sceneInfo: SceneInfo | null;
}

interface PacedSummary {
  steps: number;
  frameStepMs: number;
  workMs: WorkSummary;
  updateMs: StatSummary;
  renderMs: StatSummary;
  over6_944: number;
  over6_944Pct: number;
  over10: number;
  over10Pct: number;
  rafGapP50Ms: number;
  flushMs: number;
  pixelSum: number;
  patchedClock: boolean;
}

interface SceneSnapshotState {
  counts: SceneCounts | null;
  info: SceneInfo | null;
  renderer: { canvasW: number | null; canvasH: number | null; w: number | null; h: number | null; dpr: number | null; dprCap: number | null } | null;
  owns: { state: number; hp: number; matchPhase: number } | null;
  perfSnapshot: PerfMetricsSnapshot | null;
}

interface BenchResult {
  tool: 'foes-perf-bench';
  version: 1;
  timestamp: string;
  backend: PerfBackendInfo;
  environment: {
    url: string;
    servedFromDist: boolean;
    built: boolean;
    distStale: boolean;
    viewport: { width: number; height: number };
    dpr: number;
    pinnedDprCap: number;
  };
  scene: {
    id: string;
    version: number;
    seed: number;
    counts: SceneCounts | null;
    info: SceneInfo | null;
    renderer: SceneSnapshotState['renderer'];
    owns: SceneSnapshotState['owns'];
  };
  native: NativeSummary;
  paced144: PacedSummary;
  telemetry: {
    source: 'app' | 'injected' | 'hook-only';
    snapshot: PerfMetricsSnapshot | null;
  };
  trace: TraceSummary | null;
  logs: string[];
}

const f = (v: number | null | undefined, digits = 2): string =>
  v === null || v === undefined || !Number.isFinite(v) ? 'n/a' : v.toFixed(digits);

function statCols(s: StatSummary): string {
  return `mean ${f(s.mean, 3).padStart(8)}  p50 ${f(s.p50, 3).padStart(8)}  p95 ${f(s.p95, 3).padStart(8)}  p99 ${f(s.p99, 3).padStart(8)}  p999 ${f(s.p999, 3).padStart(8)}  max ${f(s.max, 3).padStart(8)}`;
}

function frameCols(s: FrameSummary): string {
  const low = s.fpsLow01 === null ? 'n/a' : `${f(s.fpsLow01, 1)} (${s.low01Frames})`;
  return `${statCols(s)}  fps ${f(s.fpsMean, 1)}  low0.1% ${low}`;
}

function workCols(s: WorkSummary): string {
  return `${statCols(s)}  >${f(s.budgetMs, 3)}: ${s.overBudget} (${f(s.overBudgetPct, 1)}%)  >10: ${s.over10} (${f(s.over10Pct, 1)}%)`;
}

function printTable(result: BenchResult): void {
  const lines: string[] = [];
  lines.push('Foes Royale performance bench');
  lines.push(`  backend      ${result.backend.label}`);
  lines.push(`               renderer: ${result.backend.renderer || 'n/a'}`);
  if (result.backend.vendor) lines.push(`               vendor:   ${result.backend.vendor}`);
  lines.push(`               verified via ${result.backend.source}, Chromium ${result.backend.browserVersion}${result.backend.fallbackFromHardware ? ', hardware fallback' : ''}`);
  lines.push(`  environment  ${result.environment.viewport.width}x${result.environment.viewport.height} @ dpr ${result.environment.dpr}, cap pinned ${f(result.environment.pinnedDprCap, 2)}, ${result.environment.servedFromDist ? 'dist/client' : 'external URL'}${result.environment.built ? ', rebuilt' : ''}${result.environment.distStale ? ', DIST STALE' : ''}`);
  const sc = result.scene;
  const counts = sc.counts;
  if (counts) {
    lines.push(`  scene        ${sc.id}@${sc.version} seed=${sc.seed} actors=${counts.actors} loot=${counts.loot} vehicles=${counts.vehicles} particles=${counts.particles} bullets=${counts.bullets} snaps=${counts.snaps} ownHp=${f(counts.ownHp, 0)} phase=${f(counts.matchPhase, 0)}`);
    lines.push(`  canvas       ${counts.canvasWidth}x${counts.canvasHeight} backing (dpr ${f(counts.dpr, 2)} cap ${f(counts.dprCap, 2)})`);
  }
  const tel = result.telemetry;
  lines.push(`  telemetry    ${tel.source}${tel.snapshot ? ` (${tel.snapshot.totalRecorded} recorded frames, ring ${tel.snapshot.count})` : ''}`);
  const n = result.native;
  lines.push(`  native rAF (${n.durationMs} ms, n=${n.frameMs.n})`);
  lines.push(`    frame ms   ${frameCols(n.frameMs)}`);
  lines.push(`    update ms  ${statCols(n.updateMs)}`);
  lines.push(`    render ms  ${statCols(n.renderMs)}`);
  lines.push(`    work ms    ${workCols(n.workMs)}`);
  lines.push(`    longtasks  ${n.longtasks.count} (max ${f(n.longtasks.maxMs, 1)} ms)`);
  lines.push(`    loaf       ${n.loaf.count} (max ${f(n.loaf.maxMs, 1)} ms, withRender ${n.loaf.withRender})`);
  const p = result.paced144;
  lines.push(`  paced 144Hz work budget (${p.steps} steps x ${f(p.frameStepMs, 3)} ms/rAF${p.patchedClock ? ', synthetic clock' : ', real clock'})`);
  lines.push(`    work ms    ${workCols(p.workMs)}`);
  lines.push(`    update ms  ${statCols(p.updateMs)}`);
  lines.push(`    render ms  ${statCols(p.renderMs)}`);
  lines.push(`    rAF gap p50 ${f(p.rafGapP50Ms, 2)} ms  flush ${f(p.flushMs, 1)} ms  pixelSample ${p.pixelSum}`);
  if (result.trace) {
    lines.push(`  trace        ${result.trace.path} (${result.trace.eventCount} events, ${result.trace.sizeBytes} bytes)`);
    for (const top of result.trace.top.slice(0, 5)) {
      lines.push(`               ${top.name}: ${top.totalMs} ms / ${top.count} (${top.meanMs} ms avg)`);
    }
    if (result.trace.error) lines.push(`               error: ${result.trace.error}`);
  }
  lines.push(`  logs         ${result.logs.length === 0 ? 'none' : `${result.logs.length} message(s)`}`);
  for (const log of result.logs.slice(0, 8)) lines.push(`               ${log}`);
  console.log(lines.join('\n'));
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { printHelp(); return; }

  let server: { url: string; stop: () => void } | null = null;
  let perfBrowser: PerfBrowser | null = null;
  let activeTrace: ActiveTrace | null = null;
  let traceError = '';

  try {
    let built = false;
    let distStale = false;
    if (!opts.url) {
      const distIndex = path.join(CLIENT_DIR, 'index.html');
      if (opts.build || !fs.existsSync(distIndex)) {
        runBuild();
        built = true;
      } else {
        distStale = distIsStale();
      }
      server = serveClientDir(CLIENT_DIR);
    }
    const baseUrl = opts.url ?? server!.url;
    const pageUrl = new URL(baseUrl);
    if (!pageUrl.pathname.endsWith('/')) pageUrl.pathname += '/';
    if (!pageUrl.searchParams.has('room')) pageUrl.searchParams.set('room', 'bench');
    pageUrl.searchParams.set('perf', '1');

    const sceneBundle = await bundleToScript(SCENE_ENTRY);
    const perfBundle = await bundleToScript(PERF_ENTRY);

    perfBrowser = await launchPerfBrowser({
      software: opts.software,
      headless: !opts.headed,
      requireHardware: opts.requireHardware,
    });
    const browser = perfBrowser.browser;
    const context = await browser.newContext({
      viewport: opts.viewport,
      deviceScaleFactor: opts.dpr,
    });
    const page = await context.newPage();
    const logs: string[] = [];
    page.on('pageerror', (err) => logs.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error' || msg.type() === 'warning') logs.push(`console.${msg.type()}: ${msg.text()}`);
    });

    await page.addInitScript(pageHook);
    await page.goto(pageUrl.toString(), { waitUntil: 'domcontentloaded', timeout: 30_000 });
    await page.waitForFunction(
      () => !!(window as unknown as { __foes?: unknown }).__foes,
      undefined,
      { timeout: 15_000 },
    );

    const hadOwnPerf = await page.evaluate(
      () => !!(window as unknown as { __foesPerf?: unknown }).__foesPerf,
    );
    if (!hadOwnPerf) {
      await page.addScriptTag({ content: perfBundle });
      await page.evaluate(() => {
        const W = window as unknown as {
          __foesPerf?: { enable?: () => void; reset?: () => void };
          __perfBench?: { feedPerf?: boolean };
        };
        W.__foesPerf?.enable?.();
        W.__foesPerf?.reset?.();
        if (W.__perfBench) W.__perfBench.feedPerf = true;
      });
    } else {
      await page.evaluate(() => {
        const W = window as unknown as { __foesPerf?: { reset?: () => void; enable?: () => void } };
        W.__foesPerf?.enable?.();
        W.__foesPerf?.reset?.();
      });
    }

    await page.addScriptTag({ content: sceneBundle });
    await page.evaluate((seed) => {
      const W = window as unknown as {
        __foes: unknown;
        __foesScene?: { createScene?: (game: unknown, options?: Record<string, unknown>) => any; version?: number };
        __perfScene?: any;
      };
      const api = W.__foesScene;
      if (!api || typeof api.createScene !== 'function') throw new Error('scene bundle did not install __foesScene');
      const scene = api.createScene(W.__foes, { seed, version: api.version });
      W.__perfScene = scene;
      scene.start();
    }, opts.seed);
    // Pin renderer resolution for this cell so runs are comparable.
    const pin = await page.evaluate((cap) => {
      const W = window as unknown as {
        __foes?: { renderer?: { dprCap?: number; setDprCap?: (cap: number) => void } };
      };
      const r = W.__foes?.renderer;
      const targetCap = typeof cap === 'number' && Number.isFinite(cap)
        ? cap
        : (typeof r?.dprCap === 'number' ? r.dprCap : 1.5);
      if (r) {
        try {
          if (typeof r.setDprCap === 'function') r.setDprCap(targetCap);
          else if (typeof r.dprCap === 'number') r.dprCap = targetCap;
        } catch { /* ignore */ }
      }
      return { pinnedDprCap: typeof r?.dprCap === 'number' ? r.dprCap : targetCap };
    }, opts.dprCap ?? null);
    await page.waitForFunction(() => {
      const W = window as unknown as { __perfScene?: { counts?: () => { actors: number; snaps: number; ownState: number | null } } };
      const c = W.__perfScene?.counts?.();
      return !!c && c.actors >= 15 && c.snaps >= 2 && c.ownState === 2;
    }, undefined, { timeout: 10_000 });
    await page.waitForTimeout(opts.warmupMs);

    if (opts.trace) {
      try {
        activeTrace = await beginTrace(page);
      } catch (err) {
        traceError = err instanceof Error ? err.message : String(err);
      }
    }
    await page.evaluate(() => {
      const W = window as unknown as { __perfBench: { startNative: () => void } };
      W.__perfBench.startNative();
    });
    await page.waitForTimeout(opts.durationMs);
    const rawNative = await page.evaluate(() => {
      const W = window as unknown as { __perfBench: { stopNative: () => NativeRaw } };
      return W.__perfBench.stopNative();
    }) as NativeRaw;

    let trace: TraceSummary | null = null;
    if (activeTrace) {
      try {
        const text = await finishTrace(activeTrace);
        activeTrace = null;
        if (text) {
          const tracePath = opts.traceOut ?? path.join(TRACE_DIR, `foes-perf-trace-${Date.now()}.json`);
          fs.mkdirSync(path.dirname(tracePath), { recursive: true });
          fs.writeFileSync(tracePath, text);
          const summary = summarizeTraceJson(text);
          trace = {
            path: tracePath,
            sizeBytes: Buffer.byteLength(text),
            eventCount: summary.eventCount,
            top: summary.top,
            rendererFrames: summary.rendererFrames,
            gpuTaskTotalMs: summary.gpuTaskTotalMs,
          };
        }
      } catch (err) {
        traceError = err instanceof Error ? err.message : String(err);
        activeTrace = null;
      }
    }

    const sceneState = await page.evaluate(() => {
      const W = window as unknown as {
        __foes?: Record<string, any>;
        __perfScene?: { counts?: () => SceneCounts; info?: () => SceneInfo };
        __foesPerf?: { snapshot?: () => PerfMetricsSnapshot };
      };
      const g = W.__foes;
      const scene = W.__perfScene;
      const renderer = g?.renderer;
      let perfSnapshot: PerfMetricsSnapshot | null = null;
      try {
        perfSnapshot = W.__foesPerf && typeof W.__foesPerf.snapshot === 'function'
          ? W.__foesPerf.snapshot()
          : null;
      } catch { /* ignore */ }
      return {
        counts: scene && typeof scene.counts === 'function' ? scene.counts() : null,
        info: scene && typeof scene.info === 'function' ? scene.info() : null,
        renderer: renderer ? {
          canvasW: renderer.canvas?.width ?? null,
          canvasH: renderer.canvas?.height ?? null,
          w: renderer.w ?? null,
          h: renderer.h ?? null,
          dpr: renderer.dpr ?? null,
          dprCap: renderer.dprCap ?? null,
        } : null,
        owns: g?.own ? { state: g.own.state, hp: g.own.hp, matchPhase: g.own.matchPhase } : null,
        perfSnapshot,
      };
    }) as SceneSnapshotState;

    const pacedRaw = await page.evaluate(async ({ steps, frameMs }) => {
      const W = window as unknown as {
        __foes?: any;
        __perfBench: {
          active: boolean; manual: boolean;
          origUpdate: ((now: number) => void) | null;
          origRender: ((now: number) => void) | null;
        };
        __perfScene?: { stop?: () => void; advance?: (dt: number) => number; info?: () => unknown };
        __foesPerf?: { reset?: () => void };
      };
      const B = W.__perfBench;
      const scene = W.__perfScene;
      B.active = false;
      B.manual = true;
      scene?.stop?.();
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
      const update = B.origUpdate;
      const render = B.origRender;
      if (!update || !render) {
        B.manual = false;
        throw new Error('bench hook: missing captured update/render');
      }
      const raf = window.requestAnimationFrame.bind(window);
      const realNow = performance.now.bind(performance);
      const realStart = realNow();
      let simT = realStart;
      const perfObj = performance as unknown as { now: () => number };
      const hadOwnNow = Object.prototype.hasOwnProperty.call(performance, 'now');
      const previousNow = perfObj.now;
      let patched = false;
      try {
        Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: () => simT });
        patched = true;
      } catch { /* real clock fallback */ }
      const updates: number[] = [];
      const renders: number[] = [];
      const work: number[] = [];
      const rafGaps: number[] = [];
      let flushMs = 0;
      let pixelSum = -1;
      try {
        W.__foesPerf?.reset?.();
        await new Promise<void>((resolve) => {
          let i = 0;
          let lastRaf = 0;
          const step = (ts: number): void => {
            if (lastRaf > 0) rafGaps.push(ts - lastRaf);
            lastRaf = ts;
            simT += frameMs;
            scene?.advance?.(frameMs);
            const t0 = realNow();
            update(simT);
            const t1 = realNow();
            render(simT);
            const t2 = realNow();
            updates.push(t1 - t0);
            renders.push(t2 - t1);
            work.push(t2 - t0);
            if (++i >= steps) { resolve(); return; }
            raf(step);
          };
          raf(step);
        });
        const canvas = W.__foes?.renderer?.canvas;
        const f0 = realNow();
        if (canvas && typeof canvas.getContext === 'function') {
          const ctx = canvas.getContext('2d');
          if (ctx && typeof ctx.getImageData === 'function') {
            try {
              const px = ctx.getImageData(0, 0, 1, 1) as { data: ArrayLike<number> };
              pixelSum = 0;
              for (let i = 0; i < px.data.length; i++) pixelSum += px.data[i] ?? 0;
            } catch { /* ignore */ }
          }
        }
        flushMs = realNow() - f0;
      } finally {
        if (patched) {
          try {
            if (hadOwnNow) {
              Object.defineProperty(performance, 'now', { configurable: true, writable: true, value: previousNow });
            } else {
              delete (performance as unknown as { now?: () => number }).now;
            }
          } catch {
            try { perfObj.now = previousNow; } catch { /* ignore */ }
          }
        }
        B.manual = false;
        B.active = false;
      }
      return {
        steps,
        frameStepMs: frameMs,
        updates,
        renders,
        work,
        rafGaps,
        flushMs,
        pixelSum,
        patchedClock: patched,
        sceneInfo: scene && typeof scene.info === 'function' ? scene.info() : null,
      };
    }, { steps: opts.steps, frameMs: PACE_FRAME_MS }) as PacedRaw;

    const pageLogs = logs.slice();
    if (trace && traceError) trace.error = traceError;

    // Build summaries.
    const nativeWorkVals: number[] = [];
    const pairCount = Math.min(rawNative.updateMs.length, rawNative.renderMs.length);
    for (let i = 0; i < pairCount; i++) {
      nativeWorkVals.push(rawNative.updateMs[i]! + rawNative.renderMs[i]!);
    }
    const longtaskDurations = rawNative.longtasks.map((entry) => entry.duration);
    const loafEntries = rawNative.loafs.map((entry) => ({
      duration: Number(entry.duration) || 0,
      renderStart: Number(entry.renderStart) || 0,
      styleAndLayoutStart: Number(entry.styleAndLayoutStart) || 0,
      scripts: Array.isArray(entry.scripts) ? entry.scripts as Array<Record<string, unknown>> : [],
    }));
    const native: NativeSummary = {
      durationMs: opts.durationMs,
      frameMs: roundFrameSummary(summarizeFrames(rawNative.frameDeltas)),
      updateMs: roundStats(summarize(rawNative.updateMs)),
      renderMs: roundStats(summarize(rawNative.renderMs)),
      workMs: roundWorkSummary(summarizeWork(nativeWorkVals)),
      longtasks: {
        count: longtaskDurations.length,
        totalMs: round(longtaskDurations.reduce((a, b) => a + b, 0), 2),
        maxMs: round(longtaskDurations.length ? Math.max(...longtaskDurations) : 0, 2),
      },
      loaf: {
        count: loafEntries.length,
        maxMs: round(loafEntries.length ? Math.max(...loafEntries.map((e) => e.duration)) : 0, 2),
        withRender: loafEntries.filter((e) => e.renderStart > 0).length,
        withStyleLayout: loafEntries.filter((e) => e.styleAndLayoutStart > 0).length,
        top: loafEntries
          .toSorted((a, b) => b.duration - a.duration)
          .slice(0, 3)
          .map((e) => ({
            durationMs: round(e.duration, 2),
            renderStartMs: round(e.renderStart, 2),
            scripts: e.scripts.slice(0, 6).map((s) => ({
              name: String(s.name ?? ''),
              invoker: String(s.invoker ?? ''),
              durationMs: round(Number(s.duration) || 0, 2),
            })),
          })),
      },
    };

    const pacedWork = roundWorkSummary(summarizeWork(pacedRaw.work, PACE_FRAME_MS));
    const paced144: PacedSummary = {
      steps: pacedRaw.steps,
      frameStepMs: round(pacedRaw.frameStepMs, 4),
      workMs: pacedWork,
      updateMs: roundStats(summarize(pacedRaw.updates)),
      renderMs: roundStats(summarize(pacedRaw.renders)),
      over6_944: pacedWork.overBudget,
      over6_944Pct: pacedWork.overBudgetPct,
      over10: pacedWork.over10,
      over10Pct: pacedWork.over10Pct,
      rafGapP50Ms: round(summarize(pacedRaw.rafGaps).p50, 2),
      flushMs: round(pacedRaw.flushMs, 2),
      pixelSum: pacedRaw.pixelSum,
      patchedClock: pacedRaw.patchedClock,
    };

    const perfSnapshot = sceneState.perfSnapshot;
    const telemetrySnapshot = perfSnapshot && perfSnapshot.totalRecorded > 0 ? perfSnapshot : null;
    const telemetrySource: 'app' | 'injected' | 'hook-only' = telemetrySnapshot
      ? (hadOwnPerf ? 'app' : 'injected')
      : 'hook-only';

    const sceneInfo = sceneState.info;
    const result: BenchResult = {
      tool: 'foes-perf-bench',
      version: 1,
      timestamp: new Date().toISOString(),
      backend: perfBrowser.backend,
      environment: {
        url: `${pageUrl.origin}${pageUrl.pathname}`,
        servedFromDist: !opts.url,
        built,
        distStale,
        viewport: opts.viewport,
        dpr: opts.dpr,
        pinnedDprCap: pin.pinnedDprCap,
      },
      scene: {
        id: sceneInfo?.id ?? 'unknown',
        version: sceneInfo?.version ?? 0,
        seed: opts.seed,
        counts: sceneState.counts,
        info: sceneInfo,
        renderer: sceneState.renderer,
        owns: sceneState.owns,
      },
      native,
      paced144,
      telemetry: { source: telemetrySource, snapshot: telemetrySnapshot },
      trace,
      logs: pageLogs,
    };

    if (opts.out) {
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(opts.out, `${JSON.stringify(result, null, 2)}\n`);
    }
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    else printTable(result);
    if (distStale && !opts.json) {
      console.error('bench: dist/client looks stale relative to src/; rerun with --build for fresh numbers');
    }
    if (pageLogs.some((line) => line.startsWith('pageerror:'))) {
      throw new Error(`page errors during bench:\n${pageLogs.join('\n')}`);
    }
  } finally {
    if (activeTrace) {
      try {
        const text = await finishTrace(activeTrace);
        if (text) {
          const tracePath = opts.traceOut ?? path.join(TRACE_DIR, `foes-perf-trace-failure-${Date.now()}.json`);
          fs.mkdirSync(path.dirname(tracePath), { recursive: true });
          fs.writeFileSync(tracePath, text);
          const summary = summarizeTraceJson(text);
          console.error(`bench: failure trace saved to ${tracePath} (${summary.eventCount} events)`);
          for (const top of summary.top.slice(0, 5)) {
            console.error(`  ${top.name}: ${top.totalMs} ms / ${top.count} (${top.meanMs} ms avg)`);
          }
        }
      } catch { /* ignore */ }
    }
    if (perfBrowser) await perfBrowser.close();
    if (server) server.stop();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack ?? err.message : String(err));
  process.exitCode = 1;
});
