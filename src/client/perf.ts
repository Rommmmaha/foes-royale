// Client frame-loop telemetry. Disabled record() is one branch; enabled record() writes
// primitives into preallocated typed-array ring buffers with no per-frame allocations.
// snapshot()/reset() allocate on demand. Safe to import in Bun/headless (no window at load).
//
// Enable with ?perf=1 (auto-installed on window.__foesPerf when imported in a browser) or
// perf.setEnabled(true). Record path:
//   perf.record(now, updateMs, renderMs, backingW, backingH, dpr, actors, loot, vehicles, particles)
// Counts are optional (-1 = not sampled). snapshot() reports p50/p95/p99/p999 (=p99.9), worst,
// mean FPS, 0.1%-low estimate once enough frames exist, update/render/work summaries, and coverage.

export const PERF_VERSION = 1;
export const DEFAULT_CAPACITY = 600;
/** Below this many frame intervals the 0.1% low is withheld (it would just be one worst frame). */
export const LOW01_MIN_FRAMES = 100;
export const DEFAULT_BUDGET_MS = 1000 / 144;

export interface StatSummary {
  n: number;
  mean: number;
  p50: number;
  p95: number;
  p99: number;
  p999: number; // p99.9
  max: number;
}

export interface FrameSummary extends StatSummary {
  worstMs: number;
  fpsMean: number;
  fpsLow01: number | null;
  low01Frames: number; // number of slowest intervals averaged (0 when withheld)
  over16_7: number;
  over33_3: number;
}

export interface WorkSummary extends StatSummary {
  budgetMs: number;
  overBudget: number;
  overBudgetPct: number;
  over10: number;
  over10Pct: number;
}

export interface PerfCoverage {
  samplesStored: number;
  totalRecorded: number;
  frameSamples: number;
  updateSamples: number;
  renderSamples: number;
  countSamples: number;
  window: {
    frameSamples: number;
    updateSamples: number;
    renderSamples: number;
    countSamples: number;
  };
}

export interface PerfLastFrame {
  nowMs: number | null;
  updateMs: number | null;
  renderMs: number | null;
  backingW: number | null;
  backingH: number | null;
  dpr: number | null;
  actors: number | null;
  loot: number | null;
  vehicles: number | null;
  particles: number | null;
}

export interface PerfMetricsSnapshot {
  version: number;
  enabled: boolean;
  capacity: number;
  budgetMs: number;
  count: number;
  totalRecorded: number;
  windowMs: number;
  frameMs: FrameSummary;
  updateMs: StatSummary;
  renderMs: StatSummary;
  workMs: WorkSummary;
  coverage: PerfCoverage;
  last: PerfLastFrame;
}

function emptyStats(): StatSummary {
  return { n: 0, mean: 0, p50: 0, p95: 0, p99: 0, p999: 0, max: 0 };
}

/** Nearest-rank percentiles over a copy; input is never mutated or reordered. */
export function summarize(values: readonly number[]): StatSummary {
  const n = values.length;
  if (n === 0) return emptyStats();
  const sorted = values.toSorted((a, b) => a - b);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += sorted[i]!;
  const q = (p: number): number => sorted[Math.min(n - 1, Math.max(0, Math.ceil(p * n) - 1))]!;
  return {
    n,
    mean: sum / n,
    p50: q(0.5),
    p95: q(0.95),
    p99: q(0.99),
    p999: q(0.999),
    max: sorted[n - 1]!,
  };
}

export function summarizeFrames(values: readonly number[], minLow01Frames = LOW01_MIN_FRAMES): FrameSummary {
  const base = summarize(values);
  const n = base.n;
  let fpsLow01: number | null = null;
  let low01Frames = 0;
  if (n >= minLow01Frames) {
    // 0.1% low estimate: mean of the slowest ceil(0.1% of n) intervals (at least one).
    low01Frames = Math.max(1, Math.ceil(n * 0.001));
    const sorted = values.toSorted((a, b) => a - b);
    let slowSum = 0;
    for (let i = n - low01Frames; i < n; i++) slowSum += sorted[i]!;
    const slowMean = slowSum / low01Frames;
    fpsLow01 = slowMean > 0 ? 1000 / slowMean : 0;
  }
  let over16 = 0;
  let over33 = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v > 1000 / 60) over16++;
    if (v > 1000 / 30) over33++;
  }
  return {
    ...base,
    worstMs: base.max,
    fpsMean: base.mean > 0 ? 1000 / base.mean : 0,
    fpsLow01,
    low01Frames,
    over16_7: over16,
    over33_3: over33,
  };
}

export function summarizeWork(values: readonly number[], budgetMs = DEFAULT_BUDGET_MS): WorkSummary {
  const base = summarize(values);
  let overBudget = 0;
  let over10 = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i]!;
    if (v > budgetMs) overBudget++;
    if (v > 10) over10++;
  }
  const n = base.n;
  return {
    ...base,
    budgetMs,
    overBudget,
    overBudgetPct: n > 0 ? (overBudget / n) * 100 : 0,
    over10,
    over10Pct: n > 0 ? (over10 / n) * 100 : 0,
  };
}

export interface PerfTelemetryOptions {
  capacity?: number;
  budgetMs?: number;
}

export class PerfTelemetry {
  readonly capacity: number;
  readonly budgetMs: number;
  enabled = false;

  private readonly frameMs: Float64Array;
  private readonly updateMs: Float64Array;
  private readonly renderMs: Float64Array;
  private readonly backingW: Float64Array;
  private readonly backingH: Float64Array;
  private readonly dpr: Float64Array;
  private readonly actors: Float64Array;
  private readonly loot: Float64Array;
  private readonly vehicles: Float64Array;
  private readonly particles: Float64Array;

  private head = 0;
  private count = 0;
  private totalRecorded = 0;
  private lastNow = Number.NaN;
  private totalFrames = 0;
  private totalUpdates = 0;
  private totalRenders = 0;
  private totalCounts = 0;

  constructor(options?: PerfTelemetryOptions) {
    const requested = options?.capacity ?? DEFAULT_CAPACITY;
    this.capacity = Math.max(1, Math.floor(requested));
    this.budgetMs = options?.budgetMs ?? DEFAULT_BUDGET_MS;
    const n = this.capacity;
    this.frameMs = new Float64Array(n);
    this.updateMs = new Float64Array(n);
    this.renderMs = new Float64Array(n);
    this.backingW = new Float64Array(n);
    this.backingH = new Float64Array(n);
    this.dpr = new Float64Array(n);
    this.actors = new Float64Array(n);
    this.loot = new Float64Array(n);
    this.vehicles = new Float64Array(n);
    this.particles = new Float64Array(n);
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
  }

  enable(): void {
    this.enabled = true;
  }

  disable(): void {
    this.enabled = false;
  }

  toggle(): boolean {
    this.enabled = !this.enabled;
    return this.enabled;
  }

  reset(): void {
    this.head = 0;
    this.count = 0;
    this.totalRecorded = 0;
    this.lastNow = Number.NaN;
    this.totalFrames = 0;
    this.totalUpdates = 0;
    this.totalRenders = 0;
    this.totalCounts = 0;
  }

  /**
   * Record one rendered frame. Counts default to -1 (unknown); pass real counts to cover
   * entity fields. Never allocates: all writes are into fixed typed arrays.
   */
  record(
    nowMs: number, updateMs: number, renderMs: number,
    backingW: number, backingH: number, dpr: number,
    actors = -1, loot = -1, vehicles = -1, particles = -1,
  ): void {
    if (!this.enabled) return;
    const idx = this.head;
    const prevNow = this.lastNow;
    let delta = Number.NaN;
    if (this.totalRecorded > 0 && Number.isFinite(nowMs) && Number.isFinite(prevNow)) {
      const d = nowMs - prevNow;
      if (d > 0) delta = d;
    }
    const upd = Number.isFinite(updateMs) && updateMs >= 0 ? updateMs : Number.NaN;
    const rnd = Number.isFinite(renderMs) && renderMs >= 0 ? renderMs : Number.NaN;
    const a = Number.isFinite(actors) && actors >= 0 ? actors : Number.NaN;
    const l = Number.isFinite(loot) && loot >= 0 ? loot : Number.NaN;
    const v = Number.isFinite(vehicles) && vehicles >= 0 ? vehicles : Number.NaN;
    const p = Number.isFinite(particles) && particles >= 0 ? particles : Number.NaN;

    this.frameMs[idx] = delta;
    this.updateMs[idx] = upd;
    this.renderMs[idx] = rnd;
    this.backingW[idx] = Number.isFinite(backingW) ? backingW : 0;
    this.backingH[idx] = Number.isFinite(backingH) ? backingH : 0;
    this.dpr[idx] = Number.isFinite(dpr) ? dpr : 0;
    this.actors[idx] = a;
    this.loot[idx] = l;
    this.vehicles[idx] = v;
    this.particles[idx] = p;

    if (Number.isFinite(delta)) this.totalFrames++;
    if (Number.isFinite(upd)) this.totalUpdates++;
    if (Number.isFinite(rnd)) this.totalRenders++;
    if (Number.isFinite(a) && Number.isFinite(l) && Number.isFinite(v) && Number.isFinite(p)) this.totalCounts++;
    this.totalRecorded++;
    if (Number.isFinite(nowMs)) this.lastNow = nowMs;
    this.head = idx + 1 === this.capacity ? 0 : idx + 1;
    if (this.count < this.capacity) this.count++;
  }

  snapshot(): PerfMetricsSnapshot {
    const samples = this.count;
    const start = (this.head - samples + this.capacity) % this.capacity;
    const frames: number[] = [];
    const updates: number[] = [];
    const renders: number[] = [];
    const works: number[] = [];
    let windowMs = 0;
    let windowCounts = 0;
    for (let k = 0; k < samples; k++) {
      const i = (start + k) % this.capacity;
      const f = this.frameMs[i]!;
      if (Number.isFinite(f) && f > 0) {
        frames.push(f);
        windowMs += f;
      }
      const u = this.updateMs[i]!;
      const r = this.renderMs[i]!;
      if (Number.isFinite(u)) updates.push(u);
      if (Number.isFinite(r)) renders.push(r);
      if (Number.isFinite(u) && Number.isFinite(r)) works.push(u + r);
      if (
        Number.isFinite(this.actors[i]!) && Number.isFinite(this.loot[i]!) &&
        Number.isFinite(this.vehicles[i]!) && Number.isFinite(this.particles[i]!)
      ) windowCounts++;
    }

    let last: PerfLastFrame = {
      nowMs: null, updateMs: null, renderMs: null,
      backingW: null, backingH: null, dpr: null,
      actors: null, loot: null, vehicles: null, particles: null,
    };
    if (samples > 0) {
      const idx = (this.head - 1 + this.capacity) % this.capacity;
      const num = (v: number): number | null => Number.isFinite(v) ? v : null;
      const count = (v: number): number | null => Number.isFinite(v) && v >= 0 ? v : null;
      last = {
        nowMs: Number.isFinite(this.lastNow) ? this.lastNow : null,
        updateMs: num(this.updateMs[idx]!),
        renderMs: num(this.renderMs[idx]!),
        backingW: num(this.backingW[idx]!),
        backingH: num(this.backingH[idx]!),
        dpr: num(this.dpr[idx]!),
        actors: count(this.actors[idx]!),
        loot: count(this.loot[idx]!),
        vehicles: count(this.vehicles[idx]!),
        particles: count(this.particles[idx]!),
      };
    }

    return {
      version: PERF_VERSION,
      enabled: this.enabled,
      capacity: this.capacity,
      budgetMs: this.budgetMs,
      count: samples,
      totalRecorded: this.totalRecorded,
      windowMs,
      frameMs: summarizeFrames(frames),
      updateMs: summarize(updates),
      renderMs: summarize(renders),
      workMs: summarizeWork(works, this.budgetMs),
      coverage: {
        samplesStored: samples,
        totalRecorded: this.totalRecorded,
        frameSamples: this.totalFrames,
        updateSamples: this.totalUpdates,
        renderSamples: this.totalRenders,
        countSamples: this.totalCounts,
        window: {
          frameSamples: frames.length,
          updateSamples: updates.length,
          renderSamples: renders.length,
          countSamples: windowCounts,
        },
      },
      last,
    };
  }
}

export const perf = new PerfTelemetry();

export interface PerfHostLike {
  __foesPerf?: PerfTelemetry;
  location?: { search?: string };
}

/** True for ?perf=1 (or &perf=1) in a query string; falls back to global location.search. */
export function perfRequested(search?: string): boolean {
  let q = search;
  if (q === undefined) {
    const loc = (globalThis as { location?: { search?: string } }).location;
    q = loc?.search ?? '';
  }
  if (!q) return false;
  if (q[0] === '?') q = q.slice(1);
  return /(?:^|&)perf=1(?:&|$)/.test(q);
}

/** Expose the telemetry on window.__foesPerf and enable it when the page has ?perf=1. */
export function installPerf(host?: PerfHostLike, telemetry: PerfTelemetry = perf): PerfTelemetry {
  let target = host;
  if (!target) {
    if (typeof window === 'undefined') return telemetry;
    target = window as unknown as PerfHostLike;
  }
  target.__foesPerf = telemetry;
  if (perfRequested(target.location?.search)) telemetry.enabled = true;
  return telemetry;
}

if (typeof window !== 'undefined') installPerf();
