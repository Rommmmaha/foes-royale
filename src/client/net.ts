// Thin WebSocket wrapper: binary frames for snapshots/pings, text frames for JSON events.

import { decodePing, encodePing } from '../shared/protocol';

export interface NetStats {
  rxFrames: number;
  rxBytes: number;
  txFrames: number;
  txBytes: number;
  lastRttMs: number | null;
}

export interface NetHandlers {
  onOpen(): void;
  onText(raw: string): void;
  onBinary(u8: Uint8Array): void;
  onClose(ev: CloseEvent): void;
}

function toSendable(u8: Uint8Array): ArrayBuffer {
  if (u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength) return u8.buffer as ArrayBuffer;
  return u8.slice().buffer as ArrayBuffer;
}

/** Send a keepalive only when no frame went out for this long (server drops silence at 30 s). */
const HEARTBEAT_MS = 10_000;

export class Net {
  ws: WebSocket | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastSentAt = 0;
  private paused = false;
  private handlers: NetHandlers;
  private rxFrames = 0;
  private rxBytes = 0;
  private txFrames = 0;
  private txBytes = 0;
  private lastRttMs: number | null = null;

  constructor(handlers: NetHandlers) {
    this.handlers = handlers;
  }

  get isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  stats(): NetStats {
    return {
      rxFrames: this.rxFrames, rxBytes: this.rxBytes,
      txFrames: this.txFrames, txBytes: this.txBytes,
      lastRttMs: this.lastRttMs,
    };
  }

  connect(url: string): void {
    this.close();
    this.rxFrames = 0;
    this.rxBytes = 0;
    this.txFrames = 0;
    this.txBytes = 0;
    this.lastRttMs = null;
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.handlers.onOpen();
      this.startPing();
    });
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      if (typeof ev.data === 'string') {
        this.rxFrames++;
        this.rxBytes += ev.data.length;
        this.handlers.onText(ev.data);
        return;
      }
      const u8 = new Uint8Array(ev.data as ArrayBuffer);
      this.rxFrames++;
      this.rxBytes += u8.length;
      if (u8.length >= 5 && u8[0] === 0x82) {
        const sentAt = decodePing(u8);
        if (sentAt !== null) this.lastRttMs = Math.max(0, performance.now() - sentAt);
        return; // pong
      }
      this.handlers.onBinary(u8);
    });
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopPing();
      this.handlers.onClose(ev);
    });
    ws.addEventListener('error', () => { /* close follows */ });
  }

  /** Pause/resume keepalives while the server has parked the solo waiting lobby. */
  setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    if (!paused) this.lastSentAt = 0; // send a heartbeat on the next check
  }

  private startPing(): void {
    this.stopPing();
    this.lastSentAt = performance.now();
    this.pingTimer = setInterval(() => {
      if (!this.isOpen || this.paused) return;
      if (performance.now() - this.lastSentAt < HEARTBEAT_MS) return;
      try {
        this.lastSentAt = performance.now();
        const ping = encodePing(this.lastSentAt & 0xffffffff);
        this.txFrames++;
        this.txBytes += ping.length;
        this.ws!.send(toSendable(ping));
      } catch { /* closing */ }
    }, 1000);
  }

  private stopPing(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  send(obj: unknown): void {
    if (this.isOpen) {
      try {
        const raw = JSON.stringify(obj);
        this.txFrames++;
        this.txBytes += raw.length;
        this.ws!.send(raw);
        this.lastSentAt = performance.now();
      } catch { /* closing */ }
    }
  }

  sendBinary(u8: Uint8Array): void {
    if (this.isOpen) {
      try {
        this.txFrames++;
        this.txBytes += u8.length;
        this.ws!.send(toSendable(u8));
        this.lastSentAt = performance.now();
      } catch { /* closing */ }
    }
  }

  close(): void {
    this.stopPing();
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try { ws.close(); } catch { /* already closed */ }
    }
  }
}
