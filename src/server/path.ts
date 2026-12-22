// Coarse grid pathfinding for bots (A*). Bots walk cell to cell; exact collision resolution
// still happens through stepActor so they slide cleanly along walls and around trees.

import { PLAYER_R, WORLD_H, WORLD_W } from '../shared/config';
import { circleBlocked, type CircleObs, type Rect, type Vec2 } from '../shared/physics';
import type { GameMap } from '../shared/mapgen';

export const WALK_CELL = 40;
const COLS = Math.ceil(WORLD_W / WALK_CELL);
const ROWS = Math.ceil(WORLD_H / WALK_CELL);
const N = COLS * ROWS;

export class WalkGrid {
  readonly blocked: Uint8Array;
  private g = new Float32Array(N);
  private f = new Float32Array(N);
  private came = new Int32Array(N);
  private state = new Uint8Array(N);
  private heap = new Int32Array(N + 1);
  private heapLen = 0;

  constructor(map: GameMap) {
    this.blocked = new Uint8Array(N);
    // Inflate obstacles slightly less than the actor radius; exact collision handles the rest.
    // Each obstacle marks only the cells inside its bounding box (exact same test as
    // circleBlocked at the cell centre), instead of probing all 10k cells against every shape.
    const inflate = Math.min(16, PLAYER_R - 8);
    const inflate2 = inflate * inflate;
    const markRect = (r: Rect): void => {
      const iMin = Math.max(0, Math.floor((r.x - inflate) / WALK_CELL - 0.5));
      const iMax = Math.min(COLS - 1, Math.ceil((r.x + r.w + inflate) / WALK_CELL - 0.5));
      const jMin = Math.max(0, Math.floor((r.y - inflate) / WALK_CELL - 0.5));
      const jMax = Math.min(ROWS - 1, Math.ceil((r.y + r.h + inflate) / WALK_CELL - 0.5));
      for (let j = jMin; j <= jMax; j++) {
        const cy = (j + 0.5) * WALK_CELL;
        const py = cy < r.y ? r.y : cy > r.y + r.h ? r.y + r.h : cy;
        const dy = cy - py;
        for (let i = iMin; i <= iMax; i++) {
          const idx = j * COLS + i;
          if (this.blocked[idx]) continue;
          const cx = (i + 0.5) * WALK_CELL;
          const px = cx < r.x ? r.x : cx > r.x + r.w ? r.x + r.w : cx;
          const dx = cx - px;
          if (dx * dx + dy * dy < inflate2) this.blocked[idx] = 1;
        }
      }
    };
    const markCircle = (c: CircleObs): void => {
      const reach = inflate + c.r;
      const reach2 = reach * reach;
      const iMin = Math.max(0, Math.floor((c.x - reach) / WALK_CELL - 0.5));
      const iMax = Math.min(COLS - 1, Math.ceil((c.x + reach) / WALK_CELL - 0.5));
      const jMin = Math.max(0, Math.floor((c.y - reach) / WALK_CELL - 0.5));
      const jMax = Math.min(ROWS - 1, Math.ceil((c.y + reach) / WALK_CELL - 0.5));
      for (let j = jMin; j <= jMax; j++) {
        const dy = (j + 0.5) * WALK_CELL - c.y;
        for (let i = iMin; i <= iMax; i++) {
          const idx = j * COLS + i;
          if (this.blocked[idx]) continue;
          const dx = (i + 0.5) * WALK_CELL - c.x;
          if (dx * dx + dy * dy < reach2) this.blocked[idx] = 1;
        }
      }
    };
    for (const r of map.rects) markRect(r);
    for (const c of map.solidCircles) markCircle(c);
  }

  private free(i: number, j: number): boolean {
    return i >= 0 && j >= 0 && i < COLS && j < ROWS && this.blocked[j * COLS + i] === 0;
  }

  /** Nearest walkable cell index to (i, j), searching outward in rings. */
  nearestFreeIndex(i: number, j: number): number {
    i = i < 0 ? 0 : i >= COLS ? COLS - 1 : i;
    j = j < 0 ? 0 : j >= ROWS ? ROWS - 1 : j;
    if (this.free(i, j)) return j * COLS + i;
    for (let ring = 1; ring <= 8; ring++) {
      let best = -1;
      let bestD = Infinity;
      for (let dj = -ring; dj <= ring; dj++) {
        for (let di = -ring; di <= ring; di++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== ring) continue;
          const ni = i + di;
          const nj = j + dj;
          if (!this.free(ni, nj)) continue;
          const d = di * di + dj * dj;
          if (d < bestD) { bestD = d; best = nj * COLS + ni; }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  private heapPush(node: number): void {
    let idx = ++this.heapLen;
    const heap = this.heap;
    const f = this.f;
    while (idx > 1) {
      const parent = idx >> 1;
      if (f[heap[parent]] <= f[node]) break;
      heap[idx] = heap[parent];
      idx = parent;
    }
    heap[idx] = node;
  }

  private heapPop(): number {
    const heap = this.heap;
    const f = this.f;
    const top = heap[1];
    const last = heap[this.heapLen--];
    if (this.heapLen > 0) {
      let idx = 1;
      while (true) {
        let child = idx << 1;
        if (child > this.heapLen) break;
        if (child + 1 <= this.heapLen && f[heap[child + 1]] < f[heap[child]]) child++;
        if (f[heap[child]] >= f[last]) break;
        heap[idx] = heap[child];
        idx = child;
      }
      heap[idx] = last;
    }
    return top;
  }

  /**
   * Find a walkable path from (sx, sy) to (tx, ty). Returns waypoints including the final
   * approach point (excluding the start cell), or null when no path was found.
   */
  findPath(map: GameMap, sx: number, sy: number, tx: number, ty: number, maxExpand = 60000): Vec2[] | null {
    const start = this.nearestFreeIndex(Math.floor(sx / WALK_CELL), Math.floor(sy / WALK_CELL));
    let goal = this.nearestFreeIndex(Math.floor(tx / WALK_CELL), Math.floor(ty / WALK_CELL));
    if (start < 0 || goal < 0) return null;
    if (start === goal) return this.finishPath(map, start, goal, sx, sy, tx, ty);

    this.g.fill(Infinity);
    this.state.fill(0);
    this.came.fill(-1);
    this.heapLen = 0;
    const gx = goal % COLS;
    const gy = (goal / COLS) | 0;
    const h = (node: number): number => {
      const dx = Math.abs((node % COLS) - gx);
      const dy = Math.abs(((node / COLS) | 0) - gy);
      return (dx + dy) + (Math.SQRT2 - 2) * Math.min(dx, dy);
    };
    this.g[start] = 0;
    this.f[start] = h(start);
    this.state[start] = 1;
    this.heapPush(start);
    let expanded = 0;
    let found = false;
    while (this.heapLen > 0) {
      const cur = this.heapPop();
      if (this.state[cur] === 2) continue;
      this.state[cur] = 2;
      if (cur === goal) { found = true; break; }
      if (++expanded > maxExpand) return null;
      const ci = cur % COLS;
      const cj = (cur / COLS) | 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (di === 0 && dj === 0) continue;
          const ni = ci + di;
          const nj = cj + dj;
          if (!this.free(ni, nj)) continue;
          // No corner cutting between two blocked orthogonal neighbours.
          if (di !== 0 && dj !== 0 && (!this.free(ci + di, cj) || !this.free(ci, cj + dj))) continue;
          const nb = nj * COLS + ni;
          if (this.state[nb] === 2) continue;
          const step = di !== 0 && dj !== 0 ? Math.SQRT2 : 1;
          const ng = this.g[cur] + step;
          if (ng < this.g[nb]) {
            this.g[nb] = ng;
            this.f[nb] = ng + h(nb);
            this.came[nb] = cur;
            this.state[nb] = 1;
            this.heapPush(nb);
          }
        }
      }
    }
    if (!found) return null;
    return this.finishPath(map, start, goal, sx, sy, tx, ty);
  }

  private finishPath(map: GameMap, start: number, goal: number, _sx: number, _sy: number, tx: number, ty: number): Vec2[] {
    // Reconstruct cell chain: start ... goal, then drop the start cell, and keep goal cell center.
    const chain: number[] = [];
    let node = goal;
    let guard = 0;
    while (node !== -1 && guard++ < N) {
      chain.push(node);
      if (node === start) break;
      node = this.came[node];
    }
    chain.reverse();
    const pts: Vec2[] = [];
    // String-pull: skip cells while the straight line is unobstructed.
    for (let k = 1; k < chain.length; k++) {
      const i = chain[k] % COLS;
      const j = (chain[k] / COLS) | 0;
      const cx = (i + 0.5) * WALK_CELL;
      const cy = (j + 0.5) * WALK_CELL;
      pts.push({ x: cx, y: cy });
    }
    // Direct approach to the true goal when its cell is not blocked.
    if (!circleBlocked(tx, ty, 12, map.rects, map.solidCircles)) {
      pts.push({ x: tx, y: ty });
    }
    if (pts.length === 0) {
      // Start and goal share a cell and the exact spot sits too close to an obstacle:
      // head for the (walkable) cell centre instead of returning an empty path.
      const gi = goal % COLS;
      const gj = (goal / COLS) | 0;
      pts.push({ x: (gi + 0.5) * WALK_CELL, y: (gj + 0.5) * WALK_CELL });
    }
    // Trim redundant middle waypoints that are directly reachable (simple string-pull).
    if (pts.length > 2) {
      const out: Vec2[] = [];
      let anchorX = _sx;
      let anchorY = _sy;
      let k = 0;
      while (k < pts.length) {
        let far = k;
        const limit = Math.min(pts.length - 1, k + 14);
        for (let m = limit; m > k; m--) {
          if (this.lineWalkable(map, anchorX, anchorY, pts[m].x, pts[m].y)) { far = m; break; }
        }
        out.push(pts[far]);
        anchorX = pts[far].x;
        anchorY = pts[far].y;
        k = far + 1;
      }
      return out;
    }
    return pts;
  }

  lineWalkable(map: GameMap, ax: number, ay: number, bx: number, by: number): boolean {
    const dist = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(dist / 24));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      const x = ax + (bx - ax) * t;
      const y = ay + (by - ay) * t;
      if (circleBlocked(x, y, PLAYER_R - 4, map.rects, map.solidCircles)) return false;
    }
    return true;
  }
}
