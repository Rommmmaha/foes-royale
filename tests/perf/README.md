# Performance measurement

Synthetic, deterministic benchmarks for the Foes Royale client frame loop. These are opt-in
developer/CI tools; they do not affect production unless `?perf=1` is present (or telemetry is
enabled from the console).

## Files

| File | Purpose |
| --- | --- |
| `src/client/perf.ts` | Allocation-free-when-enabled ring-buffer telemetry (`PerfTelemetry`, singleton `perf`), pure summary helpers (`summarize`, `summarizeFrames`, `summarizeWork`), `?perf=1` parsing, `installPerf()` for `window.__foesPerf`. Safe to import in Bun/headless (no top-level DOM access). |
| `tests/perf/scene.ts` | Deterministic, versioned 16-actor fixture (own + 15 remote): varied costumes/weapons, 18 loot items, 3 vehicles, zone/storm states, scripted shots/impacts/swings/kills and HP-drop hit feedback, driven only by `(seed, tick/frame index)`. Injects through the real `Game` networking path (`onNetBinary`/`onNetText`, fallback `net.handlers`) and lets real `Game.update`/`Game.render` draw it. Browser bundle exposes `window.__foesScene.createScene(game, opts)`. |
| `tests/perf/launch.ts` | Playwright-core launcher with GPU attestation: requests ANGLE `gl-egl` then Vulkan, verifies the renderer via browser-level CDP `SystemInfo.getInfo` (or WebGL debug info), and falls back to explicitly labelled SwiftShader. |
| `tests/perf/bench.ts` | CLI runner: serves `dist/client` (or `--url`) on an ephemeral localhost port, launches through `launch.ts`, injects the scene, records native rAF for `--duration`, then runs a paced-144 work-budget loop. Emits a readable table (default) and/or JSON (`--json`, `--out`). |
| `tests/perf/perf.test.ts`, `tests/perf/scene.test.ts` | Bun self-checks for telemetry statistics/ring buffer and deterministic scene generation. |

## Quick start

```bash
bun install
bunx playwright-core install chromium   # if not already installed
bun run build                           # or pass --build to bench.ts
bun tests/perf/bench.ts                 # readable table, 1920x1080 dpr=1, 5 s native + 300 paced steps
bun tests/perf/bench.ts --json --out /tmp/foes-perf.json
```

`bench.ts` details:

- **Serving/build:** With no `--url`, it serves `dist/client` over `Bun.serve` on `127.0.0.1:0`
  (ephemeral port) and stops it in `finally`. If `dist/client/index.html` is missing it runs
  `bun run build`; `--build` forces a rebuild. If `dist/client` is older than the client/shared
  sources it still runs but sets `environment.distStale: true` and warns — pass `--build` for
  fresh numbers. `src/client/perf.ts` alone is not treated as a stale trigger; edits to
  `main.ts`/`game.ts` are.
- **URL/query:** loads the page with `perf=1` (and `room=bench` if no room is present). `--url
  http://127.0.0.1:8787` benchmarks an already-running server instead of serving dist.
- **Pinning:** before warmup it pins `renderer.dprCap` to `--dpr-cap` (default: the app's initial
  native cap). The chosen cap, backing size and DPR are recorded in the JSON so each
  viewport/DPR/backend cell is comparable.
- **Flags:** `--url <base>`, `--build`, `--viewport WxH`, `--dpr <n>`, `--dpr-cap <n>`,
  `--software`, `--duration <ms>` (default 5000), `--warmup <ms>` (default 1500), `--steps <n>`
  (default 300), `--seed <n>` (default 1), `--trace`, `--trace-out <path>`, `--json`, `--out
  <path>`, `--headed`, `--require-hardware`, `--help`.
- **Telemetry:** the app exports `window.__foesPerf` (via `perf.ts`'s auto `installPerf()`), and
  the bench lets it record its own native frames and includes `telemetry.snapshot`
  (`source: "app"`). If it is absent the bench injects a bundled `perf.ts` and feeds it from the
  page hook (`source: "injected"`). If no records exist it falls back to raw hook arrays
  (`source: "hook-only"`). Raw update/render/rAF arrays are always collected by the page hook, so
  the table works independently of app integration.
- **Cleanup:** browser and static server are closed in `finally`; each run uses its own
  ephemeral port and does not leave processes behind.

### Example commands

```bash
# 1440x900 dpr=1 software run (useful for relative regressions when no GPU is available)
bun tests/perf/bench.ts --viewport 1440x900 --software --json --out /tmp/foes-perf-sw.json

# Pinned 1x backing at dpr=2
bun tests/perf/bench.ts --dpr 2 --dpr-cap 1

# Trace summary during native sampling (saved under the OS temp dir unless --trace-out)
bun tests/perf/bench.ts --trace

# Existing server (e.g. `bun run dev`), fail instead of SwiftShader fallback
bun tests/perf/bench.ts --url http://127.0.0.1:8787 --require-hardware
```

## Reading the numbers: paced-144 vs real 144 Hz

Two different things are measured on purpose:

1. **Native rAF sampling (`native`)** — the app's own `requestAnimationFrame` loop runs normally
   for `--duration`. A parallel rAF probe records display-frame intervals; the page hook times
   real `update()` and `render()` calls. `frameMs` is the actual rAF cadence (vsync/presentation
   included, including browser throttling and compositor stalls). `fpsLow01` is 0.1% low FPS
   from the mean of the slowest `max(1, ceil(0.1% * n))` intervals and is withheld below 100
   frame intervals. With 300 frames or fewer that is just the worst frame; treat 0.1% low as a
   meaningful estimate only with many frames (≥1000, ~17 s at 60 Hz or ~7 s at 144 Hz).
   Long tasks and long-animation-frame entries are collected when supported.
2. **Paced-144 work budget (`paced144`)** — the app's frame loop is held idle (`manual` mode),
   and the bench calls the real `update`/`render` once per **real** rAF while advancing the
   update/render timestamp **and** the synthetic `performance.now()` clock by 1/144 s
   (6.944 ms). Each step also advances the deterministic scene by that amount, so snapshots keep
   arriving on the same synthetic timeline. `workMs = update + render` per simulated 144 Hz
   frame is what must fit in 6.944 ms of main-thread time; `overBudget` counts frames above
   6.944 ms and `over10` counts frames above 10 ms. `flushMs` does a 1×1 `getImageData` to force
   queued 2D canvas work to materialize.

What paced-144 does **not** measure: real 144 Hz vsync, GPU rasterization/compositing, or
presentation latency. The canvas 2D calls mostly enqueue work; a fast `workMs` can still miss
frames if raster/composite is slow (very visible under SwiftShader, where paused frames queue
and native rAF drops to low FPS while JS work stays small). Conversely a 60 Hz headless display
cannot exhibit true 144 Hz native cadence — its native rAF intervals sit at ~16.7 ms even when
paced work is tiny. Use paced-144 as a **main-thread budget proxy** and native rAF/0.1% low on
actual 144 Hz hardware (`--headed` on a 144 Hz panel, longer `--duration`) as the real smoothness
check. On software fallback runs, use only relative comparisons (same backend/seed/viewport).

### GPU attestation

`launch.ts` never assumes a backend from launch flags alone:

1. Hardware attempts: `--use-gl=angle --use-angle=gl-egl --ignore-gpu-blocklist`, then
   `--use-gl=angle --use-angle=vulkan --enable-features=Vulkan --ignore-gpu-blocklist`.
2. Each launched browser is verified via browser-level CDP `SystemInfo.getInfo`
   (`gpu.devices[].deviceString/vendorString`, `auxAttributes.glRenderer`, feature status), with
   a WebGL `WEBGL_debug_renderer_info` probe on a temporary page as fallback.
3. A renderer matching SwiftShader/SwANGLE/llvmpipe/softpipe/software/swrast/Basic Render is
   rejected for hardware; the browser is closed and the next attempt is tried.
4. If no hardware verifies, the bench relaunches with explicit
   `--use-gl=angle --use-angle=swiftshader --ignore-gpu-blocklist` and records
   `backend.label = "software:swiftshader"`, `hardware: false`, `fallbackFromHardware: true`.
   `--software` requests that path directly. `--require-hardware` makes missing/unverified
   hardware a hard failure instead of a fallback.

The JSON `backend` includes `label` (`hardware:gl-egl`, `hardware:vulkan`,
`software:swiftshader`), `hardware`, `renderer`, `vendor`, `device`, `driver`, `source`
(`cdp`/`webgl`/`none`), `args`, `browserVersion`, and `fallbackFromHardware`. In this workspace
the full Chromium binary with `gl-egl` attests as `hardware:gl-egl` (NVIDIA GTX 1050 Ti via
OpenGL ES 3.2); default headless flags without the explicit ANGLE options fall back to
SwiftShader, which is why attestation matters. On GPU-less CI runners expect
`software:swiftshader`; either use a self-hosted/pinned GPU runner for hardware gates or gate
only on relative software trends plus `require-hardware` where appropriate.

### Suggested thresholds and bets

These are starting guardrails for the fixed scene (`foes-perf-16@1`, seed 1, 16 backed actors,
pinned cap 1.5, 1920x1080, dpr 1) — tune after a few runs on the target runner:

- **Hardware GPU cell:** target paced-144 `p99 work <= 6.944 ms`, `overBudgetPct <= 5%`, and
  `p999/max <= 10 ms` (allowing rare GC/compile outliers); native 60 Hz rAF p95 near 16.7 ms
  with zero long tasks; update mean < 0.5 ms. On a real 144 Hz panel, native `fpsLow01` should
  stay near the display refresh for the sampled window and `p99` frame interval should be close
  to 6.94 ms (a missed vsync shows as ~13.9 ms).
- **Regression gate:** compare JSON from two commits on the same backend/viewport/seed; flag
  paced `p99`/`p999` or native `fpsLow01` regressions beyond ~25% (or any `>10 ms` work frame
  becoming frequent), not single-run noise. Capture `--trace` on failure for the top event
  summary (`RunTask`, `FireAnimationFrame`, `GPUTask`, GC/raster entries) saved under
  the OS temp directory (`foes-royale-perf/`).
- **Software cell:** SwiftShader is for correctness/relative checks only (main-thread work is
  small; raster/composite dominates native rAF). Do not use software numbers as an absolute FPS
  gate.

Bets (where headroom likely lives): PixiJS scene-graph updates, GPU fill-rate and texture
uploads dominate render work; storm/zone overlays, particles/tracers, terrain tile painting and
minimap redraws are the busiest paths; HiDPI backing size (dprCap) multiplies fill cost; using
native resolution avoids blurry downscaling fill-bound GPUs, while 144 Hz panels need main-thread
work comfortably below 6.9 ms. Snapshot decode/update is small (~0.1 ms mean) compared with
render; avoid adding per-frame allocations or DOM/layout churn in the frame loop.

## `perf.ts` API & scene fixture

In the browser `perf.ts` auto-calls `installPerf()`: it sets `window.__foesPerf` and enables
telemetry when the URL has `?perf=1` (`perfRequested(search)` is exported for custom checks).
In Bun/headless there is no `window` access at import time.

### `src/client/perf.ts` API

- `perf` singleton (`new PerfTelemetry({ capacity?: 600, budgetMs?: 1000/144 })`).
- `perf.enabled` / `setEnabled(on)` / `enable()` / `disable()` / `toggle()`.
- `perf.record(nowMs, updateMs, renderMs, backingW, backingH, dpr, actors = -1, loot = -1,
  vehicles = -1, particles = -1)` — disabled: one branch and return; enabled: writes floats into
  fixed `Float64Array` rings (600 frames by default ≈ 10 s at 60 Hz or ≈ 4.2 s at 144 Hz), no
  allocations. Pass `-1`/omit counts to mark them unknown (reported as `null` in `last` and not
  counted in count coverage).
- `perf.snapshot()` (allocates on demand) returns `PerfMetricsSnapshot`:
  `frameMs` (`n`, `mean`, `p50`, `p95`, `p99`, `p999` = p99.9, `max`/`worstMs`, `fpsMean`,
  `fpsLow01` (null until `LOW01_MIN_FRAMES` = 100 intervals; averages the slowest
  `max(1, ceil(0.1% n))`), `over16_7`, `over33_3`), `updateMs`, `renderMs`, `workMs` (with
  `budgetMs`, `overBudget`, `overBudgetPct`, `over10`, `over10Pct`), `coverage` (stored/total
  frame, update, render, count samples and current-window counts), `last` (now, timings,
  backing size, dpr, counts or null), `windowMs`, `count`, `totalRecorded`.
- `perf.reset()` clears ring indices and coverage counters.
- `window.__foesPerf` is the same object, so the console can call
  `__foesPerf.snapshot()`, `__foesPerf.reset()`, `__foesPerf.enable()`, etc. `?perf=1` enables
  it on load.
- Pure helpers exported for benches/tests: `summarize(values)`, `summarizeFrames(values)`,
  `summarizeWork(values, budgetMs)`.

### `main.ts` / `game.ts` wiring

`main.ts` times `update()`/`render()` only while `perf.enabled || profiler.active` (a single
boolean check on the production path) and records into both sinks; `game.perfCounts()` supplies
the current actor/loot/vehicle/particle counts. The frame loop stays inside `try/catch` so a
render error never stops the rAF loop.

The scene fixture drives the real `onNetText`/`onNetBinary` methods at runtime (and falls back to
`game.net.handlers.onText/onBinary`), sets `mode = 'playing'`/`wantPlay = false`, sends a welcome
message with a 16-entry roster, then injects encoded snapshots plus scripted `sh`/`px`/`sw`/
`kill` JSON events. Its `counts()` reads `lastViewActors`, the latest snapshot `loot`/`vehicles`,
`fx.particles`/`bullets`/`floaters` and the renderer canvas/DPR, so minor field renames degrade
gracefully.

### Scene fixture API (`tests/perf/scene.ts`)

- Constants: `SCENE_VERSION = 1`, `SCENE_ID = 'foes-perf-16'`, `SCENE_ACTORS = 16` (own id 1 +
  15 remotes ids 2–16), `SCENE_DEFAULT_SEED = 1`, center `(4900, 4300)` (military base cluster).
- `createScene(game, { version?, seed?, seconds?, startTick?, centerX?, centerY? })` — rejects a
  mismatched `version`; content is deterministic from seed/index (no `Math.random`/wall-clock in
  fixture generation). Precomputes `seconds * 20` snapshot frames (default 120 s) and their
  events, then cycles with monotonically increasing ticks when wrapped.
- Controller: `begin()` (welcome + first snapshot/events, no driver), `start({ stepMs? })`
  (fixed-step rAF driver, default 1/60 s per rAF, no timers), `advance(dtMs)` (fixed virtual
  clock; emits snapshots on 50 ms tick boundaries and returns emitted count), `stop()`,
  `reset()`, `counts()`, `info()`.
- Events per tick: two scripted shots (pellet count follows `GUNS[weapon].pellets`), delayed
  `px` impacts, periodic `sw` swings and `kill` events; hit flashes/floaters come from scripted
  HP drops in snapshots handled by `Game.onSnapshot`; own HP/heal, change of zone phase/shrink
  and moving vehicles exercise storm/vehicle/HUD paths. All network payloads go through the real
  `Game` path.

For live-match comparison notes: run a real match in a separate tab/profile and capture
`window.__foesPerf.snapshot()` before/after a 10 s window (reset first) with `?perf=1`; compare
its `workMs`/`updateMs`/`renderMs` and `last` backing size/DPR with the synthetic scene at the
same viewport, then use `--trace` for hotspots if it regresses. The synthetic bench intentionally
does not connect to a game server or include network latency.
