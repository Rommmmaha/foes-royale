import { describe, expect, test } from 'bun:test';
import { PROFILE_COLUMNS, SessionProfiler } from '../src/client/profiler';

describe('SessionProfiler', () => {
  test('records while active and exports a clipboard-ready report on stop', () => {
    let now = 1000;
    const p = new SessionProfiler({ maxFrames: 3, now: () => now, date: () => '2026-01-01T00:00:00.000Z' });
    p.record(1000, 1, 2, 100, 100, 1, 1, 2, 3, 4); // ignored before start
    expect(p.frames).toBe(0);
    p.start();
    expect(p.active).toBe(true);
    p.record(1016, 0.1, 1.4, 2880, 1620, 2, 15, 18, 3, 100);
    now = 1032;
    p.record(1032, 0.2, 1.2, 2880, 1620, 2, 16, 17, 3, 80);
    now = 1048;
    p.record(1048, 0.1, 1.1, 2880, 1620, 2, 16, 17, 3, 70);
    now = 1064;
    p.record(1064, 0.1, 1.0, 2880, 1620, 2, 16, 17, 3, 60); // over maxFrames
    expect(p.frames).toBe(3);
    expect(p.dropped).toBe(1);
    now = 1100;
    const exp = p.stop({ room: 'test' });
    expect(p.active).toBe(false);
    p.record(1116, 1, 1, 0, 0, 1); // ignored after stop
    expect(exp.frames).toBe(3);
    expect(exp.droppedFrames).toBe(1);
    expect(exp.durationMs).toBe(100);
    expect(exp.bytes).toBeGreaterThan(0);
    const report = JSON.parse(exp.text) as {
      format: string; version: number; frames: number; droppedFrames: number; truncated: boolean;
      columns: string[]; rows: number[]; summary: { frameMs: { n: number } };
      environment: { room: string; devicePixelRatio?: number };
    };
    expect(report.format).toBe('foes-royale-profile');
    expect(report.version).toBe(1);
    expect(report.frames).toBe(3);
    expect(report.droppedFrames).toBe(1);
    expect(report.truncated).toBe(true);
    expect(report.columns).toEqual([...PROFILE_COLUMNS]);
    expect(report.rows.length).toBe(3 * PROFILE_COLUMNS.length);
    expect(report.rows.slice(0, 11)).toEqual([16, 0, 0.1, 1.4, 2880, 1620, 2, 15, 18, 3, 100]);
    expect(report.rows.slice(11, 22)).toEqual([32, 16, 0.2, 1.2, 2880, 1620, 2, 16, 17, 3, 80]);
    expect(report.summary.frameMs.n).toBe(3);
    expect(report.environment.room).toBe('test');
  });

  test('empty or short sessions export safely', () => {
    const p = new SessionProfiler({ now: () => 500, date: () => '2026-01-01T00:00:00.000Z' });
    p.start();
    const exp = p.stop();
    const report = JSON.parse(exp.text) as { frames: number; rows: number[]; summary: { frameMs: { n: number; fpsMean: number } } };
    expect(report.frames).toBe(0);
    expect(report.rows).toEqual([]);
    expect(report.summary.frameMs.n).toBe(0);
    expect(report.summary.frameMs.fpsMean).toBe(0);
  });
});
