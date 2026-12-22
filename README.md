# Foes Royale — a Foes.io-style 2D battle royale in your browser

A fast, fan-made 2D battle royale in the spirit of Foes.io and "2D PUBG": drop onto a compact island, loot guns, gear and armor, drive bikes and open-top jeeps, stay inside the shrinking storm, and be the last one standing. The look is a bright olive `#768F5A` meadow, chunky `#454545` ink outlines, scalloped trees, chibi top-down soldiers, white menu cards with hard shadows, dark buttons and **Saira SemiCondensed ExtraBold** everywhere.

- **Live:** <https://foes.r0ma.top> (Worker `foes-royale`, room `arena`)
- **One Worker + one SQLite Durable Object per room.** 24 humans per room; bots top the lobby up to 16 actors (a solo player faces 12 bots). Any valid `?room=<name>` opens its own room (lowercase letters/digits/hyphens, up to 16 chars); invalid names fall back to `arena`.
- **Desktop-only UI** (keyboard + mouse; no phone layout or touch controls).
- **Four corner biomes** — snowy top-left, orange autumn top-right, flowery valley bottom-left, yellow desert + military base bottom-right, each with its own big trees, small props and decorations.
- **No UI framework; one runtime dependency.** PixiJS 8 renders the world (WebGL with a Canvas fallback under the strict CSP). ~840 KB JS across chunks (~250 KB gzipped), ~28 KB CSS (~6.6 KB gzipped), plus a bundled OFL WOFF2 font.

## Documentation

- [Gameplay, HUD, maps and balance](docs/gameplay.md) — everything a player sees, every rule and tuning choice.
- [Architecture and internals](docs/architecture.md) — modules, wire protocol, room lifecycle, checkpointing, bots, loot and client interpolation.
- [Operations, security and testing](docs/operations.md) — deployment, storage/migrations, health, CI, tuning tables and limits.

## Controls

| Input | Action |
| --- | --- |
| `W` `A` `S` `D` / arrows | Move (in a vehicle: `W`/`S` throttle & brake/reverse, `A`/`D` steer) |
| `Shift` | Sprint — drains stamina; can't shoot while sprinting |
| Mouse + left click | Aim & shoot / punch (hold for auto-fire) |
| `E` | Pick up the nearest gun in reach (or swap it into your active slot) |
| `F` | Enter / exit the nearest bike or jeep |
| `R` | Reload (in the drop dialog: random spot) |
| `G` | Drop the selected gun — magazine rounds go to storage, the gun lands empty along your aim, later slots shift back |
| `1` `2` `3` `4` | Gun slots 1–4 (slot 4 needs a Bag; hidden otherwise) |
| `5` / `Q` / mouse wheel | Fists — free melee with shove and slow |
| `Z` `X` `C` | Stim (+20) / Medkit (+40) / Regen drip (+50 over 5 s) |
| `Esc` | Leave to lobby (hold briefly while alive in a match; a tap cancels) |
| `H` | Field guide (scrollable; `Esc` closes first) |
| Admin panel | **Admin mode only:** zoom `-` / `+` / `0` buttons (0 = normal view), Invulnerable, Teleport (click map), Give kit, Refill, Next storm (the admin key is checked server-side) |
| `M` | Mute / unmute |
| `Tab` / `Enter` / `Space` | Navigate dialogs (drop map, field guide, end card, connection dialogs) |

On the drop screen, move the drop spot with arrow keys or `W`/`A`/`S`/`D` (or click the map), `Enter` to confirm, `R` for a random spot. Dialogs are real modal dialogs (`role="dialog"`, `aria-modal`, focus moved in and restored, `Tab` trapped, background layers `inert`, `Esc` closes).

## Quick start

Requires [Bun](https://bun.sh) (tested with 1.4.x).

```bash
bun install
cp .dev.vars.example .dev.vars   # optional: set ADMIN_PASSWORD for local admin mode
bun run dev                      # vite build + wrangler dev on http://127.0.0.1:8787
bun run check                    # typecheck (client, worker, tests) + oxlint + unit tests + production build
bun run deploy                   # check + wrangler deploy (requires wrangler login)
```

`.dev.vars` is gitignored and never deployed. Set `ADMIN_PASSWORD` there locally or as a Worker secret in production to enable admin mode; leaving it unset disables admin mode entirely. The browser stores the entered admin key in `localStorage` (`foes-admin-key`) and re-applies it on every join/reconnect until the server rejects it.

## Deploy your own

Runs on a Cloudflare account with Workers + Durable Objects (the repo is tuned for Workers Free limits; heavy traffic or many rooms may need Workers Paid or edge rate limiting). Requires [Bun](https://bun.sh).

1. Log in and install: `bun install && bunx wrangler login`
2. Edit [`wrangler.jsonc`](wrangler.jsonc): change `"name"` if you like and set your own route. Either replace `foes.r0ma.top` with your custom domain, or remove `"routes"` and set `"workers_dev": true` to use `*.workers.dev`.
3. Update the `connect-src` WebSocket origin in [`public/_headers`](public/_headers) to match your host (`wss://your.domain` or `wss://<worker>.<subdomain>.workers.dev`), otherwise browsers block `/ws` under CSP.
4. Optional admin mode: `bunx wrangler secret put ADMIN_PASSWORD` (omit to leave admin disabled).
5. Deploy: `bun run deploy` (runs `bun run check` + build, then `wrangler deploy`).
6. Fork housekeeping: set a GitHub Actions repository variable `DEPLOY_URL` for the scheduled probe workflow (`probe.yml` falls back to `https://foes.r0ma.top`), or edit the workflow for your host. Test scripts accept `BASE=https://your.domain`; local dev still uses [`.dev.vars.example`](.dev.vars.example).

See [Operations, security and testing](docs/operations.md) for deployment, storage/migrations, health, CI, tuning tables and limits.

## Credits & license

Game design and visual-style inspiration: Foes.io and other 2D battle royale games. All code, canvas-drawn art, CSS and WebAudio sounds in this repository are original; the bundled Saira SemiCondensed ExtraBold font is third-party under the SIL Open Font License (`public/fonts/OFL.txt`). Foes Royale is an unaffiliated fan project and is not endorsed by Foes.io. Released under the [MIT License](LICENSE).
