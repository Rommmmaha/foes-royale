// Snapshot interpolation helpers: map the local clock onto the server's tick timeline so network
// jitter (early/late packet arrival) does not turn into teleporting remote actors.

export interface ClockSample {
  at: number; // local receive time (ms)
  off: number; // receive time - server tick time
  tick: number; // server tick (detects a restarted timeline)
}

export interface ClockOffset {
  samples: ClockSample[];
  offset: number; // current best estimate (ms)
}

export function createClockOffset(): ClockOffset {
  return { samples: [], offset: 0 };
}

/** Max change of the clock-offset estimate per snapshot (ms). Keeps the render clock smooth. */
const OFFSET_SLEW_MS = 2;

/**
 * Fold a freshly received snapshot into the clock-offset estimate. The minimum
 * (receive time - tick * tickMs) over a sliding window approximates the true one-way latency +
 * processing floor: early/queued packets give larger values (ignored), while the fastest packet
 * pins the target offset. The estimate slews toward that target by at most OFFSET_SLEW_MS per
 * snapshot, so individual early/late packets never jerk the render clock.
 */
export function updateClockOffset(
  tracker: ClockOffset, recvAt: number, serverTick: number, tickMs: number, windowMs = 2500,
): number {
  const last = tracker.samples[tracker.samples.length - 1];
  // A lower tick means the server timeline restarted (e.g. a hibernated room came back).
  // Old samples belong to the previous timeline and would pin the offset to a stale value.
  if (last && serverTick < last.tick) tracker.samples.length = 0;
  tracker.samples.push({ at: recvAt, off: recvAt - serverTick * tickMs, tick: serverTick });
  while (tracker.samples.length > 1 && recvAt - tracker.samples[0].at > windowMs) tracker.samples.shift();
  let min = Infinity;
  for (let i = 0; i < tracker.samples.length; i++) {
    const off = tracker.samples[i].off;
    if (off < min) min = off;
  }
  if (!Number.isFinite(min)) return tracker.offset;
  const diff = min - tracker.offset;
  if (tracker.samples.length <= 3 || Math.abs(diff) > 250) {
    // Seed from the fastest of the first few packets (or a huge discontinuity) instead of
    // locking onto one delayed packet right after a restore/stall.
    tracker.offset = min;
  } else {
    // Min improving (genuine lower latency) converges quickly; increasing latency only slews
    // slowly so the render clock stays smooth.
    const step = diff < 0 ? 10 : OFFSET_SLEW_MS;
    tracker.offset += Math.max(-step, Math.min(step, diff));
  }
  return tracker.offset;
}

/**
 * Adaptive interpolation delay: 1.5 ticks (75 ms) baseline plus up to 25 ms extra when recent
 * arrival spread shows substantial jitter. Uses only the last 750 ms so a single spike does not
 * keep remote latency elevated after the link recovers.
 */
export function adaptiveInterpDelay(samples: readonly ClockSample[], tickMs: number): number {
  const base = tickMs * 1.5;
  const max = base + 25;
  if (samples.length < 2) return base;
  const latestAt = samples[samples.length - 1]!.at;
  const since = latestAt - 750;
  let min = Infinity;
  let maxOff = -Infinity;
  let n = 0;
  for (let i = samples.length - 1; i >= 0; i--) {
    const s = samples[i]!;
    if (s.at < since) break;
    n++;
    if (s.off < min) min = s.off;
    if (s.off > maxOff) maxOff = s.off;
  }
  if (n < 2) return base;
  const spread = maxOff - min;
  const extra = Math.max(0, Math.min(25, (spread - 15) * 0.5));
  return Math.min(max, base + extra);
}

export function resetClockOffset(tracker: ClockOffset): void {
  tracker.samples.length = 0;
  tracker.offset = 0;
}

export interface FramePick {
  a: number; // index of the older snapshot
  b: number; // index of the newer snapshot
  alpha: number; // 0..1 normally, up to 1 + maxExtrapTicks when starved
}

/**
 * Pick the two snapshots surrounding `renderTick` on the server tick timeline.
 * `snaps` must be ordered by ascending tick. When the render clock runs past the newest
 * snapshot, extrapolate linearly from the last pair for at most `maxExtrapTicks` ticks.
 */
export function pickInterpFrame(
  snaps: readonly { tick: number }[], renderTick: number, maxExtrapTicks = 2, out?: FramePick,
): FramePick {
  const n = snaps.length;
  const res = out ?? { a: -1, b: -1, alpha: 0 };
  if (n === 0) { res.a = -1; res.b = -1; res.alpha = 0; return res; }
  if (n === 1) { res.a = 0; res.b = 0; res.alpha = 0; return res; }
  let ai = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (snaps[i].tick <= renderTick) { ai = i; break; }
  }
  if (ai < 0) { res.a = 0; res.b = 0; res.alpha = 0; return res; } // render clock is before the first snapshot
  if (ai >= n - 1) {
    const a = n - 2;
    const b = n - 1;
    const span = snaps[b].tick - snaps[a].tick;
    res.a = a; res.b = b;
    if (span <= 0) { res.alpha = 1; return res; }
    const extra = Math.max(0, Math.min(maxExtrapTicks, renderTick - snaps[b].tick));
    res.alpha = 1 + extra / span;
    return res;
  }
  const a = ai;
  const b = ai + 1;
  const span = snaps[b].tick - snaps[a].tick;
  res.a = a; res.b = b;
  if (span <= 0) { res.alpha = 1; return res; }
  const alpha = (renderTick - snaps[a].tick) / span;
  res.alpha = Math.max(0, Math.min(1, alpha));
  return res;
}

/**
 * Server tick at which an event received at `recvAt` was emitted: `clockOffset` is the
 * clock-offset estimate from updateClockOffset, so `recvAt - clockOffset` sits on the server
 * tick timeline; rounding absorbs network jitter around the window minimum.
 */
export function eventTickAt(recvAt: number, clockOffset: number, tickMs: number): number {
  return Math.round((recvAt - clockOffset) / tickMs);
}

/**
 * Render-timeline time (ms) at which a bullet that was at (x, y) at `t0` reaches the
 * authoritative impact/expiry point (ix, iy); clamped to (t0, dieAt].
 */
export function bulletReachTime(
  t0: number, x: number, y: number, speed: number, ix: number, iy: number, dieAt: number,
): number {
  const dist = Math.hypot(ix - x, iy - y);
  const t = speed > 0 ? t0 + (dist / speed) * 1000 : dieAt;
  if (!Number.isFinite(t)) return dieAt;
  return Math.max(t0 + 0.001, Math.min(dieAt, t));
}
