// On-demand frame profiler for the "profile" button: records concrete per-frame timings while
// active and serialises a clipboard-ready JSON report (summary + rows) when stopped.

import { summarize, summarizeFrames, summarizeWork } from './perf';

export const PROFILE_COLUMNS = [
  'tMs', 'dtMs', 'updateMs', 'renderMs', 'backingW', 'backingH', 'dpr', 'actors', 'loot', 'vehicles', 'particles',
] as const;

const COL = PROFILE_COLUMNS.length;
const DEFAULT_MAX_FRAMES = 120_000; // ~14 minutes at 144 fps

export interface ProfileExport {
  text: string;
  frames: number;
  droppedFrames: number;
  durationMs: number;
  bytes: number;
}

export interface SessionProfilerOptions {
  maxFrames?: number;
  /** Injectable clock for deterministic tests; defaults to performance.now. */
  now?: () => number;
  /** Injectable ISO timestamp for deterministic tests. */
  date?: () => string;
}

export class SessionProfiler {
  active = false;
  private readonly maxFrames: number;
  private readonly clock: () => number;
  private readonly date: () => string;
  private startAt = 0;
  private lastNow = Number.NaN;
  private startedIso = '';
  private frameCount = 0;
  private droppedFrames = 0;
  private rows: number[] = [];

  constructor(options: SessionProfilerOptions = {}) {
    this.maxFrames = Math.max(1, Math.floor(options.maxFrames ?? DEFAULT_MAX_FRAMES));
    this.clock = options.now ?? (() => performance.now());
    this.date = options.date ?? (() => new Date().toISOString());
  }

  get frames(): number {
    return this.frameCount;
  }

  get dropped(): number {
    return this.droppedFrames;
  }

  start(now = this.clock()): void {
    this.active = true;
    this.startAt = now;
    this.lastNow = Number.NaN;
    this.startedIso = this.date();
    this.frameCount = 0;
    this.droppedFrames = 0;
    this.rows = [];
  }

  record(
    nowMs: number, updateMs: number, renderMs: number,
    backingW: number, backingH: number, dpr: number,
    actors = 0, loot = 0, vehicles = 0, particles = 0,
  ): void {
    if (!this.active) return;
    if (this.frameCount >= this.maxFrames) {
      this.droppedFrames++;
      return;
    }
    const dt = Number.isFinite(this.lastNow) ? Math.max(0, nowMs - this.lastNow) : 0;
    this.lastNow = nowMs;
    this.rows.push(
      nowMs - this.startAt, dt, updateMs, renderMs, backingW, backingH, dpr,
      actors, loot, vehicles, particles,
    );
    this.frameCount++;
  }

  stop(meta?: Record<string, unknown>): ProfileExport {
    this.active = false;
    const endedAt = this.clock();
    const endedIso = this.date();
    const n = this.frameCount;
    const rows = this.rows;
    const frames: number[] = [];
    const updates: number[] = [];
    const renders: number[] = [];
    const works: number[] = [];
    for (let i = 0; i < n; i++) {
      const base = i * COL;
      frames.push(rows[base + 1]!);
      const u = rows[base + 2]!;
      const r = rows[base + 3]!;
      updates.push(u);
      renders.push(r);
      works.push(u + r);
    }
    const env: Record<string, unknown> = {
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'unknown',
      hardwareConcurrency: typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined,
      devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : undefined,
      viewportW: typeof window !== 'undefined' ? window.innerWidth : undefined,
      viewportH: typeof window !== 'undefined' ? window.innerHeight : undefined,
      ...meta,
    };
    const report = {
      format: 'foes-royale-profile',
      version: 1,
      startedAt: this.startedIso,
      endedAt: endedIso,
      durationMs: Math.max(0, endedAt - this.startAt),
      frames: n,
      droppedFrames: this.droppedFrames,
      truncated: this.droppedFrames > 0,
      columns: PROFILE_COLUMNS,
      environment: env,
      summary: {
        frameMs: summarizeFrames(frames),
        updateMs: summarize(updates),
        renderMs: summarize(renders),
        workMs: summarizeWork(works),
      },
      rows,
    };
    const text = JSON.stringify(report);
    this.rows = [];
    return {
      text,
      frames: n,
      droppedFrames: this.droppedFrames,
      durationMs: report.durationMs,
      bytes: new Blob([text]).size,
    };
  }
}

/** Copy text using the async Clipboard API, falling back to a temporary textarea selection. */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* permission denied / insecure context: try the legacy path */ }
  if (typeof document === 'undefined') return false;
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    ta.style.top = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}
