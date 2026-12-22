// DOM overlay & HUD management in the Foes.io look. Updates are diffed so the HUD stays cheap.

import { FISTS, GUNS, type AmmoKey } from '../shared/config';
import { SKIN_PARTS, cycleSkinPart, selectBodySkin, setSkinPart, type Skin } from '../shared/skin';
import { paintSkinPreview } from './avatar';
import { getWeaponSilhouette, paintWeaponSlot } from './sprites';
import { loadStore } from './store';
import type { DropUiModel, EndUiModel } from './model';

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const e = document.getElementById(id);
  if (!e) throw new Error(`Missing element #${id}`);
  return e as T;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

export interface HudModel {
  kills: number;
  alive: number;
  total: number;
  slot: number;
  guns: [number, number, number, number];
  mags: [number, number, number, number];
  hasBag: boolean;
  stamina: number;
  exhausted: boolean;
  reserves: Record<AmmoKey, number>;
  stim: number;
  medkits: number;
  regen: number;
  reloadMs: number;
  reloadTotalMs: number;
  healType: number;
  healMs: number;
  healTotalMs: number;
  zoneLabel: string;
  zoneTimer: string;
  roundText: string;
  zoneProgress: number; // 0..1
  spectating: string | null;
  playing: boolean;
  inWorld: boolean;
  driving?: boolean;
}

const KILL_STREAKS = [
  'ENEMY KILLED', 'DOUBLE KILL', 'TRIPLE KILL', 'QUAD KILL', 'PENTA KILL', 'ULTRA KILL',
  'MEGA KILL', 'OCTA KILL', 'SUPER KILL', 'DECA KILL', 'SLAUGHTER', 'GODLIKE',
];

export class UI {
  // Landing
  readonly landing = el('landing');
  readonly topControls = el('top-controls');
  readonly teamInput = el<HTMLInputElement>('team-input');
  readonly nameInput = el<HTMLInputElement>('name-input');
  readonly playForm = el<HTMLFormElement>('play-form');
  readonly btnPlay = el<HTMLButtonElement>('btn-play');
  readonly landingStatus = el('landing-status');
  readonly landingLegend = el('landing-legend');
  // HUD
  readonly hud = el('hud');
  readonly btnSound = el<HTMLButtonElement>('btn-sound');
  readonly btnAdmin = el<HTMLButtonElement>('btn-admin');
  readonly btnProfile = el<HTMLButtonElement>('btn-profile');
  readonly adminPanel = el('admin-panel');
  readonly adminForm = el<HTMLFormElement>('admin-form');
  readonly adminPassword = el<HTMLInputElement>('admin-password');
  readonly adminActive = el('admin-active');
  readonly adminHint = el('admin-hint');
  readonly adminError = el('admin-error');
  readonly btnAdminOff = el<HTMLButtonElement>('btn-admin-off');
  readonly btnAdminInvuln = el<HTMLButtonElement>('btn-admin-invuln');
  readonly adminZoomValue = el('admin-zoom');
  readonly btnAdminZoomOut = el<HTMLButtonElement>('btn-admin-zoom-out');
  readonly btnAdminZoomIn = el<HTMLButtonElement>('btn-admin-zoom-in');
  readonly btnAdminZoomReset = el<HTMLButtonElement>('btn-admin-zoom-reset');
  readonly btnAdminKit = el<HTMLButtonElement>('btn-admin-kit');
  readonly btnAdminRefill = el<HTMLButtonElement>('btn-admin-refill');
  readonly btnAdminTeleport = el<HTMLButtonElement>('btn-admin-tp');
  readonly btnAdminStorm = el<HTMLButtonElement>('btn-admin-storm');
  readonly aliveCount = el('alive-count');
  readonly totalCount = el('total-count');
  readonly killCount = el('kill-count');
  readonly killLabel = el('kill-label');
  readonly aliveChip = el('alive-chip');
  readonly zoneText = el('zone-text');
  readonly zoneTimer = el('zone-timer');
  readonly zoneProgress = el('zone-progress');
  readonly roundTimer = el('round-timer');
  readonly killBanner = el('kill-banner');
  readonly killBannerTitle = el('kill-banner-title');
  readonly killBannerSub = el('kill-banner-sub');
  readonly killfeed = el('killfeed');
  readonly lbList = el('lb-list');
  readonly spectateBar = el('spectate-bar');
  readonly spectateText = el('spectate-text');
  readonly prompt = el('prompt');
  readonly promptText = el('prompt-text');
  readonly promptKey = el('prompt-key');
  readonly toastWrap = el('toast-wrap');
  readonly castBar = el('cast-bar');
  readonly castFill = el('cast-fill');
  readonly castLabel = el('cast-label');
  readonly weapons = el('weapons');
  readonly ammoBox = el('ammo-box');
  readonly ammoText = el('ammo-text');
  readonly ammoMag = el('ammo-mag');
  readonly ammoRes = el('ammo-res');
  readonly ammoType = el('ammo-type');
  readonly staminaBar = el('stamina-bar');
  readonly staminaFill = el('stamina-fill');
  readonly staminaText = el('stamina-text');
  readonly medStim = el<HTMLButtonElement>('med-stim');
  readonly medMedkit = el<HTMLButtonElement>('med-medkit');
  readonly medRegen = el<HTMLButtonElement>('med-regen');
  readonly stimCount = el('stim-count');
  readonly medkitCount = el('medkit-count');
  readonly regenCount = el('regen-count');
  readonly btnSkip = el<HTMLButtonElement>('btn-skip');
  readonly btnExitLobby = el<HTMLButtonElement>('btn-exit-lobby');
  // Landing skin editor
  readonly skinPreview = el<HTMLCanvasElement>('skin-preview');
  readonly skinRows = el('skin-rows');
  readonly minimap = el<HTMLCanvasElement>('minimap');
  readonly roomTag = el('room-tag');
  readonly vignette = el('vignette');
  // Overlays
  readonly dropOverlay = el('drop-overlay');
  readonly dropCard = el('drop-card');
  readonly dropTitle = el('drop-title');
  readonly dropSub = el('drop-sub');
  readonly dropTimerLabel = el('drop-timer-label');
  readonly dropTimer = el('drop-timer');
  readonly dropTimerBox = this.dropTimer.parentElement as HTMLElement;
  readonly dropChoice = el('drop-choice');
  readonly dropWaitRow = el('drop-wait-row');
  readonly dropWaitToggle = el<HTMLInputElement>('drop-wait-toggle');
  readonly dropWaitStatus = el('drop-wait-status');
  readonly btnDropConfirm = el<HTMLButtonElement>('btn-drop-confirm');
  readonly btnDropRandom = el<HTMLButtonElement>('btn-drop-random');
  readonly dropmap = el<HTMLCanvasElement>('dropmap');
  readonly endOverlay = el('end-overlay');
  readonly endCard = el('end-card');
  readonly endProgress = el('end-progress');
  readonly endRank = el('end-rank');
  readonly endTitle = el('end-title');
  readonly endSub = el('end-sub');
  readonly endStats = el('end-stats');
  readonly endTimer = el('end-timer');
  readonly skinPickerOverlay = el('skin-picker-overlay');
  readonly skinPickerCard = el('skin-picker-card');
  readonly skinPickerTitle = el('skin-picker-title');
  readonly skinPickerGrid = el('skin-picker-grid');
  readonly btnSkinPickerClose = el<HTMLButtonElement>('btn-skin-picker-close');
  readonly helpOverlay = el('help-overlay');
  readonly helpCard = el('help-card');
  readonly helpBody = el('help-body');
  readonly btnHelpClose = el<HTMLButtonElement>('btn-help-close');
  readonly connOverlay = el('conn-overlay');
  readonly connCard = el('conn-card');
  readonly connTitle = el('conn-title');
  readonly connText = el('conn-text');
  readonly btnRetry = el<HTMLButtonElement>('btn-retry');
  readonly btnLeave = el<HTMLButtonElement>('btn-leave');

  private slotCanvases: HTMLCanvasElement[] = [];
  private slotGun: number[] = [];
  private slotActive: boolean[] = [];
  private slotEmpty: boolean[] = [];
  private slotName: string[] = [];
  private dropVisible = false;
  private skinPickerVisible = false;
  private helpVisible = false;
  private adminOn = false;
  private endVisible = false;
  private connVisible = false;
  private spectateShown: string | null = null;
  private promptShown: string | null = null;
  private lastCastKey = '';
  private lastReloadPct = -1;
  private lastHealPct = -1;
  private zonePct = -1;
  private staminaPctShown = -1;
  private staminaBand = -1;
  private wasExhausted = false;
  private drivingShown = false;
  private killStreak = 0;
  private bannerTimer = 0;
  private weaponSlotEls: HTMLButtonElement[] = [];
  private modalEl: HTMLElement | null = null;
  private lastFocusEl: HTMLElement | null = null;
  private skipShown = '';
  private skipBtnShown = false;
  private skinChange: ((skin: Skin) => void) | null = null;
  private currentSkin: Skin = [0, 0, 0, 0];
  private skinValueEls: HTMLElement[] = [];
  private skinSwatchEls: HTMLElement[] = [];
  private skinPickerCache = new Map<number, { className: string; buttons: HTMLButtonElement[]; baseLabels: string[]; selectedLabels: string[] }>();
  private helpPrewarmed = false;
  private skinPickerPrewarmed = false;

  constructor() {
    this.slotCanvases = Array.from(this.weapons.querySelectorAll<HTMLCanvasElement>('.wicon'));
    this.weaponSlotEls = Array.from(this.weapons.querySelectorAll<HTMLButtonElement>('.wslot'));
    for (let i = 0; i < this.weaponSlotEls.length; i++) {
      this.slotGun[i] = -99;
      this.slotActive[i] = false;
      this.slotEmpty[i] = false;
      this.slotName[i] = '';
      this.paintSlot(i, -1);
    }
    this.buildGunTable();
    setText(this.roomTag, '');
    this.btnSkinPickerClose.addEventListener('click', () => this.closeSkinPicker());
    this.skinPickerOverlay.addEventListener('pointerdown', (e) => {
      if (e.target === this.skinPickerOverlay) this.closeSkinPicker();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || !this.skinPickerVisible) return;
      e.preventDefault();
      e.stopPropagation();
      this.closeSkinPicker();
    }, true);
    // Keep keyboard focus inside the active dialog while one is open (Tab / Shift+Tab wrap).
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || !this.modalEl) return;
      const root = this.modalEl;
      const focusables = Array.from(root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])',
      )).filter((node) => !node.classList.contains('hidden') && node.offsetParent !== null);
      const active = document.activeElement as HTMLElement | null;
      if (focusables.length === 0) {
        e.preventDefault();
        root.focus({ preventScroll: true });
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const idx = active ? focusables.indexOf(active) : -1;
      if (idx === -1) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && idx === 0) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && idx === focusables.length - 1) {
        e.preventDefault();
        first.focus();
      }
    });
  }

  /** Hide background app layers from assistive tech/focus while a modal dialog is open. */
  private applyModalInert(activeOverlay: HTMLElement | null): void {
    const main = document.getElementById('game');
    const layers = [
      main, document.getElementById('world-light'), document.getElementById('game-vignette'),
      document.getElementById('vignette'), this.hud, this.topControls, this.adminPanel, this.landing,
      this.dropOverlay, this.endOverlay, this.skinPickerOverlay, this.helpOverlay, this.connOverlay,
    ];
    for (const layer of layers) {
      if (!layer) continue;
      if (activeOverlay !== null && layer !== activeOverlay) layer.setAttribute('inert', '');
      else layer.removeAttribute('inert');
    }
  }

  /** Route keyboard focus to whichever dialog is currently on top, or restore it when none is. */
  private syncModal(): void {
    let card: HTMLElement | null = null;
    let target: HTMLElement | null = null;
    let overlay: HTMLElement | null = null;
    if (this.helpVisible) { card = this.helpCard; target = this.helpBody; overlay = this.helpOverlay; }
    else if (this.connVisible) {
      card = this.connCard;
      target = !this.btnRetry.classList.contains('hidden') ? this.btnRetry : !this.btnLeave.classList.contains('hidden') ? this.btnLeave : this.connCard;
      overlay = this.connOverlay;
    } else if (this.skinPickerVisible) {
      card = this.skinPickerCard;
      target = this.skinPickerGrid.querySelector<HTMLElement>('.skin-pick-option[aria-current="true"]')
        ?? this.skinPickerGrid.querySelector<HTMLElement>('.skin-pick-option') ?? this.skinPickerCard;
      overlay = this.skinPickerOverlay;
    } else if (this.dropVisible) { card = this.dropCard; target = this.dropCard; overlay = this.dropOverlay; }
    else if (this.endVisible) { card = this.endCard; target = this.endCard; overlay = this.endOverlay; }
    if (card === this.modalEl) return;
    if (!card && this.lastFocusEl && document.contains(this.lastFocusEl)) {
      this.applyModalInert(null);
      try { this.lastFocusEl.focus({ preventScroll: true }); } catch { /* ignore */ }
      this.lastFocusEl = null;
      this.modalEl = null;
      return;
    }
    const prev = document.activeElement as HTMLElement | null;
    if (prev && prev !== document.body) this.lastFocusEl = prev;
    this.modalEl = card;
    this.applyModalInert(overlay);
    if (card) {
      try { (target ?? card).focus({ preventScroll: true }); } catch { /* ignore */ }
    } else if (card === null) {
      this.applyModalInert(null);
    }
  }

  /** Match the drop-map backing store to its displayed CSS size (capped DPR). */
  syncDropMapSize(): void {
    const css = this.dropmap.clientWidth || Math.min(520, (window.innerHeight || 900) * 0.58);
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const px = Math.max(256, Math.round(css * dpr));
    if (this.dropmap.width !== px) this.dropmap.width = px;
    if (this.dropmap.height !== px) this.dropmap.height = px;
  }

  private paintSlot(idx: number, gunId: number): void {
    if (this.slotGun[idx] === gunId) return;
    this.slotGun[idx] = gunId;
    paintWeaponSlot(this.slotCanvases[idx], gunId);
  }

  private buildGunTable(): void {
    const tbody = document.querySelector('#gun-table tbody');
    if (!tbody) return;
    tbody.textContent = '';
    const rows: [string, string, string, string, string][] = [];
    for (let i = 1; i < GUNS.length; i++) {
      const g = GUNS[i];
      if (!g) continue;
      rows.push([
        g.name,
        g.cat,
        g.pellets > 1 ? `${g.dmg} × ${g.pellets}` : String(g.dmg),
        g.ammo === 'light' ? 'Light' : g.ammo === 'heavy' ? 'Heavy' : 'Shells',
        `${g.desc} (${g.mag} rounds, ${g.rate}s per shot)`,
      ]);
    }
    rows.push(['Fists', 'Melee', String(FISTS.dmg), '—', 'Free, always available. Fast wide jabs with a heavy shove; each punch slows the target for 1.6 s. You can sprint while punching.']);
    for (const r of rows) {
      const tr = document.createElement('tr');
      r.forEach((text, i) => {
        const td = document.createElement('td');
        td.textContent = text;
        if (i === 0) td.style.fontWeight = '700';
        tr.append(td);
      });
      tbody.append(tr);
    }
  }

  // ---------- Skin editor ----------

  /** Build the three-part skin editor once; calls `onChange` with the full new skin. */
  initSkinEditor(skin: Skin, onChange: (skin: Skin) => void): void {
    this.skinChange = onChange;
    this.currentSkin = [skin[0], skin[1], skin[2], skin[3]];
    if (this.skinRows.childElementCount === 0) {
      for (let pi = 0; pi < SKIN_PARTS.length; pi++) {
        const part = SKIN_PARTS[pi];
        const partIdx = pi;
        const row = document.createElement('div');
        row.className = 'skin-row';
        row.dataset.part = part.id;
        const label = document.createElement('span');
        label.className = 'skin-label';
        label.textContent = part.label;
        const swatch = document.createElement('span');
        swatch.className = 'skin-swatch';
        swatch.setAttribute('aria-hidden', 'true');
        const value = document.createElement('span');
        value.className = 'skin-value';
        const prev = document.createElement('button');
        prev.type = 'button';
        prev.className = 'skin-step';
        prev.dataset.action = 'prev';
        prev.setAttribute('aria-label', `Previous ${part.label.toLowerCase()}`);
        prev.textContent = '‹';
        const next = document.createElement('button');
        next.type = 'button';
        next.className = 'skin-step';
        next.dataset.action = 'next';
        next.setAttribute('aria-label', `Next ${part.label.toLowerCase()}`);
        next.textContent = '›';
        const pick = document.createElement('button');
        pick.type = 'button';
        pick.className = 'skin-step skin-select';
        pick.dataset.action = 'select';
        pick.setAttribute('aria-label', `Select ${part.label.toLowerCase()}`);
        pick.setAttribute('aria-haspopup', 'dialog');
        pick.title = `Select ${part.label.toLowerCase()}`;
        pick.textContent = 'Select';
        const step = (dir: 1 | -1): void => {
          const nxt = cycleSkinPart(this.currentSkin, partIdx, dir);
          this.setSkin(nxt);
          this.skinChange?.(nxt);
        };
        prev.addEventListener('click', () => step(-1));
        next.addEventListener('click', () => step(1));
        pick.addEventListener('click', () => this.openSkinPicker(partIdx));
        const top = document.createElement('div');
        top.className = 'skin-row-top';
        top.append(label, value);
        const controls = document.createElement('div');
        controls.className = 'skin-row-controls';
        controls.append(swatch, prev, next, pick);
        row.append(top, controls);
        this.skinRows.append(row);
        this.skinValueEls[part.index] = value;
        this.skinSwatchEls[part.index] = swatch;
      }
    }
    this.setSkin(skin);
  }

  setSkin(skin: Skin): void {
    this.currentSkin = [skin[0], skin[1], skin[2], skin[3]];
    for (const part of SKIN_PARTS) {
      const opt = part.options[this.currentSkin[part.index] % part.options.length];
      const valueEl = this.skinValueEls[part.index];
      if (valueEl) valueEl.textContent = opt.name;
      const sw = this.skinSwatchEls[part.index];
      if (sw) {
        sw.style.background = opt.color === 'transparent' ? 'transparent' : opt.color;
        sw.classList.toggle('none', opt.color === 'transparent');
      }
    }
    const css = this.skinPreview.clientWidth || 140;
    paintSkinPreview(this.skinPreview, this.currentSkin, css);
  }

  // ---------- Skin picker modal ----------

  openSkinPicker(partIdx: number): void {
    if (!SKIN_PARTS[partIdx]) return;
    this.renderSkinPicker(partIdx);
    this.skinPickerVisible = true;
    this.skinPickerOverlay.classList.remove('hidden', 'prewarmed');
    this.skinPickerOverlay.removeAttribute('aria-hidden');
    this.syncModal();
    const cur = this.skinPickerGrid.querySelector<HTMLElement>('.skin-pick-option[aria-current="true"]');
    cur?.scrollIntoView({ block: 'nearest' });
  }

  closeSkinPicker(): void {
    if (!this.skinPickerVisible) return;
    this.skinPickerVisible = false;
    this.skinPickerOverlay.classList.add('hidden');
    if (this.skinPickerPrewarmed) {
      this.skinPickerOverlay.classList.add('prewarmed');
      this.skinPickerOverlay.setAttribute('aria-hidden', 'true');
    }
    this.syncModal();
  }

  get skinPickerOpen(): boolean {
    return this.skinPickerVisible;
  }

  private buildSkinPickerCache(partIdx: number): void {
    const part = SKIN_PARTS[partIdx];
    if (!part) return;
    const buttons: HTMLButtonElement[] = [];
    const baseLabels: string[] = [];
    const selectedLabels: string[] = [];
    const className = `skin-picker-grid ${part.id === 'body' ? 'is-sets' : 'is-colors'}`;
    part.options.forEach((opt, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skin-pick-option';
      btn.dataset.index = String(i);
      if (part.id === 'body') btn.classList.add('skin-pick-set');
      let base = opt.name;
      let sel = `${opt.name} (selected)`;
      if (part.id === 'body') {
        const canvas = document.createElement('canvas');
        canvas.className = 'skin-pick-canvas';
        canvas.setAttribute('aria-hidden', 'true');
        paintSkinPreview(canvas, selectBodySkin(this.currentSkin, i), 96, 1.5);
        const name = document.createElement('span');
        name.className = 'skin-pick-name';
        name.textContent = opt.name;
        btn.append(canvas, name);
      } else {
        const none = opt.color === 'transparent';
        const sw = document.createElement('span');
        sw.className = 'skin-pick-swatch';
        sw.setAttribute('aria-hidden', 'true');
        sw.style.background = none ? 'transparent' : opt.color;
        sw.classList.toggle('none', none);
        const name = document.createElement('span');
        name.className = 'skin-pick-name';
        name.textContent = opt.name;
        btn.append(sw, name);
        if (none) {
          const sub = document.createElement('span');
          sub.className = 'skin-pick-sub';
          sub.textContent = 'Skin tone';
          btn.append(sub);
          base = `${opt.name} (inherits skin tone)`;
          sel = `${opt.name} (inherits skin tone) — selected`;
        } else {
          sel = `${opt.name} — selected`;
        }
      }
      baseLabels.push(base);
      selectedLabels.push(sel);
      btn.addEventListener('click', () => {
        const nxt = setSkinPart(this.currentSkin, partIdx, i);
        this.setSkin(nxt);
        this.skinChange?.(nxt);
        this.closeSkinPicker();
      });
      buttons.push(btn);
    });
    this.skinPickerCache.set(partIdx, { className, buttons, baseLabels, selectedLabels });
  }

  private renderSkinPicker(partIdx: number): void {
    const part = SKIN_PARTS[partIdx];
    if (!part) return;
    if (!this.skinPickerCache.has(partIdx)) this.buildSkinPickerCache(partIdx);
    const entry = this.skinPickerCache.get(partIdx)!;
    setText(this.skinPickerTitle, `Select ${part.label}`);
    const grid = this.skinPickerGrid;
    grid.textContent = '';
    grid.className = entry.className;
    const current = this.currentSkin[part.index] % part.options.length;
    for (let i = 0; i < entry.buttons.length; i++) {
      const btn = entry.buttons[i]!;
      if (i === current) btn.setAttribute('aria-current', 'true');
      else btn.removeAttribute('aria-current');
      btn.setAttribute('aria-label', i === current ? entry.selectedLabels[i]! : entry.baseLabels[i]!);
      grid.append(btn);
    }
  }

  /** Idle-time warm-up: lay out modals and pre-render skin picker previews off the hot path. */
  prewarm(): void {
    const schedule = (fn: () => void, timeout = 1200): void => {
      const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
      if (typeof ric === 'function') ric(fn, { timeout });
      else window.setTimeout(fn, 300);
    };
    schedule(() => {
      if (this.helpPrewarmed || this.helpVisible) return;
      this.helpPrewarmed = true;
      this.helpOverlay.classList.add('prewarmed');
      this.helpOverlay.setAttribute('aria-hidden', 'true');
      void this.helpBody.offsetHeight;
    });
    schedule(() => {
      if (!this.skinPickerCache.has(0)) this.buildSkinPickerCache(0);
      if (!this.skinPickerPrewarmed && !this.skinPickerVisible) {
        this.skinPickerPrewarmed = true;
        this.renderSkinPicker(0);
        this.skinPickerOverlay.classList.add('prewarmed');
        this.skinPickerOverlay.setAttribute('aria-hidden', 'true');
        void this.skinPickerGrid.offsetHeight;
      }
    }, 1600);
    schedule(() => { if (!this.skinPickerCache.has(1)) this.buildSkinPickerCache(1); }, 1800);
    schedule(() => { if (!this.skinPickerCache.has(2)) this.buildSkinPickerCache(2); }, 1900);
  }

  // ---------- Landing ----------

  loadName(): string {
    return loadStore('foes-name') ?? '';
  }
  setPlayLoading(loading: boolean): void {
    this.btnPlay.classList.toggle('loading', loading);
    this.btnPlay.disabled = loading;
    this.btnPlay.setAttribute('aria-busy', loading ? 'true' : 'false');
    const span = this.btnPlay.querySelector('span');
    if (span) setText(span, loading ? 'Loading…' : 'Drop in');
  }

  setLandingStatus(info: { online?: number | undefined; legend?: { name: string; kills: number; wins: number } | null; text?: string | undefined; live?: boolean | undefined; error?: boolean | undefined }): void {
    const box = this.landingStatus;
    box.classList.toggle('error', !!info.error);
    const fallback = info.online !== undefined && info.online > 0 ? `${info.online} online` : 'waiting for players';
    setText(box, info.text || fallback);
    if (info.legend) {
      setText(
        this.landingLegend,
        `Hall of fame: ${info.legend.name} — ${info.legend.wins} ${info.legend.wins === 1 ? 'win' : 'wins'}, ${info.legend.kills} kills`,
      );
    } else {
      setText(this.landingLegend, 'No legends yet — be the first winner.');
    }
  }

  showLanding(show: boolean): void {
    this.landing.classList.toggle('hidden', !show);
    // Landing keeps sound/admin in the top-right corner; in play they sit beside the radar.
    this.topControls.classList.toggle('landing-mode', show);
  }

  setAdmin(on: boolean): void {
    this.adminOn = on;
    this.btnAdmin.classList.toggle('active', on);
    this.btnAdmin.setAttribute('aria-pressed', on ? 'true' : 'false');
    this.btnAdmin.title = on ? 'Admin mode on' : 'Admin mode';
    this.adminForm.classList.toggle('hidden', on);
    this.adminActive.classList.toggle('hidden', !on);
    this.adminHint.classList.toggle('hidden', !on);
  }

  showAdminPanel(show: boolean): void {
    this.adminPanel.classList.toggle('hidden', !show);
    if (!show) {
      this.setAdminError('');
      this.adminPassword.value = '';
      return;
    }
    if (this.adminOn) this.btnAdminOff.focus({ preventScroll: true });
    else this.adminPassword.focus({ preventScroll: true });
  }

  setInvulnerable(on: boolean): void {
    this.btnAdminInvuln.classList.toggle('active', on);
    this.btnAdminInvuln.setAttribute('aria-pressed', on ? 'true' : 'false');
    this.btnAdminInvuln.textContent = on ? 'Invulnerable: ON' : 'Invulnerable: off';
  }

  setAdminZoom(zoom: number): void {
    setText(this.adminZoomValue, `${Math.round(zoom * 100)}%`);
  }

  setAdminError(text: string): void {
    setText(this.adminError, text);
  }

  // ---------- HUD ----------

  showHud(show: boolean): void {
    this.hud.classList.toggle('hidden', !show);
  }

  setProfiling(on: boolean): void {
    this.btnProfile.classList.toggle('active', on);
    this.btnProfile.classList.toggle('recording', on);
    this.btnProfile.setAttribute('aria-pressed', on ? 'true' : 'false');
    this.btnProfile.title = on ? 'Recording profile — click to copy logs' : 'Performance profiler';
    this.btnProfile.setAttribute('aria-label', on ? 'Recording performance profile; click to copy logs' : 'Performance profiler');
  }

  setSoundMuted(muted: boolean): void {
    this.btnSound.classList.toggle('muted', muted);
    this.btnSound.setAttribute('aria-pressed', muted ? 'true' : 'false');
  }

  setVignette(hit: boolean, zone: boolean): void {
    this.vignette.classList.toggle('hit', hit);
    this.vignette.classList.toggle('zone', zone && !hit);
  }

  updateHud(m: HudModel): void {
    // Top-right chips: N Kills / N Alive
    setText(this.killCount, String(m.kills));
    setText(this.killLabel, m.kills === 1 ? 'Kill' : 'Kills');
    setText(this.aliveCount, String(m.alive));
    setText(this.totalCount, String(m.total));
    this.aliveChip.classList.toggle('danger', m.playing && m.alive > 0 && m.alive <= 3);

    // Minimap timer
    setText(this.zoneTimer, m.zoneTimer);
    setText(this.zoneText, m.zoneLabel);
    const pct = Math.round(Math.max(0, Math.min(1, m.zoneProgress)) * 100);
    if (pct !== this.zonePct) {
      this.zonePct = pct;
      this.zoneProgress.textContent = `${pct}%`;
    }
    if (m.roundText !== this.roundTextShown) {
      this.roundTextShown = m.roundText;
      this.roundTimer.classList.toggle('hidden', m.roundText === '');
      if (m.roundText) setText(this.roundTimer, m.roundText);
    }

    // Stamina: flat white 400x25 bar, turns red when low/exhausted
    const stam = Math.max(0, Math.min(100, Math.round(m.stamina)));
    setText(this.staminaText, String(stam));
    if (this.staminaBar.getAttribute('aria-valuenow') !== String(stam)) this.staminaBar.setAttribute('aria-valuenow', String(stam));
    if (stam !== this.staminaPctShown) {
      this.staminaPctShown = stam;
      this.staminaFill.style.transform = `scaleX(${stam / 100})`;
    }
    const stamBand = m.exhausted ? 0 : stam < 25 ? 1 : 2;
    if (stamBand !== this.staminaBand) {
      this.staminaBand = stamBand;
      this.staminaBar.classList.toggle('exhausted', stamBand === 0);
      this.staminaBar.classList.toggle('low', stamBand === 1);
    }
    const exhaustedNow = m.exhausted && m.inWorld && m.playing;
    if (exhaustedNow && !this.wasExhausted) this.toast('Exhausted — release Shift to recover (needs 25 stamina).', 'warn', 1800);
    this.wasExhausted = exhaustedNow;

    // Driving dims/disables weapon tiles + healer tiles
    const driving = !!m.driving;
    if (driving !== this.drivingShown) {
      this.drivingShown = driving;
      this.hud.classList.toggle('driving', driving);
      this.medStim.disabled = driving;
      this.medMedkit.disabled = driving;
      this.medRegen.disabled = driving;
      for (const b of this.weaponSlotEls) b.disabled = driving;
    }

    // Weapon tiles: fists + owned guns only (empty slots hidden like Foes' weapon list)
    for (let i = 0; i < this.weaponSlotEls.length; i++) {
      const slotEl = this.weaponSlotEls[i];
      const slot = Number(slotEl.dataset.slot);
      const gunId = slot === 0 ? 0 : m.guns[slot - 1] ?? 0;
      const active = m.slot === slot;
      if (slot === 4) slotEl.classList.toggle('hidden', !m.hasBag);
      this.paintSlot(i, slot === 0 ? 0 : gunId > 0 ? gunId : -1);
      if (this.slotActive[i] !== active) {
        this.slotActive[i] = active;
        slotEl.classList.toggle('active', active);
        slotEl.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
      const empty = slot > 0 && gunId === 0;
      if (this.slotEmpty[i] !== empty) {
        this.slotEmpty[i] = empty;
        slotEl.classList.toggle('empty', empty);
      }
      const label = slot === 0 ? 'Fists' : gunId ? GUNS[gunId]?.name ?? 'Gun' : slot === 4 ? 'Bag slot' : 'Empty';
      if (label !== this.slotName[i]) {
        this.slotName[i] = label;
        const nameEl = slotEl.querySelector('.wname') as HTMLElement;
        setText(nameEl, label);
        slotEl.setAttribute('aria-label', slot === 0 ? 'Fists (5)' : `Slot ${slot}: ${label}`);
      }
    }

    // Ammo: "N Ammo" bottom-right, hidden for fists like Foes' melee
    const inFists = m.slot === 0;
    const gi = m.slot > 0 ? m.slot - 1 : -1;
    const gunId = gi >= 0 ? m.guns[gi] : 0;
    const gun = gunId ? GUNS[gunId] : null;
    this.ammoBox.classList.toggle('hidden', inFists || !gun);
    if (gun && gi >= 0) {
      const mag = m.mags[gi];
      const reserve = m.reserves[gun.ammo];
      // "N / M Ammo": N loaded in the magazine, M stored in reserve (storage only, not counting N).
      setText(this.ammoText, `${mag} / ${reserve} Ammo`);
      setText(this.ammoMag, String(mag));
      setText(this.ammoRes, String(reserve));
      setText(this.ammoType, gun.name);
      const title = `${gun.name} — ${mag} loaded, ${reserve} in storage`;
      if (title !== this.ammoTitleShown) {
        this.ammoTitleShown = title;
        this.ammoBox.title = title;
      }
    } else {
      setText(this.ammoText, '0 Ammo');
      setText(this.ammoMag, '0');
      setText(this.ammoRes, '0');
      setText(this.ammoType, FISTS.name);
    }

    // Healer tiles (accessible names include item, effect, count and hotkey)
    setText(this.stimCount, String(m.stim));
    setText(this.medkitCount, String(m.medkits));
    setText(this.regenCount, String(m.regen));
    const labelStim = `Stim: +20 HP, ${m.stim} left (Z)`;
    const labelMedkit = `Medkit: +40 HP, ${m.medkits} left (X)`;
    const labelRegen = `Regen drip: +50 HP over 5 s, ${m.regen} left (C)`;
    if (this.medStim.getAttribute('aria-label') !== labelStim) this.medStim.setAttribute('aria-label', labelStim);
    if (this.medMedkit.getAttribute('aria-label') !== labelMedkit) this.medMedkit.setAttribute('aria-label', labelMedkit);
    if (this.medRegen.getAttribute('aria-label') !== labelRegen) this.medRegen.setAttribute('aria-label', labelRegen);
    this.medStim.classList.toggle('none', m.stim <= 0);
    this.medMedkit.classList.toggle('none', m.medkits <= 0);
    this.medRegen.classList.toggle('none', m.regen <= 0);
    const healingNow = m.healType > 0;
    this.medStim.classList.toggle('using', healingNow && m.healType === 1);
    this.medMedkit.classList.toggle('using', healingNow && m.healType === 2);
    this.medRegen.classList.toggle('using', healingNow && m.healType === 3);

    // Cast bar (reload / heal)
    const reloading = m.reloadMs > 0 && m.reloadTotalMs > 0;
    const healing = m.healType > 0 && m.healMs > 0 && m.healTotalMs > 0;
    if (reloading || healing) {
      this.castBar.classList.remove('hidden');
      let frac: number;
      let label: string;
      let kind: string;
      if (healing) {
        frac = 1 - m.healMs / m.healTotalMs;
        label = m.healType === 1 ? 'Using stim…' : m.healType === 2 ? 'Using medkit…' : 'Regen drip…';
        kind = 'heal';
        const p = Math.round(frac * 100);
        if (p !== this.lastHealPct) {
          this.lastHealPct = p;
          this.castFill.style.transform = `scaleX(${p / 100})`;
          this.castBar.setAttribute('aria-valuenow', String(p));
        }
        this.lastReloadPct = -1;
      } else {
        frac = 1 - m.reloadMs / m.reloadTotalMs;
        label = 'Reloading…';
        kind = 'reload';
        const p = Math.round(frac * 100);
        if (p !== this.lastReloadPct) {
          this.lastReloadPct = p;
          this.castFill.style.transform = `scaleX(${p / 100})`;
          this.castBar.setAttribute('aria-valuenow', String(p));
        }
        this.lastHealPct = -1;
      }
      const key = `${kind}:${label}`;
      if (key !== this.lastCastKey) {
        this.lastCastKey = key;
        this.castBar.classList.toggle('reload', kind === 'reload');
        this.castBar.classList.toggle('heal', kind === 'heal');
        setText(this.castLabel, label);
      }
    } else if (this.lastCastKey !== '') {
      this.lastCastKey = '';
      this.lastReloadPct = -1;
      this.lastHealPct = -1;
      this.castBar.classList.add('hidden');
    }

    // Spectator bar + exit button
    const spec = m.spectating;
    if (spec !== this.spectateShown) {
      this.spectateShown = spec;
      this.spectateBar.classList.toggle('hidden', spec === null);
      if (spec !== null) setText(this.spectateText, spec);
    }
    this.btnExitLobby.classList.toggle('hidden', spec === null);
    this.hud.classList.toggle('spectating', !m.inWorld);
  }

  setPrompt(text: string | null, key = 'E'): void {
    const keyed = text === null ? null : `${key}|${text}`;
    if (keyed === this.promptShown) return;
    this.promptShown = keyed;
    this.prompt.classList.toggle('hidden', text === null);
    if (text !== null) {
      setText(this.promptKey, key);
      setText(this.promptText, text);
    }
  }

  toast(message: string, kind: 'info' | 'warn' = 'info', ms = 2400): void {
    const node = document.createElement('div');
    node.className = `toast${kind === 'info' ? '' : ' ' + kind}`;
    node.textContent = message;
    this.toastWrap.append(node);
    while (this.toastWrap.children.length > 3) this.toastWrap.firstElementChild?.remove();
    window.setTimeout(() => {
      node.classList.add('out');
      window.setTimeout(() => node.remove(), 400);
    }, ms);
  }

  /** Kills: CS:GO-style global kill feed entry + big centered Foes streak banner for your own kills. */
  addKill(
    kn: string, vn: string, weapon: string, isMe: boolean, killerIsMe = false,
    weaponId = -1, killerIsAlly = false, victimIsAlly = false,
  ): void {
    const line = document.createElement('div');
    line.className = 'kf-entry';
    if (isMe) line.classList.add('mine', killerIsMe ? 'my-kill' : 'my-death');
    const sr = document.createElement('span');
    sr.className = 'sr-only';
    sr.textContent = weapon ? `${kn} killed ${vn} with ${weapon}` : `${kn} killed ${vn}`;
    line.append(sr);
    const addName = (name: string, cls: string, ally: boolean): void => {
      const span = document.createElement('span');
      span.className = `kf-name ${cls}${ally ? ' ally' : ''}`;
      span.textContent = name;
      span.setAttribute('aria-hidden', 'true');
      line.append(span);
    };
    addName(kn, 'kf-killer', killerIsAlly);
    // Guns and fists use the white HUD silhouettes; Storm/Vehicle/fall use compact text badges.
    const iconKind = weaponId >= 0 && weaponId <= 8 && (weaponId > 0 || weapon === 'Fists') ? weaponId : -1;
    if (iconKind >= 0) {
      const canvas = document.createElement('canvas');
      canvas.className = 'kf-weapon-icon';
      canvas.width = 64;
      canvas.height = 64;
      canvas.title = weapon;
      canvas.setAttribute('aria-hidden', 'true');
      const icon = getWeaponSilhouette(iconKind, 64);
      const iconCtx = canvas.getContext('2d');
      if (icon && iconCtx) iconCtx.drawImage(icon, 0, 0);
      else paintWeaponSlot(canvas, iconKind);
      line.append(canvas);
    } else if (weapon) {
      const tag = document.createElement('span');
      tag.className = 'kf-weapon-text';
      tag.textContent = weapon;
      tag.setAttribute('aria-hidden', 'true');
      line.append(tag);
    }
    addName(vn, 'kf-victim', victimIsAlly);
    this.killfeed.append(line);
    while (this.killfeed.children.length > 5) this.killfeed.firstElementChild?.remove();
    window.setTimeout(() => {
      line.classList.add('out');
      window.setTimeout(() => line.remove(), 360);
    }, 6500);
    if (!killerIsMe) return;
    this.killStreak++;
    const title = KILL_STREAKS[Math.min(this.killStreak - 1, KILL_STREAKS.length - 1)];
    setText(this.killBannerTitle, title);
    setText(this.killBannerSub, `${this.killStreak} ${this.killStreak === 1 ? 'Kill' : 'Kills'}`);
    this.killBanner.classList.remove('hidden');
    // Restart the pop without a forced synchronous layout (offsetWidth read).
    if (typeof this.killBanner.animate === 'function') {
      this.killBanner.animate(
        [{ transform: 'scale(0.82)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }],
        { duration: 180, easing: 'ease' },
      );
    }
    window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => this.killBanner.classList.add('hidden'), 1050);
  }

  clearKillFeed(): void {
    this.killfeed.textContent = '';
    this.killStreak = 0;
    window.clearTimeout(this.bannerTimer);
    this.killBanner.classList.add('hidden');
  }

  updateLeaderboard(rows: { id: number; name: string; kills: number; alive: boolean; self: boolean }[]): void {
    // Kept as a hidden assistive list; on-screen the chips carry Kills/Alive in Foes style.
    const key = rows.map((r) => `${r.id}:${r.name}:${r.kills}:${r.alive ? 1 : 0}`).join('|');
    if (key === this.lbKeyShown) return;
    this.lbKeyShown = key;
    const list = this.lbList;
    list.textContent = '';
    rows.forEach((r, i) => {
      const li = document.createElement('li');
      li.textContent = `#${i + 1} ${r.name} — ${r.kills} KO${r.self ? ' (you)' : ''}${r.alive ? '' : ' (out)'}`;
      list.append(li);
    });
  }

  // ---------- Overlays ----------

  setDropOverlay(show: boolean, model?: DropUiModel): void {
    if (show !== this.dropVisible) {
      this.dropVisible = show;
      this.dropOverlay.classList.toggle('hidden', !show);
      this.syncModal();
    }
    if (!show || !model) return;
    setText(this.dropTitle, model.title);
    setText(this.dropSub, model.sub);
    setText(this.dropTimerLabel, model.timerLabel);
    setText(this.dropTimer, model.timerText);
    this.dropTimerBox.classList.toggle('urgent', model.urgent);
    setText(this.dropChoice, model.choiceText);
    this.dropWaitRow.classList.toggle('hidden', !model.waitVisible);
    setText(this.dropWaitStatus, model.waitStatus);
    setText(this.btnDropConfirm, model.confirmLabel);
    this.btnDropConfirm.disabled = !model.confirmEnabled;
  }

  setEndOverlay(show: boolean, model?: EndUiModel): void {
    if (show !== this.endVisible) {
      this.endVisible = show;
      this.endOverlay.classList.toggle('hidden', !show);
      this.syncModal();
    }
    if (!show || !model) return;
    this.endCard.classList.toggle('win', model.win);
    setText(this.endTitle, model.title);
    setText(this.endSub, model.sub);
    setText(this.endTimer, model.timerText);
    const placement = model.stats.find((s) => s.label === 'Placement')?.value ?? '';
    setText(this.endRank, placement || '—');
    const pct = Math.round(Math.max(0, Math.min(1, model.progress)) * 100);
    if (pct !== this.endPctShown) {
      this.endPctShown = pct;
      this.endProgress.style.transform = `scaleX(${pct / 100})`;
    }
    const stats = this.endStats;
    const key = model.stats.map((s) => `${s.label}=${s.value}`).join('|');
    if (key !== this.endStatsKey) {
      this.endStatsKey = key;
      stats.textContent = '';
      for (const s of model.stats) {
        if (s.label === 'Placement') {
          const hidden = document.createElement('span');
          hidden.className = 'sr-only';
          hidden.textContent = `Placement ${s.value}`;
          stats.append(hidden);
          continue;
        }
        const d = document.createElement('div');
        d.className = 'end-stat';
        const b = document.createElement('b');
        b.textContent = s.value;
        const sp = document.createElement('span');
        sp.textContent = s.label;
        d.append(b, sp);
        stats.append(d);
      }
    }
  }
  private endStatsKey = '';
  private roundTextShown = '';
  private ammoTitleShown = '';
  private endPctShown = -1;
  private lbKeyShown = '';
  private skipDisabledShown = false;

  openHelp(): void {
    this.helpVisible = true;
    this.helpOverlay.classList.remove('hidden', 'prewarmed');
    this.helpOverlay.removeAttribute('aria-hidden');
    this.syncModal();
  }
  closeHelp(): void {
    this.helpVisible = false;
    this.helpOverlay.classList.add('hidden');
    if (this.helpPrewarmed) {
      this.helpOverlay.classList.add('prewarmed');
      this.helpOverlay.setAttribute('aria-hidden', 'true');
    }
    this.syncModal();
  }
  get helpOpen(): boolean {
    return this.helpVisible;
  }
  get connOpen(): boolean {
    return this.connVisible;
  }

  setConnOverlay(show: boolean, title?: string, text?: string, showRetry = true, retryLabel = 'Reconnect now', showLeave = false): void {
    const changed = show !== this.connVisible;
    if (changed) {
      this.connVisible = show;
      this.connOverlay.classList.toggle('hidden', !show);
    }
    if (!show) {
      if (changed) this.syncModal();
      return;
    }
    setText(this.connTitle, title ?? 'Connection lost');
    setText(this.connText, text ?? 'Trying to reconnect…');
    this.btnRetry.classList.toggle('hidden', !showRetry);
    setText(this.btnRetry, retryLabel);
    this.btnLeave.classList.toggle('hidden', !showLeave);
    if (changed) this.syncModal();
  }

  setRoomTag(text: string): void {
    setText(this.roomTag, text);
  }

  /** "Skip bots" button: shown only while every remaining fighter is a bot. */
  setSkip(active: boolean, votes = 0, need = 0, voted = false, enabled = true): void {
    const label = !active ? '' : voted
      ? `Skip requested (${votes}/${need})`
      : `Skip bots (${votes}/${need})`;
    if (active !== this.skipBtnShown) {
      this.skipBtnShown = active;
      this.btnSkip.classList.toggle('hidden', !active);
    }
    const skipDisabled = !active || voted || !enabled;
    if (skipDisabled !== this.skipDisabledShown) {
      this.skipDisabledShown = skipDisabled;
      this.btnSkip.disabled = skipDisabled;
    }
    if (label !== this.skipShown) {
      this.skipShown = label;
      this.btnSkip.textContent = label;
    }
  }
}
