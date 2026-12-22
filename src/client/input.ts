// Keyboard + pointer state. Continuous state (move keys, mouse, attack hold) lives here;
// edge-triggered keys are forwarded to the game via `onKey`.

const MOVE_CODES = new Set(['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);

export class Input {
  private keys = new Set<string>();
  pointerX = 0;
  pointerY = 0;
  pointerSeen = false;
  attackHeld = false;
  private attackPointer: number | null = null;
  private canvas: HTMLCanvasElement;
  /**
   * True while a modal overlay (help, drop select, end card, connection dialog) is open.
   * Modals own Tab/Space/arrows so focus can move, buttons can be activated and the help text
   * can scroll; only Escape/H/M/R are forwarded to the game.
   */
  modal = false;
  onKey: (code: string) => void = () => {};
  onKeyRelease: (code: string) => void = () => {};
  onWheel: (dir: number) => void = () => {};
  onAttackStart: () => void = () => {};

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    window.addEventListener('keydown', (e) => this.onKeyDown(e));
    window.addEventListener('keyup', (e) => this.onKeyUp(e));
    window.addEventListener('blur', () => this.clear());
    window.addEventListener('pointermove', (e) => this.onPointerMove(e), { passive: true });
    canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    window.addEventListener('pointerup', (e) => this.onPointerUp(e));
    window.addEventListener('pointercancel', (e) => this.onPointerUp(e));
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    window.addEventListener('wheel', (e) => {
      if (this.isTyping() || this.modal) return;
      if (e.target !== canvas) return;
      e.preventDefault();
      this.onWheel(Math.sign(e.deltaY));
    }, { passive: false });
  }

  setModal(open: boolean): void {
    if (open === this.modal) return;
    this.modal = open;
    if (open) this.clear();
  }

  private isTyping(): boolean {
    const el = document.activeElement as HTMLElement | null;
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA' || el.isContentEditable) return true;
    if (tag !== 'INPUT') return false;
    const type = (el as HTMLInputElement).type;
    // Checkboxes/radios/buttons are not text entry: gameplay shortcuts still work with them focused.
    return type !== 'checkbox' && type !== 'radio' && type !== 'button' && type !== 'submit' &&
      type !== 'reset' && type !== 'range' && type !== 'file' && type !== 'color';
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (this.isTyping()) return;
    if (this.modal) {
      // Forward arrows/WASD so the drop map can be moved without a pointer; let native scrolling
      // and focused button activation handle the rest of each dialog.
      if (MOVE_CODES.has(e.code)) { this.onKey(e.code); return; }
      if (e.code === 'Escape' || e.code === 'KeyH' || e.code === 'KeyM' || e.code === 'KeyR') this.onKey(e.code);
      else if (e.code === 'Enter' || e.code === 'Space') {
        // Enter/Space confirm the drop map when the dialog itself has focus, but leave native
        // activation to focused buttons/links/inputs.
        const el = document.activeElement as HTMLElement | null;
        if (!el || !el.closest('button, a, input, select, textarea, [contenteditable="true"]')) this.onKey(e.code);
      }
      return;
    }
    if (MOVE_CODES.has(e.code)) {
      this.keys.add(e.code);
      e.preventDefault();
      return;
    }
    if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      this.keys.add('Shift');
      return;
    }
    if (e.repeat) return;
    this.onKey(e.code);
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (MOVE_CODES.has(e.code)) {
      this.keys.delete(e.code);
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
      if (!e.shiftKey) this.keys.delete('Shift');
    }
    if (!this.isTyping()) this.onKeyRelease(e.code);
  }

  private onPointerMove(e: PointerEvent): void {
    this.pointerX = e.clientX;
    this.pointerY = e.clientY;
    this.pointerSeen = true;
  }

  private onPointerDown(e: PointerEvent): void {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.pointerX = e.clientX;
    this.pointerY = e.clientY;
    this.pointerSeen = true;
    if (this.attackPointer !== null) return;
    this.attackPointer = e.pointerId;
    this.attackHeld = true;
    this.onAttackStart();
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  }

  private onPointerUp(e: PointerEvent): void {
    if (e.pointerId !== this.attackPointer) return;
    this.attackPointer = null;
    this.attackHeld = false;
  }

  clear(): void {
    this.keys.clear();
    this.attackHeld = false;
    this.attackPointer = null;
  }

  private down(code: string): boolean {
    return this.keys.has(code);
  }

  get sprint(): boolean {
    return this.keys.has('Shift');
  }

  /** Quantized WASD/arrow movement vector in [-127, 127]. */
  moveQuantized(): { mx: number; my: number } {
    let x = (this.down('KeyD') || this.down('ArrowRight') ? 1 : 0) - (this.down('KeyA') || this.down('ArrowLeft') ? 1 : 0);
    let y = (this.down('KeyS') || this.down('ArrowDown') ? 1 : 0) - (this.down('KeyW') || this.down('ArrowUp') ? 1 : 0);
    if (x !== 0 && y !== 0) {
      x *= 0.70710678;
      y *= 0.70710678;
    }
    return { mx: Math.round(x * 127), my: Math.round(y * 127) };
  }
}
