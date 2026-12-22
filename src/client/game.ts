// Client-side game orchestrator: networking, prediction, reconciliation, events, HUD/renderer data.

import {
  ADMIN_ZOOM_MAX, ADMIN_ZOOM_MIN, ADMIN_ZOOM_STEP,
  AMMO_CAP, ARMOR_DEFS, CMD_DT, CMD_MS, DROP_MS, FISTS, GUNS, GUN_COUNT,
  GUN_SLOTS_MAX, HEAL_CAP, HEAL_CAST_MS, INTERACT_RADIUS, INTERP_DELAY_MS, LOOT, MAX_ARMOR,
  MAX_HP, MP_ENDED, MP_LOBBY, MP_PLAYING, ST_ACTIVE, ST_CHOOSING, ST_DEAD, ST_DROPPING,
  ST_QUEUED, STAMINA_MAX, TICK_MS, VEHICLE_REACH, VEHICLES, WORLD_H, WORLD_W, ZONE_PHASES, ZONE_START_R,
  healLocksActions, lockedViewZoom, playerColor, stepStamina, weaponName, zoneShrinkDurationMs, type AmmoKey,
} from '../shared/config';
import {
  BTN_ATTACK, BTN_DROP, BTN_HEAL, BTN_INTERACT, BTN_RELOAD, BTN_SPRINT, BTN_VEHICLE, CLOSE_VERSION_MISMATCH,
  OWN_STAMINA, PLAYER_ST_ACTIVE, PLAYER_ST_DROPPING, PROTOCOL_VERSION,
  applyVehicleOps, createCmdEncodeState, createPlayerViewState, decodeTickFrame, encodeCmdFrame, qAim16, qAng,
  resetCmdEncodeState, uqAng,
  type Career, type Command, type DropMsg, type HelloMsg, type InvulnMsg, type AdminToolAction, type AdminToolMsg, type LeadRow, type LootRec, type OwnState,
  type PlayerRec, type ServerEvent, type SkipMsg, type SnapshotData, type VehicleRec, type WaitMsg,
} from '../shared/protocol';
import { angleLerp, clamp } from '../shared/physics';
import { vehicleBoxDist } from '../shared/vehicle';
import { adaptiveInterpDelay, createClockOffset, eventTickAt, pickInterpFrame, resetClockOffset, updateClockOffset, type ClockOffset, type FramePick } from '../shared/interp';
import { formatNickname, sanitizeName, sanitizeTeamTag } from '../shared/names';
import { compactSlots, maxGunSlots, pickupTargetSlot, prevGunSlotAfterDrop } from '../shared/inventory';
import { buildDropModel, buildEndModel, formatTime } from './model';
import { DEFAULT_SKIN, sanitizeSkin, type Skin } from '../shared/skin';
import { getMap } from '../shared/mapgen';
import { Net } from './net';
import { Input } from './input';
import { Fx } from './fx';
import { gunMuzzleDist, gunSfx } from './guns';
import { loadStore, removeStore, saveStore } from './store';
import { Renderer, type ActorView, type MapDraw, type MeView, type WorldView, type ZoneDraw } from './render';
import { UI } from './ui';
import { Sfx } from './audio';

const STATUS_TIMEOUT_MS = 4000;
const ADMIN_KEY_STORE = 'foes-admin-key';

function ownGuns(own: OwnState): [number, number, number, number] {
  return [own.w1, own.w2, own.w3, own.w4];
}
function ownGun(own: OwnState, slot: number): number {
  if (slot === 1) return own.w1;
  if (slot === 2) return own.w2;
  if (slot === 3) return own.w3;
  if (slot === 4) return own.w4;
  return 0;
}
function ownMags(own: OwnState): [number, number, number, number] {
  return [own.mag1, own.mag2, own.mag3, own.mag4];
}
/** Expand a 16-bit wire sequence number to the absolute counter near `current` (0 = none). */
function expandWireSeq(wire: number, current: number): number {
  if (!wire) return 0;
  if (current <= 0) return wire;
  return current - ((current - wire) & 0xffff);
}

interface Snap {
  t: number; // local receive time
  tick: number; // server simulation tick
  ownX: number;
  ownY: number;
  ownState: number;
  ownPhase: number;
  ownEpoch: number;
  players: PlayerRec[];
  byId: Map<number, PlayerRec>;
  loot: LootRec[];
  vehicles: VehicleRec[];
}

interface PendingInputs {
  interact: boolean;
  reload: boolean;
  heal: number;
  vehicle: boolean;
  drop: boolean;
}

/** A tick gap larger than half the interpolation window means a stall, not packet jitter. */
const SNAP_TICK_GAP_MAX = Math.ceil(2500 / TICK_MS);
/** Fire interval (s) above which the crosshair shows a between-shots loading ring. */
const AIM_RING_MIN_RATE = 0.3;

export class Game {
  readonly net: Net;
  readonly input: Input;
  readonly fx: Fx;
  readonly renderer: Renderer;
  readonly ui: UI;
  readonly sfx: Sfx;
  readonly map = getMap();
  readonly room: string;

  // mode / connection
  mode: 'landing' | 'playing' = 'landing';
  admin = false; // full-world view granted by the server after checking the admin key
  invulnerable = false; // admin toggle (server-enforced damage immunity)
  private adminKey = ''; // persisted locally; cleared only when the server rejects it
  private adminHelloKey = ''; // key sent in the current hello, used to detect welcome rejection
  private adminSubmitKey = ''; // key sent in the current live admin request, cleared on ack
  private adminTeleport = false; // armed: next map click teleports the admin there
  adminZoom = 1; // camera zoom multiplier while admin mode is on (1 = normal)
  wantPlay = false;
  protocolMismatch = false;
  joined = false;
  myId = 0;
  myName = '';
  myTeam = '';
  waitForPlayers = true; // local preference: don't start a bot-only match while alone (default ON)
  token = '';
  skin: Skin = DEFAULT_SKIN;
  skipInfo = { active: false, votes: 0, need: 0, voted: false };
  private healFloatAcc = 0;
  reconnectAt = 0;
  private reconnectAttempts = 0;
  private wasFull = false;
  private idleClosed = false;
  private cmdOutbox: Command[] = [];
  private heldCmd: Command | null = null;
  private lastMadeCmd: Command | null = null;
  private wasEngaged = false;
  private lastEdgeCmdAt = 0;
  private forceSendNext = false;
  private lastCmdAim = 0;
  private lastAimSyncAt = 0;
  private lastSnapAt = 0;
  private lastSnapTick = -1;

  // server state
  roster = new Map<number, string>();
  teams = new Map<number, string>(); // actor id -> sanitised clan tag ('' = no team)
  skinsById = new Map<number, Skin>();
  private lootState = new Map<number, LootRec>();
  private lootList: LootRec[] = [];
  private vehicleState = new Map<number, VehicleRec>();
  private playerView = createPlayerViewState();
  private cmdEnc = createCmdEncodeState();
  private ownWire: OwnState | null = null;
  private ownEpoch = 0;
  private camEpoch = 0;
  career: Career = { kills: 0, deaths: 0, wins: 0, matches: 0 };
  own: OwnState | null = null;
  prevOwn: OwnState | null = null;
  snaps: Snap[] = [];
  lbRows: LeadRow[] = [];
  endInfo: {
    wid: number; wname: string; kills: number; yourKills: number; placement: number; actors: number;
    survivedMs: number; dealt: number; played: boolean; win: boolean; winTeam: string;
  } | null = null;
  private prevHp = new Map<number, number>();
  private dropSeen = new Map<number, number>();

  private attackLatch = false;
  private seq = 0;
  private cmdAcc = 0;
  private selectedSlot = 0;
  private localNextAttackAt = 0; // fists cooldown (command-clock seconds)
  private localNextGunAt = [0, 0, 0, 0]; // per-gun-slot cooldown, mirrored from local shots
  private localNoFireUntilT = 0;
  private predMags: [number, number, number, number] = [0, 0, 0, 0];
  private predStamina = STAMINA_MAX;
  private predExhausted = false;
  private pendingPred = new Map<number, number>(); // seq -> gun slot index (0/1)
  private pending: PendingInputs = { interact: false, reload: false, heal: 0, vehicle: false, drop: false };
  private localHealSeq = 0; // optimistic heal lock: command seq that pressed heal...
  private localHealUntilT = 0; // ...and command-clock time when its cast would end
  private optHealType = 0; // optimistic cast bar / completion cue until snapshot confirms
  private optHealUntilAt = 0; // local wall-clock ms
  private optHealSeq = 0;
  private optHealConfirmed = false;
  private optHealSfxPending = false;
  private skipNextHealSfx = false;
  private optPickup = {
    light: 0, heavy: 0, shells: 0, stim: 0, medkits: 0, regen: 0, armor: 0, bag: false, expireAt: 0,
  };
  private optPickupSeen = new Map<number, number>();
  private lastOptPickupSfxAt = 0;
  private lastCmdSlot = 0;
  private clockOffset: ClockOffset = createClockOffset();
  private serverOffset = 0;
  private lastSwingAt = -1e9;
  private nextPunchRight = true; // punch alternation: every sequence starts with the right hand
  private lastPunchRight = true;
  private lastGunShotAt = [0, 0, 0, 0]; // per-slot wall-clock shot time for the crosshair ring
  private lastLocalAttackAt = -1e9;
  private hitmarkerAt = -1e9;
  private lastOwnHitAt = -1e9;
  private lastEmptySfxAt = 0;
  private lastT = 0;

  // camera / aim
  aim = 0;
  camX = WORLD_W / 2;
  camY = WORLD_H / 2;
  camReady = false;
  zoom = 1;

  // drop overlay state
  private dropUIMode: 'none' | 'lobby' | 'choosing' = 'none';
  private dropSeenAt = 0;
  private dropMapAt = 0;
  private dropMarker: { x: number; y: number } | null = null;
  private dropHover: { x: number; y: number } | null = null;
  private dropConfirmed = false;
  private serverParked = false;
  private escHoldTimer: number | null = null;

  // HUD timers
  private hudAt = 0;
  private mapAt = 0;
  private lastPhase = -1;
  private hitVignetteUntil = 0;
  private zoneVignette = false;
  private lastViewActors: ActorView[] = [];
  private lastSceneDrawAt = 0;
  private zoneShrinkTotalMs = 0;
  private lastLb: LeadRow[] | null = null;
  private interpDelayMs = INTERP_DELAY_MS;
  private dropMapRect: DOMRect | null = null;
  private framePick: FramePick = { a: -1, b: -1, alpha: 0 };
  private actorViewsOut: ActorView[] = [];
  private actorPool: ActorView[] = [];
  private vehicleViewsOut: VehicleRec[] = [];
  private vehiclePool: VehicleRec[] = [];
  private vehicleById = new Map<number, VehicleRec>();
  private zoneScratch: ZoneDraw = { cx: 0, cy: 0, cr: 0, tx: 0, ty: 0, tr: 0 };
  private ownVisualScratch = { x: 0, y: 0 };
  private meScratch: MeView = {
    id: 0, name: '', x: 0, y: 0, ang: 0, state: 0, dropMs: 0, dropTotalMs: 1, weapon: 0, skin: DEFAULT_SKIN,
    vehicleId: 0, hpFrac: 0, armorFrac: 0, ammoFrac: 0, reloadFrac: 0, healFrac: 0, healType: 0,
    swingAge: 99, punchRight: true, hitAge: 99, slowed: false,
  };
  private aimRingScratch = { x: 0, y: 0, frac: 0 };
  private worldViewScratch: WorldView = {
    now: 0, renderMs: 0, camX: 0, camY: 0, zoom: 1, me: null, actors: [], loot: [], vehicles: [],
    zone: { cx: 0, cy: 0, cr: 0, tx: 0, ty: 0, tr: 0 }, showStorm: false, showZoneTarget: false, aimRing: null, hitmarker: null,
  };
  private mapMarks: MapDraw['marks'] = [];

  constructor(room: string, canvas: HTMLCanvasElement, deferSprites = false) {
    this.room = room;
    this.sfx = new Sfx();
    this.fx = new Fx();
    this.ui = new UI();
    this.input = new Input(canvas);
    this.renderer = new Renderer(canvas, this.fx, deferSprites);
    this.net = new Net({
      onOpen: () => this.onNetOpen(),
      onText: (raw) => this.onNetText(raw),
      onBinary: (u8) => this.onNetBinary(u8),
      onClose: (ev) => this.onNetClose(ev),
    });
    // Identity + name persistence
    const name = loadStore('foes-name') ?? '';
    this.token = loadStore('foes-token') ?? '';
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(this.token)) {
      const bytes = new Uint8Array(18);
      crypto.getRandomValues(bytes);
      this.token = Array.from(bytes, (b) => (b % 36).toString(36)).join('') + 'f0r';
      saveStore('foes-token', this.token);
    }
    try {
      const raw = loadStore('foes-skin');
      if (raw) this.skin = sanitizeSkin(JSON.parse(raw));
    } catch { /* default skin */ }
    this.ui.initSkinEditor(this.skin, (skin) => this.setSkin(skin));
    this.ui.nameInput.value = name;
    this.myTeam = sanitizeTeamTag(loadStore('foes-team') ?? '');
    this.ui.teamInput.value = this.myTeam;
    this.waitForPlayers = loadStore('foes-wait') !== '0';
    this.adminKey = loadStore(ADMIN_KEY_STORE) ?? '';
    this.ui.adminPassword.value = this.adminKey;
    this.ui.setRoomTag(`room · ${this.room} · ${location.host}`);
    this.ui.setSoundMuted(this.sfx.muted);
    this.ui.setAdmin(false);
    this.ui.setLandingStatus({ text: 'connecting to the arena…', live: false });
    this.bindUi();
    this.camX = WORLD_W / 2;
    this.camY = WORLD_H / 2;
  }

  /** Save a skin edit locally; the next hello (join / reconnect) sends it to the server. */
  setSkin(skin: Skin): void {
    this.skin = sanitizeSkin(skin);
    saveStore('foes-skin', JSON.stringify(this.skin));
  }

  /** Save the "Wait for players" preference and push it to the server for this session. */
  private setWaitForPlayers(on: boolean): void {
    this.waitForPlayers = on;
    saveStore('foes-wait', on ? '1' : '0');
    this.ui.dropWaitToggle.checked = on;
    if (this.joined && this.net.isOpen) {
      const msg: WaitMsg = { t: 'wait', on };
      this.net.send(msg);
      if (!on) this.lastSnapAt = performance.now(); // server resumes ticking within one tick
    }
  }

  /** Toggle admin damage immunity (server enforces it only for verified admins). */
  private toggleInvulnerable(): void {
    if (!this.joined || !this.net.isOpen || !this.admin) return;
    const msg: InvulnMsg = { t: 'invuln', on: !this.invulnerable };
    this.net.send(msg);
    this.sfx.play('click');
  }

  private sendAdminTool(act: AdminToolAction, x?: number, y?: number): void {
    if (!this.joined || !this.net.isOpen || !this.admin) return;
    const msg: AdminToolMsg = x === undefined || y === undefined ? { t: 'tool', act } : { t: 'tool', act, x, y };
    this.net.send(msg);
    this.sfx.play('click');
  }

  private adjustAdminZoom(dir: number): void {
    if (!this.admin) return;
    const factor = dir > 0 ? ADMIN_ZOOM_STEP : 1 / ADMIN_ZOOM_STEP;
    this.adminZoom = clamp(this.adminZoom * factor, ADMIN_ZOOM_MIN, ADMIN_ZOOM_MAX);
    this.ui.setAdminZoom(this.adminZoom);
    this.sfx.play('click');
  }

  private resetAdminZoom(): void {
    if (!this.admin) return;
    this.adminZoom = 1;
    this.ui.setAdminZoom(1);
    this.sfx.play('click');
  }

  private armAdminTeleport(): void {
    if (!this.joined || !this.net.isOpen || !this.admin) return;
    const own = this.own;
    if (!own || own.state !== ST_ACTIVE || own.matchPhase !== MP_PLAYING) {
      this.ui.toast('Teleport works while alive in a match.', 'warn', 1600);
      return;
    }
    this.adminTeleport = true;
    this.ui.showAdminPanel(false);
    this.ui.toast('Click the map to teleport', 'info', 2000);
    this.sfx.play('click');
  }

  private teleportAdminAtPointer(): void {
    const wx = this.camX + (this.input.pointerX - this.renderer.w / 2) / this.zoom;
    const wy = this.camY + (this.input.pointerY - this.renderer.h / 2) / this.zoom;
    this.sendAdminTool('tp', clamp(Math.round(wx), 30, WORLD_W - 30), clamp(Math.round(wy), 30, WORLD_H - 30));
  }

  private onAdminButton(): void {
    if (!this.ui.adminPanel.classList.contains('hidden')) {
      this.ui.showAdminPanel(false);
      return;
    }
    this.adminTeleport = false;
    if (!this.admin && this.adminKey && this.joined && this.net.isOpen) {
      if (this.adminSubmitKey) return;
      this.ui.setAdminError('');
      this.adminSubmitKey = this.adminKey;
      this.net.send({ t: 'admin', key: this.adminKey });
      return;
    }
    if (!this.admin && this.adminKey) this.ui.adminPassword.value = this.adminKey;
    this.ui.showAdminPanel(true);
  }

  private submitAdminKey(key: string): void {
    if (!key) return;
    this.adminKey = key;
    saveStore(ADMIN_KEY_STORE, key);
    this.ui.setAdminError('');
    if (this.net.isOpen) {
      this.adminSubmitKey = key;
      this.net.send({ t: 'admin', key });
      return;
    }
    // Not connected yet: the next hello re-applies the stored key.
    this.ui.showAdminPanel(false);
    this.ui.btnAdmin.focus({ preventScroll: true });
  }

  private rejectAdminKey(rejected: string, clearField: boolean): void {
    if (rejected && this.adminKey === rejected) {
      this.adminKey = '';
      removeStore(ADMIN_KEY_STORE);
    }
    if (clearField) this.ui.adminPassword.value = '';
  }

  /** Ask the server to enable/disable admin mode (it checks the Worker secret, never the client). */
  private setAdmin(on: boolean): void {
    if (!on) {
      this.admin = false;
      this.invulnerable = false;
      this.ui.setInvulnerable(false);
      this.adminSubmitKey = '';
      this.adminTeleport = false;
      this.adminZoom = 1;
      this.ui.setAdminZoom(1);
      this.ui.setAdmin(false);
      if (this.joined && this.net.isOpen) this.net.send({ t: 'admin', key: '' });
      return;
    }
    // The key was stored by the form submit handler; arbitrary on=true calls are not trusted.
  }

  private bindUi(): void {
    this.ui.playForm.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.play(this.ui.nameInput.value, this.ui.teamInput.value);
    });
    this.ui.teamInput.addEventListener('input', () => {
      const clean = sanitizeTeamTag(this.ui.teamInput.value);
      if (clean !== this.ui.teamInput.value) this.ui.teamInput.value = clean;
    });
    this.ui.btnSound.addEventListener('click', () => this.toggleSound());
    this.ui.btnAdmin.addEventListener('click', () => this.onAdminButton());
    this.ui.adminForm.addEventListener('submit', (e) => {
      e.preventDefault();
      this.submitAdminKey(this.ui.adminPassword.value);
    });
    this.ui.btnAdminOff.addEventListener('click', () => {
      this.setAdmin(false);
      this.ui.showAdminPanel(false);
      this.ui.btnAdmin.focus({ preventScroll: true });
    });
    this.ui.btnAdminInvuln.addEventListener('click', () => this.toggleInvulnerable());
    this.ui.btnAdminZoomOut.addEventListener('click', () => this.adjustAdminZoom(-1));
    this.ui.btnAdminZoomIn.addEventListener('click', () => this.adjustAdminZoom(1));
    this.ui.btnAdminZoomReset.addEventListener('click', () => this.resetAdminZoom());
    this.ui.btnAdminKit.addEventListener('click', () => this.sendAdminTool('kit'));
    this.ui.btnAdminRefill.addEventListener('click', () => this.sendAdminTool('refill'));
    this.ui.btnAdminTeleport.addEventListener('click', () => this.armAdminTeleport());
    this.ui.btnAdminStorm.addEventListener('click', () => this.sendAdminTool('storm'));
    // Wrong key on a live socket: surface the error in the still-open panel.
    // Escape closes the admin popover before any game/window handler sees it (never leaves a match).
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || this.ui.adminPanel.classList.contains('hidden')) return;
      e.preventDefault();
      e.stopPropagation();
      this.ui.showAdminPanel(false);
      this.ui.btnAdmin.focus({ preventScroll: true });
    }, true);
    // Clicking outside the open admin popover only dismisses it (the click does not reach the game).
    document.addEventListener('pointerdown', (e) => {
      if (this.ui.adminPanel.classList.contains('hidden')) return;
      const target = e.target as Node | null;
      if (target && (this.ui.adminPanel.contains(target) || this.ui.btnAdmin.contains(target))) return;
      e.stopPropagation();
      this.ui.showAdminPanel(false);
    }, true);
    this.ui.btnHelpClose.addEventListener('click', () => this.ui.closeHelp());
    this.ui.helpOverlay.addEventListener('pointerdown', (e) => {
      if (e.target === this.ui.helpOverlay) this.ui.closeHelp();
    });
    this.ui.btnRetry.addEventListener('click', () => this.forceReconnect());
    this.ui.btnLeave.addEventListener('click', () => this.leaveToMenu());
    this.ui.medStim.addEventListener('click', () => this.requestHeal(1));
    this.ui.medMedkit.addEventListener('click', () => this.requestHeal(2));
    this.ui.medRegen.addEventListener('click', () => this.requestHeal(3));
    this.ui.btnSkip.addEventListener('click', () => this.requestSkip());
    this.ui.btnExitLobby.addEventListener('click', () => this.exitToLobby());
    document.getElementById('btn-end-lobby')?.addEventListener('click', () => this.exitToLobby());
    for (const btn of Array.from(this.ui.weapons.querySelectorAll<HTMLButtonElement>('.wslot'))) {
      btn.addEventListener('click', () => {
        const slot = Number(btn.dataset.slot);
        this.selectSlot(slot);
      });
    }
    this.ui.btnDropConfirm.addEventListener('click', () => this.confirmDrop());
    this.ui.btnDropRandom.addEventListener('click', () => this.randomDrop());
    this.ui.dropWaitToggle.checked = this.waitForPlayers;
    this.ui.dropWaitToggle.addEventListener('change', () => {
      this.setWaitForPlayers(this.ui.dropWaitToggle.checked);
    });

    // Drop map interactions (rect cached while the overlay is open; no layout read per move)
    const dm = this.ui.dropmap;
    const toWorld = (e: PointerEvent | MouseEvent): { x: number; y: number } | null => {
      const rect = this.dropMapRect ?? (this.dropMapRect = dm.getBoundingClientRect());
      if (rect.width <= 0) return null;
      const x = ((e.clientX - rect.left) / rect.width) * WORLD_W;
      const y = ((e.clientY - rect.top) / rect.height) * WORLD_H;
      return { x: clamp(x, 24, WORLD_W - 24), y: clamp(y, 24, WORLD_H - 24) };
    };
    window.addEventListener('resize', () => {
      this.dropMapRect = null;
      if (this.dropUIMode !== 'none') this.ui.syncDropMapSize();
    });
    dm.addEventListener('pointermove', (e) => {
      this.dropHover = toWorld(e);
    });
    dm.addEventListener('pointerleave', () => { this.dropHover = null; });
    dm.addEventListener('click', (e) => {
      const p = toWorld(e);
      if (!p) return;
      this.dropMarker = p;
      this.dropConfirmed = false;
      this.sfx.play('click');
    });
    dm.addEventListener('dblclick', (e) => {
      const p = toWorld(e);
      if (p) { this.dropMarker = p; this.dropConfirmed = false; }
      this.confirmDrop();
    });

    this.input.onKey = (code) => this.onKey(code);
    this.input.onKeyRelease = (code) => this.onKeyRelease(code);
    this.input.onWheel = (dir) => this.onWheel(dir);
    // Latch the press so a click shorter than one 30 Hz command step still fires a shot.
    this.input.onAttackStart = () => {
      this.sfx.unlock();
      if (this.adminTeleport && this.admin) {
        this.adminTeleport = false;
        this.input.attackHeld = false;
        this.teleportAdminAtPointer();
        return;
      }
      this.attackLatch = true;
      this.sendEdgeCommand();
    };
  }

  // ===================== Landing & connection =====================

  async play(rawName: string, rawTeam = ''): Promise<void> {
    if (this.mode === 'playing' && (this.joined || this.net.isOpen)) return;
    this.sfx.unlock();
    this.sfx.play('click');
    const clean = sanitizeName(rawName);
    this.myName = clean || `Foe${Math.floor(100 + Math.random() * 900)}`;
    this.myTeam = sanitizeTeamTag(rawTeam);
    saveStore('foes-name', this.myName);
    saveStore('foes-team', this.myTeam);
    this.ui.nameInput.value = this.myName;
    this.ui.teamInput.value = this.myTeam;
    this.ui.setPlayLoading(true);
    // Quick capacity check so a full room gives a clear message instead of a reconnect loop.
    const ctrl = new AbortController();
    const abortTimer = window.setTimeout(() => ctrl.abort(), STATUS_TIMEOUT_MS);
    try {
      const res = await fetch(`/api/status?room=${encodeURIComponent(this.room)}`, { cache: 'no-store', signal: ctrl.signal });
      if (res.ok) {
        const status = (await res.json()) as { online?: number; reconnecting?: number; capacity?: number };
        const taken = (status.online ?? 0) + (status.reconnecting ?? 0);
        if (typeof status.online === 'number' && typeof status.capacity === 'number' && taken >= status.capacity) {
          this.ui.setPlayLoading(false);
          this.ui.setLandingStatus({ text: `The arena is full (${taken}/${status.capacity}). Try again in a moment.`, error: true, live: false });
          return;
        }
      }
    } catch { /* offline / dev / timeout: let the WebSocket attempt handle it */ } finally {
      window.clearTimeout(abortTimer);
    }

    this.mode = 'playing';
    this.wantPlay = true;
    this.resetClientState();
    this.ui.showLanding(false);
    this.ui.showHud(true);
    this.ui.setConnOverlay(false);
    this.connect();
  }

  private resetClientState(): void {
    this.cancelEscHold();
    this.joined = false;
    this.protocolMismatch = false;
    this.reconnectAttempts = 0;
    this.idleClosed = false;
    this.cmdOutbox.length = 0;
    this.heldCmd = null;
    this.lastMadeCmd = null;
    this.wasEngaged = false;
    this.lastEdgeCmdAt = 0;
    this.forceSendNext = false;
    this.lastCmdAim = qAim16(qAng(this.aim));
    this.lastAimSyncAt = 0;
    this.cmdEnc = createCmdEncodeState();
    this.invulnerable = false;
    this.ui.setInvulnerable(false);
    this.adminTeleport = false;
    this.lastSnapAt = 0;
    this.lastSnapTick = -1;
    this.serverParked = false;
    this.net.setPaused(false);
    this.own = null;
    this.ownWire = null;
    this.prevOwn = null;
    this.ownEpoch = 0;
    this.camEpoch = 0;
    this.snaps.length = 0;
    this.roster.clear();
    this.teams.clear();
    this.skinsById.clear();
    this.lootState.clear();
    this.lootList = [];
    this.vehicleState.clear();
    this.playerView.players.clear();
    this.playerView.slots.clear();
    this.prevHp.clear();
    this.dropSeen.clear();
    this.fx.clear();
    this.pendingPred.clear();
    this.seq = 0;
    this.cmdAcc = 0;
    this.selectedSlot = 0;
    this.localNextAttackAt = 0;
    this.localNextGunAt.fill(0);
    this.lastGunShotAt.fill(0);
    this.localNoFireUntilT = 0;
    this.pending = { interact: false, reload: false, heal: 0, vehicle: false, drop: false };
    this.localHealSeq = 0;
    this.localHealUntilT = 0;
    this.optHealType = 0;
    this.optHealUntilAt = 0;
    this.optHealSeq = 0;
    this.optHealConfirmed = false;
    this.optHealSfxPending = false;
    this.skipNextHealSfx = false;
    this.optPickup = { light: 0, heavy: 0, shells: 0, stim: 0, medkits: 0, regen: 0, armor: 0, bag: false, expireAt: 0 };
    this.optPickupSeen.clear();
    this.lastOptPickupSfxAt = 0;
    this.healFloatAcc = 0;
    this.skipInfo = { active: false, votes: 0, need: 0, voted: false };
    this.lastCmdSlot = 0;
    this.actorViewsOut.length = 0;
    this.vehicleViewsOut.length = 0;
    this.predMags = [0, 0, 0, 0];
    this.predStamina = STAMINA_MAX;
    this.predExhausted = false;
    resetClockOffset(this.clockOffset);
    this.serverOffset = 0;
    this.interpDelayMs = INTERP_DELAY_MS;
    this.dropMapRect = null;
    this.lastSceneDrawAt = 0;
    this.dropUIMode = 'none';
    this.dropMarker = null;
    this.dropConfirmed = false;
    this.dropHover = null;
    this.zoneShrinkTotalMs = 0;
    this.camReady = false;
    this.lastPhase = -1;
    this.lastMatchEndedTick = -1;
    this.lastSwingAt = -1e9;
    this.resetPunchHands();
    this.lastOwnHitAt = -1e9;
    this.lastLocalAttackAt = -1e9;
    this.hitmarkerAt = -1e9;
    this.hitVignetteUntil = 0;
    this.lbRows = [];
    this.endInfo = null;
    this.ui.clearKillFeed();
    this.ui.setDropOverlay(false);
    this.ui.setEndOverlay(false);
  }

  /** Drop accumulated frame/command time after the tab was hidden. */
  resetFrameClock(): void {
    this.lastT = 0;
    this.cmdAcc = 0;
    this.lastSceneDrawAt = 0;
    this.dropMapAt = 0;
  }

  /** Current visible entity counts for opt-in telemetry (window.__foesPerf). */
  perfCounts(): { actors: number; loot: number; vehicles: number; particles: number } {
    const latest = this.snaps.length ? this.snaps[this.snaps.length - 1] : null;
    return {
      actors: this.lastViewActors.length,
      loot: latest ? latest.loot.length : 0,
      vehicles: latest ? latest.vehicles.length : 0,
      particles: this.fx.particles.length,
    };
  }

  /** Idle warm-up: modals, map caches and drop-map raster (called once the landing page is up). */
  prewarm(): void {
    this.ui.prewarm();
    this.sfx.prepare();
    const css = Math.min(520, Math.max(256, window.innerHeight * 0.58));
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    this.renderer.prewarmMap(Math.max(256, Math.round(css * dpr)), true);
    this.renderer.prewarmMap(240, false);
  }

  private resetPunchHands(): void {
    this.nextPunchRight = true;
    this.lastPunchRight = true;
    this.fx.resetPunchHands();
  }

  private wsUrl(): string {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${location.host}/ws?room=${encodeURIComponent(this.room)}`;
  }

  private connect(): void {
    this.reconnectAt = 0;
    this.net.connect(this.wsUrl());
  }

  forceReconnect(): void {
    if (this.mode !== 'playing') return;
    if (this.protocolMismatch) {
      location.reload();
      return;
    }
    this.sfx.unlock();
    this.net.close();
    this.reconnectAttempts = 0;
    this.idleClosed = false;
    this.wantPlay = true;
    this.ui.setConnOverlay(true, 'Reconnecting…', 'Opening a fresh connection to the arena…', false, 'Reconnect now', false);
    this.connect();
  }

  /**
   * Called after a tab has been hidden for a while: close the socket so a background tab does
   * not keep a 128 MB Durable Object (and its tick loop) alive indefinitely.
   */
  idleClose(): void {
    if (this.mode !== 'playing' || !this.net.isOpen) return;
    this.idleClosed = true;
    this.input.clear();
    this.net.close(); // silent close: no onClose handler, resumeFromIdle() reconnects
    this.joined = false;
    this.cmdOutbox.length = 0;
    this.heldCmd = null;
    this.lastMadeCmd = null;
    this.cmdEnc = createCmdEncodeState();
    this.wasEngaged = false;
    this.fx.clear();
    this.ui.clearKillFeed();
    this.ui.setPlayLoading(false);
  }

  /** Tab became visible again after an idle close: reconnect right away. */
  resumeFromIdle(): void {
    if (!this.idleClosed) return;
    this.idleClosed = false;
    if (this.mode !== 'playing' || !this.wantPlay) return;
    this.reconnectAttempts = 0;
    this.ui.setConnOverlay(true, 'Reconnecting…', 'Welcome back! Rejoining the arena…', false, 'Reconnect now', false);
    this.connect();
  }

  /**
   * Escape from anywhere in the game: tell the server to remove us (it suicides a living
   * character immediately) and return to the landing page.
   */
  exitToLobby(): void {
    if (this.mode !== 'playing') return;
    if (this.joined && this.net.isOpen) {
      try { this.net.send({ t: 'leave' }); } catch { /* socket closing */ }
    }
    this.leaveToMenu();
  }

  /** Abandon the connection and return to the landing page (from a connection dialog). */
  leaveToMenu(): void {
    this.cancelEscHold();
    this.wantPlay = false;
    this.idleClosed = false;
    this.admin = false;
    this.invulnerable = false;
    this.ui.setInvulnerable(false);
    this.adminHelloKey = '';
    this.adminSubmitKey = '';
    this.adminTeleport = false;
    this.adminZoom = 1;
    this.ui.setAdminZoom(1);
    this.ui.setAdmin(false);
    this.net.close();
    this.mode = 'landing';
    this.resetClientState();
    this.ui.showHud(false);
    this.ui.setConnOverlay(false);
    this.ui.closeHelp();
    this.ui.showLanding(true);
    this.ui.setPlayLoading(false);
    this.input.setModal(false);
    // Let the landing page refresh its room status right away (leaving may have changed the phase).
    window.dispatchEvent(new Event('foes-landing'));
  }

  private onNetOpen(): void {
    resetCmdEncodeState(this.cmdEnc);
    this.adminHelloKey = this.adminKey;
    this.adminSubmitKey = '';
    const hello: HelloMsg = {
      t: 'hello', name: this.myName, team: this.myTeam, token: this.token, v: PROTOCOL_VERSION, skin: this.skin,
      admin: this.adminKey || undefined, wait: this.waitForPlayers,
    };
    this.net.send(hello);
  }

  /** The server speaks a different wire protocol (new deploy): stop retrying and ask for a reload. */
  private handleProtocolMismatch(): void {
    this.protocolMismatch = true;
    this.wantPlay = false;
    this.joined = false;
    this.reconnectAt = 0;
    this.input.attackHeld = false;
    this.net.close();
    this.ui.setConnOverlay(true, 'New version available', 'The game was just updated. Reload the page to keep playing.', true, 'Reload page', false);
  }

  private onNetClose(ev: CloseEvent): void {
    this.cancelEscHold();
    if (this.mode !== 'playing' || !this.wantPlay) return;
    if (ev.code === CLOSE_VERSION_MISMATCH) {
      this.handleProtocolMismatch();
      return;
    }
    if (ev.code === 4003) {
      // Another tab took over this career token; don't fight over it automatically.
      this.joined = false;
      this.wantPlay = false;
      this.input.attackHeld = false;
      this.ui.setConnOverlay(true, 'Playing in another tab', 'This game is open in another tab. Click below to play here instead.', true, 'Play here', true);
      return;
    }
    if (this.protocolMismatch) return;
    this.joined = false;
    this.wasFull = ev.code === 4001;
    this.reconnectAttempts++;
    const jitter = 0.875 + Math.random() * 0.25;
    let delay: number;
    if (this.wasFull) {
      // Room full: back off for a while instead of hammering the worker every 5 s.
      delay = Math.min(30_000, 8000 * Math.pow(1.5, Math.min(this.reconnectAttempts - 1, 4))) * jitter;
    } else if (this.reconnectAttempts <= 5) {
      // Fast retries cover the server's 12 s reconnect grace after a short network blip.
      delay = Math.min(5000, 1000 * Math.pow(1.5, this.reconnectAttempts - 1)) * jitter;
    } else {
      delay = Math.min(30_000, 12_000 * Math.pow(1.3, Math.min(this.reconnectAttempts - 5, 4))) * jitter;
    }
    this.reconnectAt = performance.now() + delay;
    if (this.wasFull) {
      this.ui.setConnOverlay(true, 'Room is full', `All spots are taken right now. Retrying in about ${Math.ceil(delay / 1000)}s — or use the button.`, true, 'Try again now', true);
    } else {
      this.ui.setConnOverlay(true, 'Connection lost', `Trying to reconnect to the arena… (attempt ${this.reconnectAttempts})`, true, 'Reconnect now', true);
    }
    this.input.attackHeld = false;
    this.ui.setPlayLoading(false);
  }

  private onNetText(raw: string): void {
    let ev: ServerEvent;
    try {
      ev = JSON.parse(raw) as ServerEvent;
    } catch {
      return;
    }
    this.onServerEvent(ev, performance.now());
  }

  private onServerEvent(ev: ServerEvent, now: number): void {
    switch (ev.t) {
      case 'welcome': {
        if (ev.v !== PROTOCOL_VERSION) {
          this.handleProtocolMismatch();
          return;
        }
        this.resetClientState();
        this.joined = true;
        this.myId = ev.id;
        for (const r of ev.roster) {
          this.roster.set(r.id, r.name);
          this.teams.set(r.id, r.team ?? '');
          if (r.skin) this.skinsById.set(r.id, sanitizeSkin(r.skin));
        }
        this.career = ev.career;
        this.admin = ev.admin === true;
        this.invulnerable = this.admin && ev.invuln === true;
        this.ui.setInvulnerable(this.invulnerable);
        if (!this.admin) this.adminZoom = 1;
        this.adminTeleport = false;
        this.ui.setAdminZoom(this.adminZoom);
        this.ui.setAdmin(this.admin);
        const helloKey = this.adminHelloKey;
        this.adminHelloKey = '';
        if (helloKey && !this.admin) {
          this.rejectAdminKey(helloKey, true);
          this.ui.setAdminError('Wrong password');
          this.ui.toast('Admin password rejected.', 'warn', 2000);
        }
        this.lastSnapAt = now;
        this.ui.setSkip(false);
        this.ui.setConnOverlay(false);
        this.ui.showLanding(false);
        this.ui.showHud(true);
        this.ui.setPlayLoading(false);
        this.ui.setRoomTag(`room · ${ev.room} · ${location.host}`);
        break;
      }
      case 'admin':
        if (ev.ok === false) {
          const failedKey = this.adminSubmitKey;
          this.adminSubmitKey = '';
          this.admin = false;
          this.invulnerable = false;
          this.adminTeleport = false;
          this.ui.setInvulnerable(false);
          this.rejectAdminKey(failedKey, false);
          this.ui.setAdmin(false);
          this.ui.setAdminError('Wrong password');
          this.ui.showAdminPanel(true);
          this.ui.adminPassword.select();
        } else {
          this.adminSubmitKey = '';
          this.admin = ev.on;
          this.invulnerable = this.admin && ev.invuln === true;
          this.ui.setInvulnerable(this.invulnerable);
          if (!this.admin) this.adminZoom = 1;
          if (!this.admin) this.adminTeleport = false;
          this.ui.setAdminZoom(this.adminZoom);
          this.ui.setAdmin(this.admin);
          if (this.admin) {
            this.ui.setAdminError('');
            this.ui.showAdminPanel(false);
            this.ui.btnAdmin.focus({ preventScroll: true });
          }
        }
        break;
      case 'invuln':
        this.invulnerable = ev.ok && ev.on;
        this.ui.setInvulnerable(this.invulnerable);
        break;
      case 'pj':
        this.roster.set(ev.id, ev.name);
        this.teams.set(ev.id, ev.team ?? '');
        if (ev.skin) this.skinsById.set(ev.id, sanitizeSkin(ev.skin));
        break;
      case 'pl':
        this.roster.delete(ev.id);
        this.teams.delete(ev.id);
        this.skinsById.delete(ev.id);
        this.playerView.players.delete(ev.id);
        for (const [slot, id] of [...this.playerView.slots]) {
          if (id === ev.id) this.playerView.slots.delete(slot);
        }
        this.prevHp.delete(ev.id);
        this.dropSeen.delete(ev.id);
        break;
      case 'kill': {
        const env = ev.kid === 0;
        const weapon = env ? '' : weaponName(ev.w);
        const myTeam = this.teams.get(this.myId) ?? '';
        const killerIsAlly = !env && ev.kid !== this.myId && myTeam !== '' && this.teams.get(ev.kid) === myTeam;
        const victimIsAlly = ev.vid !== this.myId && myTeam !== '' && this.teams.get(ev.vid) === myTeam;
        this.ui.addKill(
          this.displayNameFor(ev.kid, ev.kn ?? ''), this.displayNameFor(ev.vid, ev.vn ?? ''), weapon,
          ev.kid === this.myId || ev.vid === this.myId, ev.kid === this.myId,
          env ? -1 : ev.w, killerIsAlly, victimIsAlly,
        );
        const vp = this.lastViewActors.find((a) => a.id === ev.vid);
        if (vp) {
          // Burst when the render clock reaches the tick the kill happened on.
          const kx = vp.x;
          const ky = vp.y;
          const kc = vp.color;
          this.fx.scheduleAt(this.eventTick(ev, now) * TICK_MS, () => {
            this.fx.chipBurst(kx, ky, kc, 10, 170);
            this.fx.ring(kx, ky, 'rgba(255, 246, 190, 0.85)', 22, 0.42);
          });
        }
        if (ev.kid === this.myId && ev.vid !== this.myId) this.sfx.play('kill');
        break;
      }
      case 'sh': {
        // Tracers live on the render timeline: one tick before the event's tick the bullet is at
        // its authoritative spawn point, so the first server-simulated tick lines up with the view.
        if (ev.o === this.myId) {
          const absQ = expandWireSeq(ev.q, this.seq);
          this.pendingPred.delete(absQ);
          if (!this.fx.adoptLocalShot(absQ, ev)) {
            this.fx.onServerShot(ev, this.myId, (this.eventTick(ev, now) - 1) * TICK_MS);
          }
        } else {
          this.fx.onServerShot(ev, this.myId, (this.eventTick(ev, now) - 1) * TICK_MS);
          // Seqs are per-client; an enemy shot with the same seq is unrelated to our pending shots.
          const dx = ev.x - this.camX;
          const dy = ev.y - this.camY;
          if (dx * dx + dy * dy < 900 * 900) {
            const name = gunSfx(ev.w);
            if (name) this.sfx.play(name);
          }
        }
        break;
      }
      case 'px':
        this.fx.onProjectileGone(ev.i, ev.x, ev.y, this.renderMs(now));
        break;
      case 'sw': {
        this.fx.onSwing(ev.p, this.eventTick(ev, now) * TICK_MS);
        const swinger = this.lastViewActors.find((a) => a.id === ev.p);
        if (swinger && Math.hypot(swinger.x - this.camX, swinger.y - this.camY) < 700) this.sfx.play('fists');
        break;
      }
      case 'toast': {
        const warn = /no |out of|can't|interrupted|full/i.test(ev.m);
        this.ui.toast(ev.m, warn ? 'warn' : 'info');
        break;
      }
      case 'career':
        this.career = { kills: ev.kills, deaths: ev.deaths, wins: ev.wins, matches: ev.matches };
        break;
      case 'lb':
        this.lbRows = ev.rows;
        break;
      case 'skip':
        this.skipInfo = { active: ev.active, votes: ev.votes, need: ev.need, voted: ev.voted };
        break;
      case 'end':
        this.endInfo = {
          wid: ev.wid, wname: ev.wname, kills: ev.kills, yourKills: ev.yourKills ?? 0,
          placement: ev.placement ?? 0, actors: ev.actors ?? this.own?.actors ?? 0,
          survivedMs: ev.survivedMs ?? 0, dealt: ev.dealt ?? 0, played: ev.played ?? false,
          win: ev.win ?? ev.wid === this.myId, winTeam: ev.winTeam ?? '',
        };
        break;
    }
  }

  private onNetBinary(u8: Uint8Array): void {
    const tick = decodeTickFrame(u8, this.ownWire, this.playerView);
    if (!tick) return;
    const now = performance.now();
    // Preserve the old wire ordering: a tick's events arrive before its snapshot.
    for (const ev of tick.events) this.onServerEvent(ev, now);
    this.onSnapshot(tick.snap, now);
  }

  // ===================== Snapshot handling =====================

  private onSnapshot(snap: SnapshotData, now: number): void {
    const reset = snap.resetEntities === true;
    const prev = reset ? null : this.ownWire;
    const own = snap.own;
    const tick = own.tick;
    if (own.zoneShrink && (!prev || !prev.zoneShrink || prev.zonePhase !== own.zonePhase)) {
      const sx = prev ? prev.zoneCx : own.zoneCx;
      const sy = prev ? prev.zoneCy : own.zoneCy;
      const sr = prev ? prev.zoneCr : own.zoneCr;
      this.zoneShrinkTotalMs = Math.max(1, zoneShrinkDurationMs(sx, sy, sr, own.zoneTx, own.zoneTy, own.zoneTr));
    }
    if (prev && (prev.vehId !== own.vehId || prev.state !== own.state || prev.matchPhase !== own.matchPhase
      || Math.hypot(own.x - prev.x, own.y - prev.y) > 50)) {
      this.ownEpoch++;
    }
    own.ackSeq = expandWireSeq(own.ackSeq, this.seq);

    if (reset) {
      this.lootState.clear();
      this.lootList = [];
      this.vehicleState.clear();
    }
    let changed = false;
    for (const op of snap.loot) {
      if (op.kind === 0) changed = this.lootState.delete(op.id) || changed;
      else { this.lootState.set(op.id, op); changed = true; }
    }
    if (changed) this.lootList = [...this.lootState.values()];
    snap.loot = this.lootList;

    const ownMoved = prev ? prev.x !== own.x || prev.y !== own.y : false;
    const hadEntityOps = ownMoved || (snap.playerOps?.length ?? 0) > 0 || changed || snap.vehicles.length > 0;
    snap.vehicles = applyVehicleOps(this.vehicleState, snap.vehicles, reset);

    this.prevOwn = prev;
    this.ownWire = own;
    // Display copy: update() projects timers/zone forward from the snapshot tick, leaving the
    // wire baseline intact for the next delta decode.
    this.own = { ...own };

    // Tick timeline: only a backwards jump or skipped ticks beyond the buffer re-anchor.
    // A late burst is absorbed by interpolation over the existing snapshots.
    let prevTick = this.lastSnapTick;
    if (reset) {
      this.snaps.length = 0;
      resetClockOffset(this.clockOffset);
      this.interpDelayMs = INTERP_DELAY_MS;
      prevTick = -1;
    }
    const reanchor = prevTick >= 0 && (tick < prevTick || tick > prevTick + SNAP_TICK_GAP_MAX);
    if (reanchor) {
      this.snaps.length = 0;
      resetClockOffset(this.clockOffset);
      this.interpDelayMs = INTERP_DELAY_MS;
    }
    const gapHold = !reanchor && prevTick >= 0 && tick > prevTick + 1 && hadEntityOps;
    this.lastSnapTick = tick;
    this.lastSnapAt = now;

    const byId = new Map<number, PlayerRec>();
    for (const p of snap.players) byId.set(p.id, p);
    // A skipped-tick gap means nothing changed before this tick: hold the previous state until
    // tick-1 so interpolation moves over one tick instead of sliding across the whole gap.
    if (gapHold) {
      const last = this.snaps[this.snaps.length - 1];
      if (last && tick - 1 > last.tick) {
        this.snaps.push({
          t: last.t, tick: tick - 1, ownX: last.ownX, ownY: last.ownY,
          ownState: last.ownState, ownPhase: last.ownPhase, ownEpoch: last.ownEpoch,
          players: last.players, byId: last.byId, loot: last.loot, vehicles: last.vehicles,
        });
      }
    }
    this.snaps.push({
      t: now, tick, ownX: own.x, ownY: own.y, ownState: own.state, ownPhase: own.matchPhase,
      ownEpoch: this.ownEpoch,
      players: snap.players, byId, loot: snap.loot, vehicles: snap.vehicles,
    });
    this.serverOffset = updateClockOffset(this.clockOffset, now, tick, TICK_MS);
    const targetDelay = adaptiveInterpDelay(this.clockOffset.samples, TICK_MS);
    this.interpDelayMs += clamp(targetDelay - this.interpDelayMs, -4, 1.5);
    while (this.snaps.length > 10) this.snaps.shift();
    while (this.snaps.length > 3 && now - this.snaps[0].t > 2500) this.snaps.shift();

    // Hit feedback from hp deltas on visible actors. The snapshot is INTERP_DELAY + latency ahead
    // of what is drawn, so flashes/numbers fire when the render clock reaches the tick midpoint
    // where the HP bar switches snapshots - the same moment the bullet visibly lands.
    const nextHp = new Map<number, number>();
    const hitAt = (tick - 0.5) * TICK_MS;
    for (const p of snap.players) {
      nextHp.set(p.id, p.hpFrac);
      const old = this.prevHp.get(p.id);
      if (old !== undefined && p.hpFrac < old - 0.004) {
        const dmg = Math.max(1, Math.round((old - p.hpFrac) * MAX_HP));
        this.fx.hitFlash(p.id, hitAt);
        if (p.id !== this.myId && now - this.lastLocalAttackAt <= 650) this.hitmarkerAt = now;
        const hx = p.x;
        const hy = p.y;
        this.fx.scheduleAt(hitAt, () => {
          this.fx.floatText(String(dmg), hx, hy - 38, '#ffffff', 28, 0.7);
          this.fx.hitSpark(hx, hy, '#ffe36b');
        });
      }
      if (p.state === PLAYER_ST_DROPPING) {
        if (!this.dropSeen.has(p.id)) this.dropSeen.set(p.id, now);
      } else if (p.state === PLAYER_ST_ACTIVE) {
        this.dropSeen.delete(p.id);
      }
    }
    this.prevHp = nextHp;

    if (prev) this.feedbackOwn(prev, own, now);

    // Match phase transitions
    if (own.matchPhase !== this.lastPhase) {
      const from = this.lastPhase;
      this.lastPhase = own.matchPhase;
      if (own.matchPhase !== MP_PLAYING) { this.lbRows = []; this.lastLb = null; }
      if (from !== -1 && own.matchPhase === MP_PLAYING) {
        this.sfx.play('start'); // match-start cue
        this.resetPunchHands();
        this.ui.clearKillFeed();
        this.lbRows = [];
        this.endInfo = null;
        this.dropConfirmed = false;
        this.dropMarker = null;
      }
      if (own.matchPhase === MP_LOBBY) {
        this.endInfo = null;
        this.ui.setEndOverlay(false);
      }
      this.skipInfo = { active: false, votes: 0, need: 0, voted: false };
    }

    // Own state transitions + prediction reconciliation
    this.handleOwnState(prev, own, now, snap.ownMask ?? 0);

    // End-of-match sound (once per ended phase; the `end` event arrives just before this snapshot)
    if (own.matchPhase === MP_ENDED) {
      if (this.lastMatchEndedTick === -1) {
        this.lastMatchEndedTick = 1;
        const win = this.endInfo?.win ?? false;
        this.sfx.play(win ? 'win' : 'lose');
      }
    } else {
      this.lastMatchEndedTick = -1;
    }
  }

  private lastMatchEndedTick = -1;

  private feedbackOwn(prev: OwnState, own: OwnState, now: number): void {
    // Floaters appear at the locally predicted position, not the lagging server position.
    const pv = this.ownVisual(now);
    const fxX = pv.x;
    const fxY = pv.y;
    // Damage taken / healing received
    const dHp = own.hp - prev.hp;
    if (dHp <= -1.5 && own.state === ST_ACTIVE) {
      const dmg = Math.round(-dHp);
      this.fx.floatText(`-${dmg}`, fxX, fxY - 82, '#ff5b5b', 30, 0.85);
      this.lastOwnHitAt = now;
      this.hitVignetteUntil = now + 220;
      this.fx.shake = Math.max(this.fx.shake, 3.2);
      this.sfx.play('hurt');
      this.healFloatAcc = 0;
    } else if (dHp > 0.2 && own.state === ST_ACTIVE) {
      // Instant heals arrive as one big jump; the regen drip trickles in, so bank it and show
      // a flat "+10" pulse roughly every second.
      this.healFloatAcc += dHp;
      // A channel ending while regen continues still counts as finished; regen itself sounds when it ends.
      const channelEnded = (prev.healType === 1 || prev.healType === 2) && own.healType !== prev.healType;
      const regenEnded = prev.healType === 3 && own.healType === 0;
      const finishedCast = channelEnded || regenEnded;
      if ((this.healFloatAcc >= 9.5 || (finishedCast && this.healFloatAcc >= 1))) {
        const amt = Math.round(this.healFloatAcc);
        this.fx.floatText(`+${amt}`, fxX, fxY - 82, '#8ecc51', 30, 0.9);
        this.fx.ring(fxX, fxY, 'rgba(255, 255, 255, 0.75)', 22, 0.42);
        this.healFloatAcc = 0;
        if (finishedCast) {
          if (this.skipNextHealSfx) this.skipNextHealSfx = false;
          else this.sfx.play('heal');
        }
      }
    }
    // Pickups / inventory changes (predicted immediate floaters are consumed here so they
    // are not shown twice when the snapshot confirms them).
    if (this.optPickup.expireAt > 0 && now > this.optPickup.expireAt) {
      this.optPickup = { light: 0, heavy: 0, shells: 0, stim: 0, medkits: 0, regen: 0, armor: 0, bag: false, expireAt: 0 };
    }
    const pred = this.optPickup;
    const consume = (amount: number, key: 'light' | 'heavy' | 'shells' | 'stim' | 'medkits' | 'regen' | 'armor'): number => {
      if (amount <= 0) return 0;
      const used = Math.min(amount, pred[key]);
      pred[key] -= used;
      return amount - used;
    };
    const addLight = consume(Math.max(0, own.reserveLight - prev.reserveLight), 'light');
    const addHeavy = consume(Math.max(0, own.reserveHeavy - prev.reserveHeavy), 'heavy');
    const addShells = consume(Math.max(0, own.reserveShells - prev.reserveShells), 'shells');
    const addStim = consume(Math.max(0, own.stim - prev.stim), 'stim');
    const addMed = consume(Math.max(0, own.medkits - prev.medkits), 'medkits');
    const addRegen = consume(Math.max(0, own.regen - prev.regen), 'regen');
    const armorRaw = Math.max(0, own.armor - prev.armor);
    const armorUp = consume(armorRaw, 'armor');
    const bagGained = !!(own.hasBag && !prev.hasBag);
    const bagPredicted = bagGained && pred.bag;
    if (bagGained) pred.bag = false;
    let picked = false;
    // Stack simultaneous pickups on separate lines above the self name tag.
    let pickupLine = 0;
    const pickupY = (): number => fxY - 84 - 26 * pickupLine++;
    if (addLight > 0) { this.fx.floatText(`+${addLight} Light Ammo`, fxX, pickupY(), '#ffffff', 22); picked = true; }
    if (addHeavy > 0) { this.fx.floatText(`+${addHeavy} Heavy Ammo`, fxX, pickupY(), '#ffffff', 22); picked = true; }
    if (addShells > 0) { this.fx.floatText(`+${addShells} Shells`, fxX, pickupY(), '#ffffff', 22); picked = true; }
    if (addStim > 0) { this.fx.floatText(`+${addStim} Stim${addStim > 1 ? 's' : ''}`, fxX, pickupY(), '#ffffff', 22); picked = true; }
    if (addMed > 0) { this.fx.floatText(`+${addMed} Medkit${addMed > 1 ? 's' : ''}`, fxX, pickupY(), '#ffffff', 22); picked = true; }
    if (addRegen > 0) { this.fx.floatText(`+${addRegen} Regen drip${addRegen > 1 ? 's' : ''}`, fxX, pickupY(), '#ffffff', 22); picked = true; }
    if (own.hasBag && !prev.hasBag && prev.state === ST_ACTIVE && !bagPredicted) {
      this.fx.floatText('+ Bag — slot 4 unlocked', fxX, pickupY(), '#ffffff', 24);
      picked = true;
    }
    if (armorUp > 0.5 && prev.state === ST_ACTIVE) {
      const def = ARMOR_DEFS.find((d) => Math.abs(armorUp - Math.min(d.add, Math.max(0, MAX_ARMOR - prev.armor))) < 0.01);
      const armorName = def?.name ?? 'Armor';
      this.fx.floatText(`+ ${armorName} (${Math.round(own.armor)} armor)`, fxX, pickupY(), '#bfe1ee', 22);
      picked = true;
    }
    if (prev.state === ST_ACTIVE) {
      const newGuns = ownGuns(own);
      const oldGuns = ownGuns(prev);
      for (let i = 0; i < GUN_SLOTS_MAX; i++) {
        if (newGuns[i] && newGuns[i] !== oldGuns[i]) {
          this.fx.floatText(`+ ${GUNS[newGuns[i]]?.name ?? 'Gun'}`, fxX, pickupY(), '#ffffff', 24);
          this.sfx.play('gunpickup');
          // Auto-select the slot the new gun landed in (commands already in flight may have
          // switched the server back to fists, so don't trust own.slot here).
          this.selectedSlot = i + 1;
          this.pendingPred.clear();
          picked = true;
        }
      }
      if (picked) {
        this.fx.ring(fxX, fxY, 'rgba(255,255,255,0.65)', 18, 0.32);
        this.sfx.play('pickup');
      }
    }
    // Kills
    if (own.kills > prev.kills && own.state === ST_ACTIVE) {
      this.fx.floatText('+ KILL', fxX, fxY - 86, '#ffffff', 32, 1.05);
    }
    // Reload / heal audio cues
    if (prev.reloadMs === 0 && own.reloadMs > 0 && own.state === ST_ACTIVE && prev.state === ST_ACTIVE) {
      this.sfx.play('reload');
    }
    if (prev.reloadMs > 0 && own.reloadMs === 0 && own.state === ST_ACTIVE) {
      const nowMags = ownMags(own);
      const oldMags = ownMags(prev);
      let reloaded = false;
      for (let i = 0; i < GUN_SLOTS_MAX; i++) if (nowMags[i] > oldMags[i]) reloaded = true;
      if (reloaded) this.sfx.play('reloaded');
    }
    // Death
    if (prev.state !== ST_DEAD && own.state === ST_DEAD) {
      this.sfx.play('death');
      this.fx.shake = Math.max(this.fx.shake, 7);
      this.fx.chipBurst(fxX, fxY, playerColor(this.myId), 14, 200);
      this.fx.ring(fxX, fxY, 'rgba(255,255,255,0.85)', 24, 0.45);
      this.input.attackHeld = false;
      this.pending = { interact: false, reload: false, heal: 0, vehicle: false, drop: false };
      this.healFloatAcc = 0;
    }
    // Keep selected slot valid when a gun disappears (new match etc.)
    if (own.state === ST_DROPPING && prev.state !== ST_DROPPING) {
      this.selectedSlot = 0;
      this.localNextAttackAt = 0;
      this.localNextGunAt.fill(0);
      this.lastGunShotAt.fill(0);
      this.localNoFireUntilT = 0;
      this.pendingPred.clear();
      this.hitVignetteUntil = 0;
    }
  }

  private handleOwnState(prev: OwnState | null, own: OwnState, now: number, ownMask = 0): void {
    const driving = own.state === ST_ACTIVE && own.vehId !== 0;
    if (driving) {
      // Driving is server-authoritative; drop on-foot optimistic action state.
      this.selectedSlot = 0;
      this.lastCmdSlot = 0;
      this.localNoFireUntilT = 0;
      this.localHealSeq = 0;
      this.localHealUntilT = 0;
      this.pendingPred.clear();
      this.pending.heal = 0;
    }

    // Re-sync optimistic magazine counts: server mag + shots still in flight past ackSeq.
    // A shot whose seq was acked without a matching 'sh' event was rejected: drop it from the
    // in-flight tally and remove its temporary local tracer.
    for (const seq of this.pendingPred.keys()) {
      if (seq <= own.ackSeq) {
        this.pendingPred.delete(seq);
        this.fx.cancelLocalShot(seq);
      }
    }
    // Optimistic heal lock: hand over to snapshot state once the server reports healing, or
    // release early when the server acked the heal command without starting a cast (refused).
    if (this.localHealSeq !== 0) {
      if (healLocksActions(own.healType)) {
        this.localHealSeq = 0;
        this.localHealUntilT = 0;
      } else if (own.ackSeq >= this.localHealSeq) {
        this.localHealSeq = 0;
        this.localHealUntilT = 0;
      }
    }
    // Optimistic cast bar/SFX: confirm on the matching snapshot state, cancel on refusal or an
    // early interrupt (snapshot healType drops back to 0 before the predicted cast end).
    if (this.optHealType !== 0) {
      if (own.healType === this.optHealType) {
        this.optHealConfirmed = true;
      } else if (this.optHealConfirmed && own.healType === 0 && now < this.optHealUntilAt - 40) {
        this.optHealType = 0;
        this.optHealConfirmed = false;
        this.optHealSfxPending = false;
      } else if (!this.optHealConfirmed && own.ackSeq >= this.optHealSeq && own.healType === 0) {
        this.optHealType = 0;
        this.optHealSfxPending = false;
      }
    }
    const magsNow = ownMags(own);
    const slotsNow = ownGuns(own);
    const pend = [0, 0, 0, 0];
    for (const gi of this.pendingPred.values()) pend[gi]++;
    if (own.state !== ST_ACTIVE) {
      this.pendingPred.clear();
      for (let i = 0; i < GUN_SLOTS_MAX; i++) this.predMags[i] = magsNow[i];
    } else {
      // Reloading slots keep their pre-reload count + in-flight shots; others mirror the server.
      for (let i = 0; i < GUN_SLOTS_MAX; i++) {
        const max = slotsNow[i] ? GUNS[slotsNow[i]]?.mag ?? 0 : 0;
        this.predMags[i] = Math.min(max, magsNow[i] + pend[i]);
      }
    }
    // Stamina prediction runs locally between snapshots; only resync when the server actually
    // sent a fresh stamina value. Small drift is blended to avoid HUD bar steps.
    this.predExhausted = own.exhausted;
    if (!prev || (ownMask & OWN_STAMINA) !== 0) {
      const err = own.stamina - this.predStamina;
      if (!prev || Math.abs(err) > 12 || (prev && prev.exhausted !== own.exhausted)) this.predStamina = own.stamina;
      else this.predStamina += err * 0.35;
    }
    // Selected slot sanity (3 gun slots, 4 with a Bag)
    const maxSlots = maxGunSlots(own.hasBag);
    if (this.selectedSlot > maxSlots || (this.selectedSlot > 0 && !ownGun(own, this.selectedSlot))) {
      const fallback = Math.min(own.slot, maxSlots);
      this.selectedSlot = fallback > 0 && ownGun(own, fallback) ? fallback : 0;
    }
    if (this.selectedSlot > 0 && own.slot === 0 && own.state === ST_DROPPING) this.selectedSlot = 0;
  }

  // ===================== Input actions =====================

  private cancelEscHold(): void {
    if (this.escHoldTimer !== null) {
      window.clearTimeout(this.escHoldTimer);
      this.escHoldTimer = null;
    }
  }

  private onKeyRelease(code: string): void {
    if (code === 'Escape') this.cancelEscHold();
  }

  private onKey(code: string): void {
    if (this.ui.skinPickerOpen) return;
    if (this.ui.helpOpen) {
      if (code === 'Escape' || code === 'KeyH') this.ui.closeHelp();
      return;
    }
    if (code === 'KeyH') {
      this.sfx.unlock();
      this.ui.openHelp();
      return;
    }
    if (code === 'KeyM') {
      this.toggleSound();
      return;
    }
    // Escape leaves to the lobby from any game state. While alive in a live match it requires a
    // short hold so a reflexive Esc cannot suicide the character.
    if (code === 'Escape' && this.mode === 'playing') {
      const own = this.own;
      const alive = this.joined && own !== null && own.matchPhase === MP_PLAYING &&
        (own.state === ST_ACTIVE || own.state === ST_DROPPING);
      if (!alive) {
        this.exitToLobby();
        return;
      }
      if (this.escHoldTimer === null) {
        this.ui.toast('Hold Esc to leave the match…', 'warn', 800);
        this.escHoldTimer = window.setTimeout(() => {
          this.escHoldTimer = null;
          this.exitToLobby();
        }, 800);
      }
      return;
    }
    if (this.mode !== 'playing' || !this.joined) return;
    const overlay = this.dropUIMode !== 'none';
    if (overlay) {
      if (code === 'Enter' || code === 'Space') {
        if (this.dropMarker) this.confirmDrop();
      } else if (code === 'KeyR') {
        this.randomDrop();
      } else if (code === 'ArrowUp' || code === 'KeyW') {
        this.moveDropMarker(0, -150);
      } else if (code === 'ArrowDown' || code === 'KeyS') {
        this.moveDropMarker(0, 150);
      } else if (code === 'ArrowLeft' || code === 'KeyA') {
        this.moveDropMarker(-150, 0);
      } else if (code === 'ArrowRight' || code === 'KeyD') {
        this.moveDropMarker(150, 0);
      }
      return;
    }
    switch (code) {
      case 'Digit1': this.selectSlot(1); break;
      case 'Digit2': this.selectSlot(2); break;
      case 'Digit3': this.selectSlot(3); break;
      case 'Digit4': this.selectSlot(4); break;
      case 'Digit5': this.selectSlot(0); break;
      case 'KeyQ': this.selectSlot(0); break;
      case 'KeyZ': this.requestHeal(1); break;
      case 'KeyX': this.requestHeal(2); break;
      case 'KeyC': this.requestHeal(3); break;
      case 'KeyE': this.pending.interact = true; this.sendEdgeCommand(); break;
      case 'KeyF': this.pending.vehicle = true; this.sendEdgeCommand(); break;
      case 'KeyR': this.pending.reload = true; this.sendEdgeCommand(); break;
      case 'KeyG': this.pending.drop = true; this.sendEdgeCommand(); break;
    }
  }

  private onWheel(dir: number): void {
    if (this.mode !== 'playing' || !this.joined || this.ui.helpOpen || this.dropUIMode !== 'none') return;
    const own = this.own;
    if (!own) return;
    const order: number[] = [];
    const slots = maxGunSlots(own.hasBag);
    for (let sl = 1; sl <= slots; sl++) if (ownGun(own, sl)) order.push(sl);
    order.push(0);
    if (order.length <= 1) return;
    const idx = order.indexOf(this.selectedSlot);
    const next = order[(idx + dir + order.length) % order.length];
    this.selectSlot(next);
  }

  selectSlot(slot: number): void {
    if (this.mode !== 'playing' || !this.joined) return;
    const own = this.own;
    if (!own) return;
    if (own.vehId !== 0) { this.ui.toast("Can't switch weapons while driving — press F to exit.", 'warn', 1400); return; }
    const maxSlots = maxGunSlots(own.hasBag);
    if (slot !== 0 && (slot < 1 || slot > maxSlots || !ownGun(own, slot))) return;
    if (slot === this.selectedSlot) return;
    this.selectedSlot = slot;
    this.sfx.play('click');
  }

  requestHeal(item: number): void {
    if (this.mode !== 'playing' || !this.joined || this.dropUIMode !== 'none' || this.ui.helpOpen) return;
    const own = this.own;
    if (!own || own.state !== ST_ACTIVE) return;
    if (own.vehId !== 0) { this.ui.toast("Can't heal while driving — press F to exit.", 'warn', 1400); return; }
    if (item === 1 && own.stim <= 0) { this.ui.toast('No stims.', 'warn', 1400); return; }
    if (item === 2 && own.medkits <= 0) { this.ui.toast('No medkits.', 'warn', 1400); return; }
    if (item === 3 && own.regen <= 0) { this.ui.toast('No regen drips.', 'warn', 1400); return; }
    if (item !== 1 && item !== 2 && item !== 3) return;
    if (own.hp >= MAX_HP - 0.5) { this.ui.toast('Already at full health.', 'info', 1400); return; }
    this.pending.heal = item;
    this.sendEdgeCommand();
  }

  /** Vote to skip the rest of the match once only bots are alive. */
  requestSkip(): void {
    if (this.mode !== 'playing' || !this.joined || !this.net.isOpen) return;
    if (!this.skipInfo.active || this.skipInfo.voted) return;
    this.sfx.play('click');
    const msg: SkipMsg = { t: 'skip' };
    this.net.send(msg);
  }

  toggleSound(): void {
    this.sfx.unlock();
    this.sfx.setMuted(!this.sfx.muted);
    this.ui.setSoundMuted(this.sfx.muted);
    if (!this.sfx.muted) this.sfx.play('click');
  }

  // ===================== Drop selection =====================

  private confirmDrop(): void {
    if (this.dropUIMode === 'none' || !this.dropMarker || !this.net.isOpen) return;
    const { x, y } = this.dropMarker;
    const msg: DropMsg = { t: 'drop', x: Math.round(x), y: Math.round(y) };
    this.net.send(msg);
    this.dropConfirmed = true;
    this.sfx.play('click');
    if (this.dropUIMode === 'choosing') {
      // Optimistically close the overlay; the drop starts as soon as the server processes it.
      this.dropUIMode = 'none';
      this.ui.setDropOverlay(false);
      this.dropSeenAt = performance.now();
    }
  }

  private moveDropMarker(dx: number, dy: number): void {
    if (this.dropUIMode === 'none') return;
    const base = this.dropMarker ?? { x: WORLD_W / 2, y: WORLD_H / 2 };
    this.dropMarker = {
      x: clamp(base.x + dx, 24, WORLD_W - 24),
      y: clamp(base.y + dy, 24, WORLD_H - 24),
    };
    this.dropConfirmed = false;
  }

  private randomDrop(): void {
    if (this.dropUIMode === 'none') return;
    const spots = this.map.hotspots;
    const base = spots[Math.floor(Math.random() * spots.length)];
    const x = clamp(base.x + (Math.random() - 0.5) * 140, 30, WORLD_W - 30);
    const y = clamp(base.y + (Math.random() - 0.5) * 140, 30, WORLD_H - 30);
    this.dropMarker = { x, y };
    this.dropConfirmed = false;
    this.sfx.play('click');
  }

  // ===================== Helpers for renderers =====================

  /** Own position is rendered from interpolated authoritative snapshots like every remote actor. */
  private ownVisual(now: number): { x: number; y: number } {
    const own = this.own;
    const out = this.ownVisualScratch;
    if (!own) { out.x = this.camX; out.y = this.camY; return out; }
    const snaps = this.snaps;
    if (snaps.length === 0) { out.x = own.x; out.y = own.y; return out; }
    const renderTick = this.renderMs(now) / TICK_MS;
    const pick = pickInterpFrame(snaps, renderTick, 2, this.framePick);
    if (pick.a < 0 || pick.b < 0) { out.x = own.x; out.y = own.y; return out; }
    const A = snaps[pick.a]!;
    const B = snaps[pick.b]!;
    const latest = snaps[snaps.length - 1]!;
    // Teleports (vehicle enter/exit, respawn, state change) snap to the latest authoritative
    // position instead of sliding across the jump over one interpolation tick.
    if (latest.ownEpoch !== A.ownEpoch || A.ownEpoch !== B.ownEpoch) {
      out.x = latest.ownX;
      out.y = latest.ownY;
      return out;
    }
    out.x = A.ownX + (B.ownX - A.ownX) * pick.alpha;
    out.y = A.ownY + (B.ownY - A.ownY) * pick.alpha;
    return out;
  }

  private heldWeapon(): number {
    const own = this.own;
    if (!own) return 0;
    return ownGun(own, this.selectedSlot);
  }

  /** Project snapshot-base timers/zone forward to the current server time for smooth HUD/render. */
  private projectOwn(own: OwnState, now: number): void {
    const base = this.ownWire;
    if (!base) return;
    const elapsed = Math.max(0, (now - this.serverOffset) - base.tick * TICK_MS);
    own.reloadMs = Math.max(0, base.reloadMs - elapsed);
    own.healMs = Math.max(0, base.healMs - elapsed);
    own.slowMs = Math.max(0, base.slowMs - elapsed);
    own.dropMs = Math.max(0, base.dropMs - elapsed);
    own.matchMs = Math.max(0, base.matchMs - elapsed);
    own.zoneMsLeft = Math.max(0, base.zoneMsLeft - elapsed);
    if (base.zoneShrink && base.zoneMsLeft > 0 && elapsed > 0) {
      const p = Math.min(1, elapsed / base.zoneMsLeft);
      own.zoneCx = base.zoneCx + (base.zoneTx - base.zoneCx) * p;
      own.zoneCy = base.zoneCy + (base.zoneTy - base.zoneCy) * p;
      own.zoneCr = base.zoneCr + (base.zoneTr - base.zoneCr) * p;
    } else {
      own.zoneCx = base.zoneCx;
      own.zoneCy = base.zoneCy;
      own.zoneCr = base.zoneCr;
    }
  }

  private viewZone(own: OwnState): { cx: number; cy: number; cr: number; tx: number; ty: number; tr: number } {
    const z = this.zoneScratch;
    z.cx = own.zoneCx; z.cy = own.zoneCy; z.cr = own.zoneCr;
    z.tx = own.zoneTx; z.ty = own.zoneTy; z.tr = own.zoneTr;
    return z;
  }

  // ===================== Frame update =====================

  update(now: number): void {
    const dtMs = Math.min(100, Math.max(0, now - (this.lastT || now)));
    const dt = dtMs / 1000;
    this.lastT = now;


    // Modal dialogs own keyboard focus; gameplay keys are suspended while one is open.
    this.input.setModal(
      this.ui.helpOpen || this.ui.connOpen || this.dropUIMode !== 'none' ||
      (this.own?.matchPhase === MP_ENDED && !!this.endInfo),
    );

    if (this.mode === 'landing') {
      // Attract mode camera: slow orbit around the island center.
      const t = now / 1000;
      this.camX = WORLD_W / 2 + Math.cos(t * 0.055) * 760;
      this.camY = WORLD_H / 2 + Math.sin(t * 0.043) * 520;
      this.zoom = clamp(Math.min(window.innerWidth / 1480, window.innerHeight / 860), 0.58, 1.3) * 1.05
        * (this.admin ? this.adminZoom : 1);
      this.fx.update(dt, this.renderMs(now));
      return;
    }

    if (!this.joined) {
      // Reconnect scheduling (paused while the tab is hidden/idle or the protocol is stale)
      if (this.wantPlay && !this.idleClosed && !this.protocolMismatch && this.reconnectAt > 0 && now >= this.reconnectAt) {
        this.connect();
      }
      this.fx.update(dt, this.renderMs(now));
      return;
    }

    const own = this.own;
    if (!own) {
      this.fx.update(dt, this.renderMs(now));
      return;
    }
    this.projectOwn(own, now);

    // Solo wait-for-players parks the server tick loop (and may let the DO hibernate): pause the
    // snapshot watchdog and keepalives while parked, then give the resumed loop one fresh window.
    const parked = own.matchPhase === MP_LOBBY && own.matchMs <= 0 && this.waitForPlayers;
    if (parked !== this.serverParked) {
      this.serverParked = parked;
      this.net.setPaused(parked);
      if (!parked) this.lastSnapAt = now;
    }
    if (parked) this.lastSnapAt = now;

    // Watchdog: the socket says it is open but snapshots stopped arriving -> reconnect.
    if (!this.serverParked && this.net.isOpen && now - this.lastSnapAt > 3500) {
      this.forceReconnect();
      return;
    }

    const vis = this.ownVisual(now);
    if (this.ownEpoch !== this.camEpoch) {
      this.camEpoch = this.ownEpoch;
      this.camX = vis.x;
      this.camY = vis.y;
      this.camReady = true;
    }

    // ---------- Drop overlay state machine ----------
    this.updateDropOverlay(now, own);

    // ---------- Camera ----------
    const tx = vis.x;
    const ty = vis.y;
    // Locked view distance: cover-fit the reference VIEW_LOCK_W × VIEW_LOCK_H rectangle. Wider
    // screens keep the full width and crop top/bottom; taller screens keep the full height and
    // crop the sides. The falling-in zoom-out is gone, and normal play snaps zoom on resize so
    // no window size or transition can expose more than the locked view.
    const baseZoom = lockedViewZoom(this.renderer.w, this.renderer.h);
    const desiredZoom = baseZoom * (this.admin ? this.adminZoom : 1);
    if (!this.camReady) {
      this.camReady = true;
      this.camX = tx;
      this.camY = ty;
      this.zoom = desiredZoom;
    } else {
      const camK = 1 - Math.exp(-dt * (own.state === ST_ACTIVE ? 10 : 6));
      this.camX += (tx - this.camX) * camK;
      this.camY += (ty - this.camY) * camK;
      if (this.admin) {
        const zoomK = 1 - Math.exp(-dt * 10);
        this.zoom += (desiredZoom - this.zoom) * zoomK;
      } else {
        this.zoom = baseZoom;
      }
    }

    // ---------- Aim from pointer (after the camera settles: same-frame cursor -> world ray) ----------
    this.updateAim(now);

    // ---------- Input-driven command generation (silent when idle) ----------
    if (this.inputEngaged()) {
      if (!this.wasEngaged && now - this.lastEdgeCmdAt > 1) {
        // First frame of a new movement/attack hold: send immediately instead of waiting for grid.
        this.generateCommand(now, true);
        this.flushOutbox();
        this.cmdAcc = 0;
      }
      this.cmdAcc += dtMs;
      if (this.cmdAcc > CMD_MS * 2) this.cmdAcc = CMD_MS;
      while (this.cmdAcc >= CMD_MS) {
        this.cmdAcc -= CMD_MS;
        this.generateCommand(now);
      }
      this.flushOutbox();
      this.wasEngaged = true;
    } else {
      if (this.wasEngaged) {
        // Release/stop: one final neutral command stops movement/attack and clears extrapolation.
        this.generateCommand(now, true);
        this.flushOutbox();
      }
      this.wasEngaged = false;
      this.cmdAcc = 0;
      // Mouse look and held-weapon changes are player input too: sync them when they change,
      // throttling look-only updates to the server tick rate (no stream while truly idle).
      if (own.state === ST_ACTIVE && own.matchPhase === MP_PLAYING) {
        const slot = own.vehId !== 0 ? 0 : this.selectedSlot;
        const aimQ = qAim16(qAng(this.aim));
        const slotChanged = slot !== this.lastCmdSlot;
        const aimChanged = aimQ !== this.lastCmdAim;
        if (slotChanged || (aimChanged && own.vehId === 0 && now - this.lastAimSyncAt >= TICK_MS)) {
          this.generateCommand(now, true);
          this.flushOutbox();
          this.lastAimSyncAt = now;
        }
      }
      this.flushOutbox();
    }

    // Continuous stamina prediction between snapshots (commands step it while engaged).
    if (own.state === ST_ACTIVE && own.matchPhase === MP_PLAYING) {
      if (!this.inputEngaged()) {
        const rec = stepStamina(this.predStamina, this.predExhausted, false, dt);
        this.predStamina = rec.stamina;
        this.predExhausted = rec.exhausted;
      }
    } else {
      this.predStamina = own.stamina;
      this.predExhausted = own.exhausted;
    }

    // ---------- Visual effects, prediction offset decay ----------
    this.fx.update(dt, this.renderMs(now));
    if (this.optHealType !== 0 && now >= this.optHealUntilAt) {
      if (this.optHealSfxPending) {
        this.sfx.play('heal');
        this.skipNextHealSfx = true;
      }
      this.optHealType = 0;
      this.optHealSfxPending = false;
    }
    if (own.state === ST_ACTIVE && own.vehId === 0 && this.dropUIMode === 'none') {
      this.tickOptimisticPickup(now, own, vis);
    }

    // ---------- Vignette ----------
    const hit = now < this.hitVignetteUntil;
    let inStorm = false;
    if (own.state === ST_ACTIVE && own.matchPhase === MP_PLAYING) {
      // Square storm: outside when either axis exceeds the half-side.
      inStorm = Math.max(Math.abs(vis.x - own.zoneCx), Math.abs(vis.y - own.zoneCy)) > own.zoneCr;
    }
    if (inStorm !== this.zoneVignette || hit || this.lastVignetteHit) {
      this.ui.setVignette(hit, inStorm);
      this.zoneVignette = inStorm;
      this.lastVignetteHit = hit;
    }

    // ---------- Periodic HUD / minimap updates ----------
    if (now - this.hudAt >= 80) {
      this.hudAt = now;
      if (this.dropUIMode === 'none' && !this.ui.connOpen) this.updateHud(own, vis, now);
    }
  }

  private lastVignetteHit = false;

  private updateDropOverlay(now: number, own: OwnState): void {
    let wanted: 'none' | 'lobby' | 'choosing' = 'none';
    if (own.matchPhase === MP_LOBBY && own.state === ST_QUEUED) wanted = 'lobby';
    else if (own.matchPhase === MP_PLAYING && own.state === ST_CHOOSING) wanted = 'choosing';

    let entered = false;
    if (wanted !== this.dropUIMode) {
      const prev = this.dropUIMode;
      this.dropUIMode = wanted;
      entered = wanted !== 'none';
      if (wanted !== 'none') {
        this.dropSeenAt = now;
        if (prev === 'none') {
          // Fresh prompt: keep a marker only if we already picked one for this match.
          if (wanted === 'lobby') {
            // Keep previously locked marker? It was cleared when the last match started.
            this.dropConfirmed = false;
          }
        }
        this.input.attackHeld = false;
        this.sfx.play('click');
        this.dropMapRect = null;
        this.dropMapAt = 0;
      } else {
        this.dropHover = null;
      }
    }
    if (this.dropUIMode === 'none') {
      this.ui.setDropOverlay(false);
      return;
    }
    const model = buildDropModel({
      mode: this.dropUIMode, now, dropSeenAt: this.dropSeenAt, waitForPlayers: this.waitForPlayers,
      ownMatchMs: own.matchMs, marker: this.dropMarker, confirmed: this.dropConfirmed, netOpen: this.net.isOpen,
    });
    this.ui.setDropOverlay(true, model);
    if (entered) {
      this.ui.syncDropMapSize();
      this.dropMapRect = null;
      this.dropMapAt = 0;
    }
    // 30 Hz redraw keeps the hover crosshair / drop pointer responsive without burning a full
    // 1040² raster every frame; static map cache is prewarmed during landing idle.
    if (now - this.dropMapAt >= 33) {
      this.dropMapAt = now;
      this.drawDropMap(own);
    }
  }

  private drawDropMap(own: OwnState): void {
    const zone = this.viewZone(own);
    const marks: MapDraw['marks'] = [];
    const showStorm = own.matchPhase === MP_PLAYING && this.dropUIMode === 'choosing';
    this.renderer.renderMap(this.ui.dropmap, {
      mode: 'drop',
      zone: showStorm ? zone : null,
      showStorm,
      showTarget: showStorm,
      marks,
      marker: this.dropMarker,
      hover: this.dropHover,
    });
  }

  /**
   * Send commands with adaptive pairing: one-shot edges, and movement/slot/sprint/attack
   * changes go out immediately; steady held commands (including auto-fire) hold for at most one
   * 30 Hz interval and pair with the next steady command. That halves steady frame rate without
   * delaying inputs, while the bit-packed delta encoder keeps each frame tiny.
   */
  private flushOutbox(): void {
    if (!this.net.isOpen) {
      this.cmdOutbox.length = 0;
      this.heldCmd = null;
      this.lastMadeCmd = null;
      this.forceSendNext = false;
      resetCmdEncodeState(this.cmdEnc);
      return;
    }
    while (this.cmdOutbox.length > 0) {
      const cmd = this.cmdOutbox.shift()!;
      const forceSend = this.forceSendNext;
      this.forceSendNext = false;
      const prev = this.lastMadeCmd;
      this.lastMadeCmd = cmd;
      const edge = cmd.buttons & (BTN_INTERACT | BTN_RELOAD | BTN_HEAL | BTN_VEHICLE | BTN_DROP);
      const changed = !prev || cmd.mx !== prev.mx || cmd.my !== prev.my || cmd.slot !== prev.slot
        || ((cmd.buttons ^ prev.buttons) & (BTN_SPRINT | BTN_ATTACK)) !== 0;
      if (edge !== 0 || changed || forceSend) {
        if (this.heldCmd) {
          this.net.sendBinary(encodeCmdFrame([this.heldCmd, cmd], this.cmdEnc));
          this.heldCmd = null;
        } else {
          this.net.sendBinary(encodeCmdFrame([cmd], this.cmdEnc));
        }
      } else if (this.heldCmd) {
        this.net.sendBinary(encodeCmdFrame([this.heldCmd, cmd], this.cmdEnc));
        this.heldCmd = null;
      } else {
        this.heldCmd = cmd;
      }
    }
  }

  /** True while the player is actively holding movement/attack or an action edge is pending. */
  private inputEngaged(): boolean {
    const own = this.own;
    if (!own || own.state !== ST_ACTIVE || own.matchPhase !== MP_PLAYING) return false;
    const mv = this.input.moveQuantized();
    if (mv.mx !== 0 || mv.my !== 0) return true;
    const driving = own.vehId !== 0;
    if (!driving && (this.input.attackHeld || this.attackLatch)) return true;
    if (this.pending.interact || this.pending.reload || this.pending.heal !== 0
      || this.pending.vehicle || this.pending.drop) return true;
    return false;
  }

  /** Immediately generate + send one command for a fresh edge press (attack, E/F/R/G/Z/X/C). */
  private sendEdgeCommand(): void {
    if (this.mode !== 'playing' || !this.joined || !this.net.isOpen) return;
    const own = this.own;
    if (!own || own.state !== ST_ACTIVE || own.matchPhase !== MP_PLAYING || this.dropUIMode !== 'none') return;
    const now = performance.now();
    this.updateAim(now);
    this.cmdAcc = 0;
    this.generateCommand(now, true);
    this.flushOutbox();
    this.lastEdgeCmdAt = now;
  }

  /** Same-frame cursor -> world aim ray (called from update and before immediate attack commands). */
  private updateAim(now: number): void {
    const own = this.own;
    if (!own || !this.input.pointerSeen || own.state !== ST_ACTIVE) return;
    const vis = this.ownVisual(now);
    const w = this.renderer.w;
    const h = this.renderer.h;
    const wx = this.camX + (this.input.pointerX - w / 2) / this.zoom;
    const wy = this.camY + (this.input.pointerY - h / 2) / this.zoom;
    this.aim = Math.atan2(wy - vis.y, wx - vis.x);
  }

  private generateCommand(now: number, immediate = false): void {
    const own = this.own;
    if (!own || !this.net.isOpen) return;
    const active = own.state === ST_ACTIVE && own.matchPhase === MP_PLAYING;
    if (!active) {
      // No commands while queued / parachuting / dead / spectating: saves requests and keeps
      // stale edge actions from firing when we become active again.
      this.pending = { interact: false, reload: false, heal: 0, vehicle: false, drop: false };
      this.localHealSeq = 0;
      this.localHealUntilT = 0;
      this.cmdOutbox.length = 0;
      this.heldCmd = null;
      this.lastMadeCmd = null;
      this.attackLatch = false;
      return;
    }
    const driving = own.vehId !== 0;
    const maxSlots = maxGunSlots(own.hasBag);
    this.seq++;
    if ((this.seq & 0xffff) === 0) this.seq++; // wire seq 0 means "no command yet"
    const seq = this.seq;
    const nowS = now / 1000;
    const mv = this.input.moveQuantized();
    const aimQ = qAng(this.aim);

    // Slot selection (3 gun slots, 4 with a Bag; driving forces fists).
    let slot = driving ? 0 : this.selectedSlot;
    if (!driving) {
      if (slot > maxSlots || (slot > 0 && !ownGun(own, slot))) slot = Math.min(own.slot, maxSlots);
      if (slot > maxSlots || (slot > 0 && !ownGun(own, slot))) slot = 0;
    }
    this.selectedSlot = slot;
    if (slot !== this.lastCmdSlot) {
      // Switching slots cancels any server-side reload, so drop our local reload lock as well.
      if (this.localNoFireUntilT > nowS) this.localNoFireUntilT = 0;
      this.lastCmdSlot = slot;
    }

    const wantAttack = active && !driving && (this.input.attackHeld || this.attackLatch);
    if (wantAttack) this.attackLatch = false;
    // Until the snapshot confirms the cast, a requested heal still blocks firing/sprinting
    // (the server processes the heal command before later attack commands, so they are refused).
    const healLocked = !driving && this.localHealSeq !== 0 && nowS < this.localHealUntilT;
    if (this.localHealSeq !== 0 && !healLocked) this.localHealSeq = 0;
    // Only stim/medkit casts lock actions; the regen drip (healType 3) leaves you free to act.
    const healing = active && !driving && (healLocksActions(own.healType) || healLocked);
    // A reload reported for a slot we are switching away from is about to be cancelled server-side.
    const reloading = active && !driving && (nowS < this.localNoFireUntilT || (own.reloadMs > 0 && own.slot === slot));

    // Sprint + stamina (same shared step as the server so prediction matches).
    // Fists can keep sprinting while punching (guns still cannot fire while sprinting).
    const wantSprint = active && !driving && this.input.sprint && (!wantAttack || slot === 0) && !healing;
    const stam = stepStamina(this.predStamina, this.predExhausted, wantSprint, CMD_DT);
    this.predStamina = stam.stamina;
    this.predExhausted = stam.exhausted;

    let buttons = 0;
    let droppedThisCmd = false;
    if (wantAttack) buttons |= BTN_ATTACK;
    if (wantSprint) buttons |= BTN_SPRINT;
    let arg = 0;
    if (this.pending.vehicle) { buttons |= BTN_VEHICLE; this.pending.vehicle = false; }
    if (driving) {
      // In a vehicle only throttle/steer (WASD) and the exit edge are sent; movement is
      // integrated server-side and rendered by interpolation.
      this.pending.interact = false;
      this.pending.reload = false;
      this.pending.heal = 0;
      this.pending.drop = false;
      this.localNoFireUntilT = 0;
    } else {
      if (this.pending.interact) {
        buttons |= BTN_INTERACT;
        this.pending.interact = false;
        // Picking a gun up puts it in the first empty slot (else the selected/1st slot) and
        // makes it ready to fire: mirror the server's target slot and clear that slot's cooldown.
        const target = pickupTargetSlot(ownGuns(own), own.hasBag, slot);
        this.localNextGunAt[target - 1] = 0;
        this.lastGunShotAt[target - 1] = 0;
      }
      if (this.pending.drop) {
        this.pending.drop = false;
        if (slot > 0) {
          buttons |= BTN_DROP; // drop the selected gun (mag rounds stay in reserve)
          droppedThisCmd = true;
          // Mirror dropGun: compact remaining gun cooldowns with the shared rule and switch to
          // the slot before the dropped one (skipping gaps, fists if none).
          const gunsAfter = ownGuns(own);
          compactSlots([this.localNextGunAt, this.lastGunShotAt], slot);
          compactSlots([gunsAfter], slot);
          this.selectedSlot = prevGunSlotAfterDrop(gunsAfter, slot);
        }
      }
      if (this.pending.reload) {
        buttons |= BTN_RELOAD;
        this.pending.reload = false;
        if (slot > 0) {
          const gi = slot - 1;
          const gunId = ownGun(own, slot);
          const def = gunId ? GUNS[gunId] : null;
          const mag = ownMags(own)[gi];
          if (def && mag < def.mag && this.reserveOf(own, def.ammo) > 0) {
            this.localNoFireUntilT = Math.max(this.localNoFireUntilT, nowS + def.reload * 0.92);
          }
        }
      }
      if (this.pending.heal) {
        arg = this.pending.heal;
        this.pending.heal = 0;
        if (arg >= 1 && arg <= 3) {
          buttons |= BTN_HEAL;
          // Optimistic cast bar + predicted completion cue until snapshots catch up.
          this.optHealType = arg;
          this.optHealSeq = seq;
          this.optHealUntilAt = now + HEAL_CAST_MS[arg];
          this.optHealConfirmed = false;
          this.optHealSfxPending = arg === 1 || arg === 2;
          this.skipNextHealSfx = false;
          // Regen (3) is non-blocking, so it gets no optimistic action lock.
          if (arg !== 3) {
            this.localHealSeq = seq;
            this.localHealUntilT = nowS + HEAL_CAST_MS[arg] / 1000;
          }
        }
      }
    }

    // Local firing feedback only; movement/position is server-authoritative and interpolated.
    if (active && !driving) {
      const gunId = ownGun(own, slot);
      const gun = gunId ? GUNS[gunId] : null;
      if (wantAttack && !healing && !reloading && !droppedThisCmd) {
        const ang = uqAng(aimQ);
        const vis = this.ownVisual(now);
        if (slot === 0) {
          if (nowS >= this.localNextAttackAt) {
            this.localNextAttackAt = nowS + FISTS.cd;
            this.lastSwingAt = now;
            this.lastLocalAttackAt = now;
            this.lastPunchRight = this.nextPunchRight;
            this.nextPunchRight = !this.nextPunchRight;
            this.sfx.play('fists');
            this.fx.ring(vis.x + Math.cos(ang) * 34, vis.y + Math.sin(ang) * 34, 'rgba(232,236,240,0.5)', 6, 0.18);
          }
        } else if (gun) {
          const gi = slot - 1;
          // Each gun slot has its own between-shots delay: switching to a fresh loaded gun fires
          // immediately; switching back waits only for the remaining cooldown of that slot.
          if (nowS >= (this.localNextGunAt[gi] ?? 0)) {
            if (this.predMags[gi] <= 0) {
              if (this.reserveOf(own, gun.ammo) > 0) {
                this.localNoFireUntilT = nowS + gun.reload * 0.92;
              } else if (now - this.lastEmptySfxAt > 350) {
                this.lastEmptySfxAt = now;
                this.sfx.play('empty');
              }
            } else {
              this.localNextGunAt[gi] = nowS + gun.rate;
              this.predMags[gi]--;
              this.lastGunShotAt[gi] = now;
              this.pendingPred.set(seq, gi);
              const mz = gunMuzzleDist(gunId);
              const mx = vis.x + Math.cos(ang) * mz;
              const my = vis.y + Math.sin(ang) * mz;
              // Local muzzle flash + immediate tracer; the server `sh` echo later adopts this
              // tracer by command seq, and `px` still corrects the impact point.
              this.fx.localShot(gunId, mx, my, ang, seq, this.renderMs(now));
              this.lastLocalAttackAt = now;
              const sName = gunSfx(gunId);
              if (sName) this.sfx.play(sName);
              if (this.predMags[gi] <= 0 && this.reserveOf(own, gun.ammo) > 0) {
                this.localNoFireUntilT = nowS + gun.reload * 0.92;
              }
            }
          }
        }
      }
    }

    if (immediate) this.forceSendNext = true;
    this.lastCmdAim = qAim16(aimQ);
    this.lastCmdSlot = slot;
    this.cmdOutbox.push({ seq, mx: mv.mx, my: mv.my, aim: aimQ, buttons, slot, arg });
  }

  private reserveOf(own: OwnState, ammo: AmmoKey): number {
    return ammo === 'light' ? own.reserveLight : ammo === 'heavy' ? own.reserveHeavy : own.reserveShells;
  }

  /** Show a nearby auto-pickup item's gain immediately; snapshots suppress the duplicate later. */
  private tickOptimisticPickup(now: number, own: OwnState, vis: { x: number; y: number }): void {
    if (this.optPickup.expireAt > 0 && now > this.optPickup.expireAt) {
      this.optPickup = { light: 0, heavy: 0, shells: 0, stim: 0, medkits: 0, regen: 0, armor: 0, bag: false, expireAt: 0 };
    }
    for (const [id, at] of this.optPickupSeen) if (now - at > 700) this.optPickupSeen.delete(id);
    let line = 0;
    for (const l of this.lootState.values()) {
      if (l.kind < LOOT.AMMO_LIGHT) continue;
      if (this.optPickupSeen.has(l.id)) continue;
      const dx = l.x - vis.x;
      const dy = l.y - vis.y;
      if (dx * dx + dy * dy > 36 * 36) continue;
      let text = '';
      let color = '#ffffff';
      if (l.kind >= LOOT.AMMO_LIGHT && l.kind <= LOOT.AMMO_SHELLS) {
        const key = l.kind === LOOT.AMMO_LIGHT ? 'light' : l.kind === LOOT.AMMO_HEAVY ? 'heavy' : 'shells';
        const gain = Math.min(l.qty, AMMO_CAP[key] - this.reserveOf(own, key));
        if (gain <= 0) continue;
        this.optPickup[key] += gain;
        text = key === 'light' ? `+${gain} Light Ammo` : key === 'heavy' ? `+${gain} Heavy Ammo` : `+${gain} Shells`;
      } else if (l.kind === LOOT.STIM || l.kind === LOOT.MEDKIT || l.kind === LOOT.REGEN) {
        const item = l.kind - LOOT.STIM + 1;
        const cur = item === 1 ? own.stim : item === 2 ? own.medkits : own.regen;
        const gain = Math.min(l.qty, HEAL_CAP[item] - cur);
        if (gain <= 0) continue;
        if (item === 1) { this.optPickup.stim += gain; text = `+${gain} Stim${gain > 1 ? 's' : ''}`; }
        else if (item === 2) { this.optPickup.medkits += gain; text = `+${gain} Medkit${gain > 1 ? 's' : ''}`; }
        else { this.optPickup.regen += gain; text = `+${gain} Regen drip${gain > 1 ? 's' : ''}`; }
      } else if (l.kind === LOOT.BAG) {
        if (own.hasBag) continue;
        this.optPickup.bag = true;
        text = '+ Bag — slot 4 unlocked';
      } else if (l.kind >= LOOT.ARMOR_T1 && l.kind <= LOOT.ARMOR_T3) {
        const def = ARMOR_DEFS.find((d) => d.kind === l.kind);
        if (!def || own.armor >= MAX_ARMOR - 0.01) continue;
        const gain = Math.min(def.add, MAX_ARMOR - own.armor);
        this.optPickup.armor += gain;
        text = `+ ${def.name} (${Math.round(own.armor + gain)} armor)`;
        color = '#bfe1ee';
      } else {
        continue;
      }
      this.optPickupSeen.set(l.id, now);
      this.optPickup.expireAt = now + 450;
      this.fx.floatText(text, vis.x, vis.y - 84 - 26 * line++, color, 22);
      if (now - this.lastOptPickupSfxAt > 150) {
        this.lastOptPickupSfxAt = now;
        this.sfx.play('pickup');
        this.fx.ring(vis.x, vis.y, 'rgba(255,255,255,0.65)', 18, 0.32);
      }
    }
  }

  /** Displayed heal cast state: optimistic until the server snapshot confirms or refuses it. */
  private healDisplay(own: OwnState, now: number): { type: number; ms: number } {
    if (own.healType === 0 && this.optHealType !== 0 && now < this.optHealUntilAt) {
      return { type: this.optHealType, ms: Math.max(0, this.optHealUntilAt - now) };
    }
    return { type: own.healType, ms: own.healMs };
  }

  private updateHud(own: OwnState, vis: { x: number; y: number }, now = performance.now()): void {
    // Zone label + progress
    let zoneLabel: string;
    let zoneProgress = 0;
    const zp = ZONE_PHASES[Math.min(own.zonePhase, ZONE_PHASES.length - 1)];
    if (own.matchPhase === MP_LOBBY) {
      zoneLabel = 'Waiting for the drop…';
    } else if (own.matchPhase === MP_ENDED) {
      zoneLabel = 'Match over';
    } else if (own.zoneShrink) {
      zoneLabel = `Storm closing · ${formatTime(own.zoneMsLeft)}`;
      const shrinkTotal = this.zoneShrinkTotalMs > 0 ? this.zoneShrinkTotalMs : Math.max(1, own.zoneMsLeft);
      zoneProgress = 1 - clamp(own.zoneMsLeft / shrinkTotal, 0, 1);
    } else if (own.zoneMsLeft <= 0) {
      zoneLabel = 'Final storm — nowhere is safe!';
      zoneProgress = 1;
    } else {
      zoneLabel = `Zone ${own.zonePhase + 1} closes in ${formatTime(own.zoneMsLeft)}`;
      zoneProgress = 1 - clamp(own.zoneMsLeft / zp.waitMs, 0, 1);
    }
    // Current active weapon / mags: show optimistic local values while active.
    const active = own.state === ST_ACTIVE;
    const slotForHud = active ? this.selectedSlot : own.slot;
    const mags: [number, number, number, number] = active
      ? [this.predMags[0], this.predMags[1], this.predMags[2], this.predMags[3]]
      : ownMags(own);
    const gunNow = slotForHud > 0 ? ownGun(own, slotForHud) : 0;
    const gunDef = gunNow ? GUNS[gunNow] : null;
    const reloadMs = active ? own.reloadMs : 0;
    const reloadTotalMs = gunDef ? gunDef.reload * 1000 : 0;
    const shownHeal = this.healDisplay(own, now);
    const healTotalMs = shownHeal.type >= 1 && shownHeal.type <= 3 ? HEAL_CAST_MS[shownHeal.type] : 0;
    const optItem = own.healType === 0 && this.optHealType !== 0 && now < this.optHealUntilAt ? this.optHealType : 0;
    const shownStim = Math.max(0, own.stim - (optItem === 1 ? 1 : 0));
    const shownMedkits = Math.max(0, own.medkits - (optItem === 2 ? 1 : 0));
    const shownRegen = Math.max(0, own.regen - (optItem === 3 ? 1 : 0));

    let spectating: string | null = null;
    if (own.state === ST_DEAD && own.matchPhase === MP_PLAYING) {
      spectating = this.skipInfo.active ? 'Eliminated — only bots remain.' : 'Spectating';
    } else if (own.state === ST_QUEUED && own.matchPhase === MP_PLAYING && this.dropUIMode === 'none') {
      spectating = 'Joined late — spectating';
    } else if (own.matchPhase === MP_ENDED && !this.endInfo && this.dropUIMode === 'none') {
      spectating = 'Match over';
    }
    const inWorld = own.state === ST_ACTIVE || own.state === ST_DROPPING;

    const driving = own.vehId !== 0;
    const staminaNow = active ? this.predStamina : own.stamina;
    const exhaustedNow = active && !driving ? this.predExhausted : own.exhausted;
    this.ui.updateHud({
      kills: own.kills, alive: own.aliveCount, total: Math.max(own.actors, own.aliveCount),
      slot: slotForHud, guns: ownGuns(own), mags, hasBag: own.hasBag, stamina: staminaNow, exhausted: exhaustedNow,
      reserves: { light: own.reserveLight, heavy: own.reserveHeavy, shells: own.reserveShells },
      stim: shownStim, medkits: shownMedkits, regen: shownRegen,
      reloadMs, reloadTotalMs, healType: shownHeal.type, healMs: shownHeal.ms, healTotalMs,
      zoneLabel, zoneTimer: formatTime(Math.max(0, own.zoneMsLeft)),
      roundText: own.matchPhase === MP_LOBBY ? 'waiting for players' : '',
      zoneProgress: own.matchPhase === MP_PLAYING ? zoneProgress : 0,
      spectating, playing: own.matchPhase === MP_PLAYING, inWorld, driving,
    });

    // Pickup / vehicle prompt
    let prompt: string | null = null;
    let promptKey = 'E';
    if (active && this.dropUIMode === 'none') {
      const latest = this.snaps.length ? this.snaps[this.snaps.length - 1] : null;
      const vehs = latest ? latest.vehicles : [];
      if (own.vehId !== 0) {
        let v: VehicleRec | undefined;
        for (const q of vehs) if (q.id === own.vehId) { v = q; break; }
        prompt = `Exit ${v ? VEHICLES[v.type]?.name ?? 'vehicle' : 'vehicle'}`;
        promptKey = 'F';
      } else {
        let bestV: VehicleRec | null = null;
        let bestVD = VEHICLE_REACH;
        for (const v of vehs) {
          if (v.driverId !== 0) continue;
          const d = vehicleBoxDist(v.type, v, vis.x, vis.y);
          if (d <= bestVD) { bestVD = d; bestV = v; }
        }
        if (bestV) {
          prompt = `Drive ${VEHICLES[bestV.type]?.name ?? 'vehicle'}`;
          promptKey = 'F';
        } else {
          let best: LootRec | null = null;
          let bestD2 = INTERACT_RADIUS * INTERACT_RADIUS;
          for (const l of latest ? latest.loot : []) {
            if (l.kind < 1 || l.kind > GUN_COUNT) continue;
            const dx = l.x - vis.x;
            const dy = l.y - vis.y;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2) { bestD2 = d2; best = l; }
          }
          if (best) {
            const name = GUNS[best.kind]?.name ?? 'Gun';
            const maxSlots2 = maxGunSlots(own.hasBag);
            let full = true;
            for (let sl = 1; sl <= maxSlots2; sl++) if (!ownGun(own, sl)) { full = false; break; }
            if (full) {
              const replaceSlot = this.selectedSlot > 0 && this.selectedSlot <= maxSlots2 ? this.selectedSlot : 1;
              const oldName = GUNS[ownGun(own, replaceSlot)]?.name;
              prompt = `Pick up ${name} (replaces ${oldName ?? 'gun'})`;
            } else {
              prompt = `Pick up ${name}`;
            }
          }
        }
      }
    }
    this.ui.setPrompt(prompt, promptKey);

    // "Skip bots" vote button (only while every remaining fighter is a bot)
    const skipOn = own.matchPhase === MP_PLAYING && this.skipInfo.active;
    this.ui.setSkip(skipOn, this.skipInfo.votes, this.skipInfo.need, this.skipInfo.voted, this.net.isOpen);

    // Leaderboard (only rebuilt when a fresh table arrives)
    if (this.lbRows !== this.lastLb) {
      this.lastLb = this.lbRows;
      const rows = this.lbRows.map((r) => ({
        id: r.i, name: this.displayNameFor(r.i, r.n ?? ''), kills: r.k, alive: r.a, self: r.i === this.myId,
      }));
      this.ui.updateLeaderboard(rows);
    }

    // End overlay for everyone who received the `end` event (participants + late spectators) until
    // the next lobby opens (players are opted into the next match automatically).
    if (own.matchPhase === MP_ENDED && this.endInfo) {
      const e = this.endInfo;
      const displayWinner = e.winTeam ? e.wname : this.displayNameFor(e.wid, e.wname);
      this.ui.setEndOverlay(true, buildEndModel({
        win: e.win, winTeam: e.winTeam, wid: e.wid, displayWinner, kills: e.kills, played: e.played,
        placement: e.placement, actors: e.actors, yourKills: e.yourKills, dealt: e.dealt, survivedMs: e.survivedMs,
        matchMs: own.matchMs, careerWins: this.career.wins, careerKills: this.career.kills,
      }));
    } else {
      this.ui.setEndOverlay(false);
    }
  }

  // ===================== Rendering =====================

  render(now: number): void {
    const own = this.own;
    // Landing / no-own attract scene: real 30 fps time gate (not alternate-rAF, which renders
    // 72 fps on a 144 Hz panel). Drop/connection modals cover the world, so skip world/minimap
    // draws entirely and leave the scrim over the last frame; the drop map redraws at 30 Hz.
    if (this.mode === 'landing' || !own) {
      if (this.ui.connOpen) return;
      if (now - this.lastSceneDrawAt < 32) return;
      this.lastSceneDrawAt = now;
      const landing = this.mode === 'landing';
      this.renderer.drawWorld({
        now, renderMs: now, camX: landing ? this.camX : WORLD_W / 2, camY: landing ? this.camY : WORLD_H / 2, zoom: landing ? this.zoom : 1,
        me: null, actors: [], loot: [], vehicles: [],
        zone: { cx: WORLD_W / 2, cy: WORLD_H / 2, cr: ZONE_START_R, tx: WORLD_W / 2, ty: WORLD_H / 2, tr: ZONE_START_R },
        showStorm: false, showZoneTarget: false, aimRing: null, hitmarker: null,
      });
      return;
    }
    if (this.dropUIMode !== 'none' || this.ui.connOpen) return;

    const vis = this.ownVisual(now);
    const renderMs = this.renderMs(now);
    const actors = this.buildActorViews(renderMs);
    this.lastViewActors = actors;
    const zone = this.viewZone(own);
    const showStorm = own.matchPhase === MP_PLAYING || own.matchPhase === MP_ENDED;
    const showZoneTarget = own.matchPhase === MP_PLAYING && (Math.abs(own.zoneTr - own.zoneCr) > 1 || own.zoneTr <= 0 || own.zoneShrink);

    let me: MeView | null = null;
    if (own.state === ST_ACTIVE || own.state === ST_DROPPING) {
      const dropping = own.state === ST_DROPPING;
      const gunId = this.heldWeapon();
      const gunDef = gunId ? GUNS[gunId] : null;
      const reloadMs = own.reloadMs;
      const magNow = gunDef && this.selectedSlot > 0 ? (this.predMags[this.selectedSlot - 1] ?? 0) : 0;
      const m = this.meScratch;
      m.id = this.myId; m.name = this.displayNameFor(this.myId, this.myName);
      m.x = vis.x; m.y = vis.y; m.ang = dropping ? Math.PI / 2 : this.aim;
      m.state = own.state; m.dropMs = own.dropMs; m.dropTotalMs = DROP_MS;
      m.weapon = dropping ? 0 : gunId;
      m.skin = this.skin;
      m.vehicleId = own.vehId;
      m.hpFrac = clamp(own.hp / MAX_HP, 0, 1); m.armorFrac = clamp(own.armor / MAX_ARMOR, 0, 1);
      m.ammoFrac = !dropping && gunDef ? clamp(magNow / gunDef.mag, 0, 1) : 0;
      m.reloadFrac = reloadMs > 0 && gunDef ? clamp(1 - reloadMs / (gunDef.reload * 1000), 0, 1) : 0;
      const shownHeal = this.healDisplay(own, now);
      m.healFrac = shownHeal.type > 0 && shownHeal.type <= 3 ? clamp(1 - shownHeal.ms / HEAL_CAST_MS[shownHeal.type], 0, 1) : 0;
      m.healType = shownHeal.type;
      m.swingAge = (now - this.lastSwingAt) / 1000;
      m.punchRight = this.lastPunchRight;
      m.hitAge = (now - this.lastOwnHitAt) / 1000;
      m.slowed = own.slowMs > 0;
      me = m;
    }

    const latestSnap = this.snaps.length ? this.snaps[this.snaps.length - 1] : null;
    const vehicles = this.buildVehicleViews(renderMs);
    // Between-shots loading ring around the crosshair for slow-firing guns (Deagle/Nova/AWP).
    let aimRing: WorldView['aimRing'] = null;
    if (me && own.state === ST_ACTIVE && own.vehId === 0 && this.input.pointerSeen) {
      const heldId = this.heldWeapon();
      const heldDef = heldId ? GUNS[heldId] : null;
      const heldSlot = this.selectedSlot;
      const shotAt = heldSlot > 0 ? this.lastGunShotAt[heldSlot - 1] ?? 0 : 0;
      if (heldDef && heldSlot > 0 && shotAt > 0 && heldDef.rate >= AIM_RING_MIN_RATE) {
        const elapsed = now - shotAt;
        if (elapsed >= 0 && elapsed < heldDef.rate * 1000) {
          const ring = this.aimRingScratch;
          ring.x = this.input.pointerX; ring.y = this.input.pointerY; ring.frac = elapsed / (heldDef.rate * 1000);
          aimRing = ring;
        }
      }
    }
    const view = this.worldViewScratch;
    view.now = now; view.renderMs = renderMs; view.camX = this.camX; view.camY = this.camY; view.zoom = this.zoom;
    view.me = me; view.actors = actors; view.loot = latestSnap ? latestSnap.loot : []; view.vehicles = vehicles;
    view.zone = zone; view.showStorm = showStorm;
    view.showZoneTarget = showStorm; view.aimRing = aimRing;
    const hmAge = (now - this.hitmarkerAt) / 1000;
    view.hitmarker = hmAge >= 0 && hmAge < 0.18
      ? { x: this.input.pointerX, y: this.input.pointerY, age: hmAge }
      : null;
    this.renderer.drawWorld(view);

    // Minimap at ~15 Hz
    if (now - this.mapAt >= 66) {
      this.mapAt = now;
      const marks = this.mapMarks;
      marks.length = 0;
      if (me) marks.push({ x: me.x, y: me.y, color: '#ff5a3c', self: true, ang: me.ang });
      else marks.push({ x: own.x, y: own.y, color: '#ff5a3c', self: true });
      for (let i = 0; i < actors.length; i++) {
        const a = actors[i]!;
        const ally = this.isTeammate(a.id);
        marks.push({ x: a.x, y: a.y, color: ally ? '#5f9ad2' : a.color, ally });
      }
      this.renderer.renderMap(this.ui.minimap, {
        mode: 'mini', zone, showStorm: showStorm, showTarget: showZoneTarget && this.dropUIMode === 'none',
        marks, marker: null, hover: null,
      });
    }
  }

  /** True when `id` belongs to this player's non-empty clan tag (and is not this player). */
  private isTeammate(id: number): boolean {
    return this.myTeam !== '' && id !== this.myId && this.teams.get(id) === this.myTeam;
  }

  /** Nickname line used in-world and in feeds: `[TAG] Name` when the actor has a clan tag. */
  private displayNameFor(id: number, fallback: string): string {
    const name = this.roster.get(id) ?? fallback;
    return formatNickname(name, this.teams.get(id) ?? '');
  }

  /** Server-timeline render clock (ms): remote actors, bullets and hit feedback all use it. */
  private renderMs(now: number): number {
    return now - this.serverOffset - this.interpDelayMs;
  }

  /** Tick at which a just-received server event was emitted (authoritative tick when present). */
  private eventTick(ev: { tick?: number }, now: number): number {
    return typeof ev.tick === 'number' && Number.isFinite(ev.tick)
      ? ev.tick
      : eventTickAt(now, this.serverOffset, TICK_MS);
  }

  /** Remote vehicles + drivers interpolate on the same tick timeline as players (not 20 Hz steps). */
  private buildVehicleViews(renderMs: number): VehicleRec[] {
    const out = this.vehicleViewsOut;
    out.length = 0;
    const snaps = this.snaps;
    const n = snaps.length;
    if (n === 0) return out;
    const renderTick = renderMs / TICK_MS;
    const pick = pickInterpFrame(snaps, renderTick, 2, this.framePick);
    if (pick.a < 0 || pick.b < 0) return out;
    const A = snaps[pick.a]!;
    const B = snaps[pick.b]!;
    const same = pick.a === pick.b;
    const byId = this.vehicleById;
    byId.clear();
    if (!same) for (let i = 0; i < A.vehicles.length; i++) byId.set(A.vehicles[i]!.id, A.vehicles[i]!);
    const alpha = pick.alpha;
    for (let i = 0; i < B.vehicles.length; i++) {
      const b = B.vehicles[i]!;
      const a = same ? b : byId.get(b.id);
      const v = this.vehiclePool[i] ?? (this.vehiclePool[i] = { id: 0, type: 0, x: 0, y: 0, ang: 0, speed: 0, driverId: 0 });
      v.id = b.id; v.type = b.type; v.speed = b.speed; v.driverId = b.driverId;
      if (a) {
        if (Math.hypot(b.x - a.x, b.y - a.y) > 50) {
          v.x = b.x; v.y = b.y; v.ang = b.ang;
        } else {
          v.x = a.x + (b.x - a.x) * alpha;
          v.y = a.y + (b.y - a.y) * alpha;
          v.ang = angleLerp(a.ang, b.ang, alpha);
        }
      } else {
        v.x = b.x; v.y = b.y; v.ang = b.ang;
      }
      out.push(v);
    }
    return out;
  }

  private buildActorViews(renderMs: number): ActorView[] {
    const out = this.actorViewsOut;
    out.length = 0;
    const snaps = this.snaps;
    if (snaps.length === 0) return out;
    const renderTick = renderMs / TICK_MS;
    const pick = pickInterpFrame(snaps, renderTick, 2, this.framePick);
    if (pick.a < 0 || pick.b < 0) return out;
    const A = snaps[pick.a]!;
    const B = snaps[pick.b]!;
    const alpha = pick.alpha;
    const nearest = alpha >= 0.5;
    const nowLocal = performance.now();
    for (let i = 0; i < B.players.length; i++) {
      const b = B.players[i]!;
      this.pushActorView(out, b.id, A.byId.get(b.id), b, alpha, nearest, renderMs, nowLocal);
    }
    // Actors missing from B (killed / left the AOI between the two snapshots) stay at their last
    // spot through the blend so they vanish at B's tick instead of a frame early.
    for (let i = 0; i < A.players.length; i++) {
      const a = A.players[i]!;
      if (!B.byId.has(a.id)) this.pushActorView(out, a.id, a, undefined, alpha, nearest, renderMs, nowLocal);
    }
    return out;
  }

  private pushActorView(
    out: ActorView[], id: number, a: PlayerRec | undefined, b: PlayerRec | undefined,
    alpha: number, nearest: boolean, renderMs: number, nowLocal: number,
  ): void {
    if (id === this.myId) return;
    const cur = nearest ? (a ?? b)! : (b ?? a)!;
    let x = cur.x;
    let y = cur.y;
    let ang = cur.ang;
    if (a && b) {
      if (Math.hypot(b.x - a.x, b.y - a.y) > 50) {
        // Teleport (vehicle enter/exit): snap instead of sliding.
        x = b.x; y = b.y; ang = b.ang;
      } else {
        x = a.x + (b.x - a.x) * alpha;
        y = a.y + (b.y - a.y) * alpha;
        ang = angleLerp(a.ang, b.ang, alpha);
      }
    }
    let dropProgress = 1;
    if (cur.state === PLAYER_ST_DROPPING) {
      const seen = this.dropSeen.get(id) ?? nowLocal;
      dropProgress = clamp((nowLocal - seen) / DROP_MS, 0, 1);
    }
    const sw = this.fx.remoteSwings.get(id);
    const flash = this.fx.hitFlashes.get(id);
    const idx = out.length;
    const v = this.actorPool[idx] ?? (this.actorPool[idx] = {} as ActorView);
    v.id = id;
    v.name = this.displayNameFor(id, `Foe${id}`);
    v.x = x; v.y = y; v.ang = ang;
    v.hpFrac = cur.hpFrac; v.armorFrac = cur.armorFrac;
    v.state = cur.state === PLAYER_ST_DROPPING ? 1 : 2;
    v.weapon = cur.weapon;
    v.slowed = cur.slowed;
    v.punchRight = this.fx.remoteSwingRight.get(id) ?? true;
    v.dropProgress = dropProgress;
    v.color = playerColor(id);
    v.skin = this.skinsById.get(id) ?? DEFAULT_SKIN;
    v.hitAge = flash === undefined ? -1 : (renderMs - flash) / 1000;
    v.swingAge = sw === undefined ? 99 : (renderMs - sw) / 1000;
    out.push(v);
  }}
