// Self-checks for the client perf telemetry (pure stats + ring buffer; no browser needed).
import { describe, expect, test } from 'bun:test';
import { PerfTelemetry, installPerf, perfRequested, summarize, summarizeFrames, summarizeWork } from '../../src/client/perf';

describe('perf telemetry', () => {
  test('summaries use nearest-rank percentiles and work budget counts', () => {
    const s = summarize([40, 10, 30, 20]);
    expect(s.n).toBe(4);
    expect(s.mean).toBe(25);
    expect(s.p50).toBe(20);
    expect(s.p95).toBe(40);
    expect(s.p99).toBe(40);
    expect(s.p999).toBe(40);
    expect(s.max).toBe(40);
    const w = summarizeWork([2, 8, 12, 4], 6.944);
    expect(w.overBudget).toBe(2);
    expect(w.over10).toBe(1);
    expect(w.overBudgetPct).toBe(50);
    expect(w.over10Pct).toBe(25);
    expect(summarizeWork([], 6.944).overBudgetPct).toBe(0);
    expect(summarize([]).p50).toBe(0);
  });

  test('0.1% low appears only once enough frames are present', () => {
    const small = summarizeFrames(Array.from({ length: 99 }, (_, i) => 10 + i), 100);
    expect(small.n).toBe(99);
    expect(small.fpsLow01).toBeNull();
    expect(small.low01Frames).toBe(0);
    const big = summarizeFrames(Array.from({ length: 100 }, (_, i) => 10 + i), 100);
    expect(big.fpsMean).toBeCloseTo(1000 / big.mean, 10);
    expect(big.low01Frames).toBe(1);
    expect(big.fpsLow01).toBeCloseTo(1000 / 109, 10);
    expect(big.over16_7).toBe(93);
    expect(big.over33_3).toBe(76);
    expect(big.worstMs).toBe(109);
  });

  test('ring buffer wraps, ignores disabled records, and snapshots coverage/last fields', () => {
    const t = new PerfTelemetry({ capacity: 4, budgetMs: 6.944 });
    t.record(0, 1, 1, 100, 100, 1, 1, 2, 3, 4);
    expect(t.snapshot().count).toBe(0);
    expect(t.snapshot().totalRecorded).toBe(0);
    t.enable();
    t.reset();
    const times = [100, 110, 130, 150, 180, 200];
    const upgrades = [1, 2, 3, 4, 8, 2];
    for (let i = 0; i < times.length; i++) {
      t.record(times[i]!, upgrades[i]!, 2, 1920, 1080, 1.5, 15, 17, 3, 25 + i);
    }
    const snap = t.snapshot();
    expect(snap.count).toBe(4);
    expect(snap.totalRecorded).toBe(6);
    // Ring holds the last 4 frames: deltas 20, 20, 30, 20 (first stored delta dropped).
    expect(snap.frameMs.n).toBe(4);
    expect(snap.frameMs.p50).toBe(20);
    expect(snap.frameMs.max).toBe(30);
    expect(snap.frameMs.fpsMean).toBeCloseTo(1000 / 22.5, 10);
    expect(snap.updateMs.n).toBe(4);
    expect(snap.updateMs.mean).toBeCloseTo((3 + 4 + 8 + 2) / 4, 10);
    expect(snap.renderMs.mean).toBe(2);
    expect(snap.workMs.overBudget).toBe(1); // 8 + 2 = 10 > 6.944
    expect(snap.workMs.over10).toBe(0);
    expect(snap.coverage.totalRecorded).toBe(6);
    expect(snap.coverage.frameSamples).toBe(5);
    expect(snap.coverage.window.countSamples).toBe(4);
    expect(snap.last.backingW).toBe(1920);
    expect(snap.last.backingH).toBe(1080);
    expect(snap.last.dpr).toBe(1.5);
    expect(snap.last.actors).toBe(15);
    expect(snap.last.loot).toBe(17);
    expect(snap.last.vehicles).toBe(3);
    expect(snap.last.particles).toBe(30);
    t.reset();
    const empty = t.snapshot();
    expect(empty.count).toBe(0);
    expect(empty.last.actors).toBeNull();
    expect(empty.frameMs.fpsLow01).toBeNull();
  });

  test('unknown optional counts are reported as null and not counted as coverage', () => {
    const t = new PerfTelemetry({ capacity: 2 });
    t.enable();
    t.record(10, 1, 1, 800, 600, 1);
    t.record(20, 1, 1, 800, 600, 1, 15, 17, 3, 4);
    const snap = t.snapshot();
    expect(snap.coverage.countSamples).toBe(1);
    expect(snap.coverage.window.countSamples).toBe(1);
    expect(snap.last.actors).toBe(15);
    expect(snap.last.particles).toBe(4);
  });

  test('?perf=1 parsing and host install', () => {
    expect(perfRequested('?room=bench&perf=1')).toBe(true);
    expect(perfRequested('perf=1')).toBe(true);
    expect(perfRequested('?perf=0&perf=1')).toBe(true);
    expect(perfRequested('?perf=10')).toBe(false);
    expect(perfRequested('?room=x')).toBe(false);
    expect(perfRequested('')).toBe(false);
    const t = new PerfTelemetry({ capacity: 2 });
    const host: { __foesPerf?: PerfTelemetry; location?: { search?: string } } = { location: { search: '?perf=1' } };
    installPerf(host, t);
    expect(host.__foesPerf).toBe(t);
    expect(t.enabled).toBe(true);
    const off = new PerfTelemetry({ capacity: 2 });
    const host2: { __foesPerf?: PerfTelemetry; location?: { search?: string } } = { location: { search: '' } };
    installPerf(host2, off);
    expect(off.enabled).toBe(false);
  });
});
