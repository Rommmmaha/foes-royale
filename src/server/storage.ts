// Durable Object SQLite storage: schema migrations, career stats and the live-match checkpoint.

import type { Actor, CareerRow, CheckpointData } from './types';

export const CHECKPOINT_VERSION = 1;

export class ArenaStorage {
  readonly sql: SqlStorage;
  private room: string;
  private schemaReady = false;
  private logAt = 0;
  errors = 0;
  lastErrorAt = 0;
  failing = false;

  constructor(sql: SqlStorage, room: string) {
    this.sql = sql;
    this.room = room;
  }

  setRoom(room: string): void {
    this.room = room;
  }

  /**
   * SQLite schema migrations, tracked in a plain schema_meta table (Durable Object SQLite
   * rejects `PRAGMA user_version` with SQLITE_AUTH). Never edit a shipped block: append
   * `if (version < N) { ... }` and raise the stored version.
   * Throws if SQLite is unavailable; callers wrap storage access so /status and hello still work.
   */
  ensureSchema(): void {
    if (this.schemaReady) return;
    this.sql.exec('CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL)');
    const rows = this.sql.exec<{ value: number }>("SELECT value FROM schema_meta WHERE key = 'version'").toArray();
    const version = Number(rows[0]?.value) || 0;
    if (version < 1) {
      this.sql.exec(
        `CREATE TABLE IF NOT EXISTS career (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          kills INTEGER NOT NULL DEFAULT 0,
          deaths INTEGER NOT NULL DEFAULT 0,
          wins INTEGER NOT NULL DEFAULT 0,
          matches INTEGER NOT NULL DEFAULT 0,
          updated_at INTEGER NOT NULL DEFAULT 0
        )`,
      );
      this.sql.exec('CREATE INDEX IF NOT EXISTS idx_career_wins ON career(wins DESC, kills DESC)');
      this.sql.exec("INSERT INTO schema_meta (key, value) VALUES ('version', 1) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    }
    if (version < 2) {
      // Live-match continuity: one compact JSON checkpoint overwritten on a throttled cadence.
      this.sql.exec(
        `CREATE TABLE IF NOT EXISTS match_checkpoint (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          data TEXT NOT NULL,
          updated_at INTEGER NOT NULL
        )`,
      );
      this.sql.exec("INSERT INTO schema_meta (key, value) VALUES ('version', 2) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
    }
    this.schemaReady = true;
  }

  private noteError(err: unknown): void {
    this.errors++;
    this.lastErrorAt = Date.now();
    this.failing = true;
    const now = Date.now();
    if (now - this.logAt >= 10_000) {
      this.logAt = now;
      const message = (err instanceof Error ? err.message : String(err)).slice(0, 160);
      console.error(JSON.stringify({ ev: 'storage_error', room: this.room, message }));
    }
  }

  private ok(): void {
    this.failing = false;
  }

  loadCareer(token: string | null): CareerRow | null {
    if (!token) return null;
    try {
      this.ensureSchema();
      const rows = this.sql.exec<CareerRow & Record<string, SqlStorageValue>>(
        'SELECT name, kills, deaths, wins, matches FROM career WHERE id = ?', token,
      ).toArray();
      this.ok();
      const r = rows[0];
      if (!r) return null;
      return {
        name: String(r.name ?? ''),
        kills: Number(r.kills) || 0,
        deaths: Number(r.deaths) || 0,
        wins: Number(r.wins) || 0,
        matches: Number(r.matches) || 0,
      };
    } catch (err) {
      this.noteError(err);
      return null;
    }
  }

  saveCareer(a: Actor): void {
    if (!a.token) return;
    const dKills = a.cKills - a.sKills;
    const dDeaths = a.cDeaths - a.sDeaths;
    const dWins = a.cWins - a.sWins;
    const dMatches = a.cMatches - a.sMatches;
    if (dKills === 0 && dDeaths === 0 && dWins === 0 && dMatches === 0) return;
    try {
      this.ensureSchema();
      // Deltas (not absolute totals) so two tabs sharing a token, or a fast reconnect, add up
      // instead of the slower writer overwriting the other session's progress.
      this.sql.exec(
        `INSERT INTO career (id, name, kills, deaths, wins, matches, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           kills = career.kills + excluded.kills,
           deaths = career.deaths + excluded.deaths,
           wins = career.wins + excluded.wins,
           matches = career.matches + excluded.matches,
           updated_at = excluded.updated_at`,
        a.token, a.name, dKills, dDeaths, dWins, dMatches, Date.now(),
      );
      a.sKills = a.cKills;
      a.sDeaths = a.cDeaths;
      a.sWins = a.cWins;
      a.sMatches = a.cMatches;
      this.ok();
    } catch (err) {
      // A storage hiccup must not break gameplay or the tick loop; deltas stay unsaved, surface
      // on /api/status, and are retried by the next save or periodic flush.
      this.noteError(err);
    }
  }

  getLegend(): { name: string; kills: number; wins: number } | null {
    try {
      this.ensureSchema();
      const rows = this.sql.exec<{ name: string; kills: number; wins: number } & Record<string, SqlStorageValue>>(
        'SELECT name, kills, wins FROM career WHERE wins > 0 OR kills > 0 ORDER BY wins DESC, kills DESC LIMIT 1',
      ).toArray();
      this.ok();
      const r = rows[0];
      return r ? { name: String(r.name), kills: Number(r.kills) || 0, wins: Number(r.wins) || 0 } : null;
    } catch (err) {
      this.noteError(err);
      return null;
    }
  }

  saveCheckpoint(data: CheckpointData): void {
    try {
      this.ensureSchema();
      this.sql.exec(
        `INSERT INTO match_checkpoint (id, data, updated_at) VALUES (1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at`,
        JSON.stringify(data), Date.now(),
      );
      this.ok();
    } catch (err) {
      this.noteError(err);
    }
  }

  loadCheckpoint(): CheckpointData | null {
    try {
      this.ensureSchema();
      const rows = this.sql.exec<{ data: string } & Record<string, SqlStorageValue>>(
        'SELECT data FROM match_checkpoint WHERE id = 1',
      ).toArray();
      if (!rows[0]) return null;
      const parsed = JSON.parse(String(rows[0].data)) as CheckpointData;
      if (!parsed || parsed.v !== CHECKPOINT_VERSION || !Array.isArray(parsed.actors) || !Array.isArray(parsed.loot) ||
        !Array.isArray(parsed.vehicles) || !parsed.zone) return null;
      return parsed;
    } catch (err) {
      this.noteError(err);
      return null;
    }
  }

  clearCheckpoint(): void {
    try {
      this.ensureSchema();
      this.sql.exec('DELETE FROM match_checkpoint WHERE id = 1');
    } catch (err) {
      this.noteError(err);
    }
  }
}
