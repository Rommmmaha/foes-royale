// Procedural WebAudio sound engine. Every in-game sound maps to its baked-in spec in
// SOUNDS; the match-start cue uses the bugle + snare spec.

import { loadStore, saveStore } from './store';

export type SoundId =
  | 'pistol' | 'smg' | 'shotgun' | 'ar' | 'sniper' | 'deagle' | 'm4' | 'p90'
  | 'fists' | 'hurt' | 'kill' | 'death'
  | 'pickup' | 'gunpickup' | 'reload' | 'reloaded' | 'heal'
  | 'click' | 'empty' | 'win' | 'lose' | 'start';

/** One synth layer: a pitched oscillator or a filtered noise burst. */
export interface Voice {
  kind: 'osc' | 'noise';
  wave?: OscillatorType; // osc only
  f0: number; // oscillator start Hz, or noise filter start cutoff Hz
  f1: number; // oscillator end Hz, or noise filter end cutoff Hz
  dur: number; // seconds
  vol: number; // peak gain
  delay?: number; // seconds
  attack?: number; // seconds (default 0.004)
  color?: 'white' | 'brown'; // noise only
  filter?: BiquadFilterType; // noise filter type; optional osc post-filter
  q?: number; // filter Q
  ff0?: number; // osc post-filter cutoff start Hz (defaults to f0)
  ff1?: number; // osc post-filter cutoff end Hz (defaults to f1)
  verb?: number; // reverb send amount (0..1)
}

export type SoundSpec = readonly Voice[];

const o = (
  wave: OscillatorType, f0: number, f1: number, dur: number, vol: number, extra: Partial<Voice> = {},
): Voice => ({ kind: 'osc', wave, f0, f1, dur, vol, ...extra });
const n = (
  filter: BiquadFilterType, f0: number, f1: number, dur: number, vol: number, extra: Partial<Voice> = {},
): Voice => ({ kind: 'noise', filter, f0, f1, dur, vol, ...extra });
const click = (vol = 0.09, f0 = 3200, delay = 0): Voice =>
  n('highpass', f0, f0 * 0.55, 0.018, vol, { delay, attack: 0.001 });
const thump = (f0: number, f1: number, dur: number, vol: number, delay = 0, verb = 0.05): Voice =>
  o('sine', f0, f1, dur, vol, { delay, attack: 0.003, verb });

export const SOUNDS: Record<SoundId, SoundSpec> = {
  pistol: [
    o('sawtooth', 185, 58, 0.11, 0.14, { filter: 'lowpass', ff0: 1400, ff1: 500, q: 0.7, verb: 0.06 }),
    n('lowpass', 1700, 420, 0.1, 0.18, { q: 0.6, verb: 0.07 }),
    thump(120, 42, 0.13, 0.18),
    click(0.06, 2800),
  ],
  smg: [
    o('sawtooth', 310, 135, 0.042, 0.08, { filter: 'bandpass', ff0: 1800, ff1: 1000, q: 1.0 }),
    n('bandpass', 1500, 2600, 0.032, 0.12, { q: 1.2 }),
    click(0.08, 3600, 0.015),
  ],
  shotgun: [
    n('bandpass', 1300, 260, 0.2, 0.24, { q: 0.7, verb: 0.15 }),
    n('highpass', 3600, 1400, 0.06, 0.14, { q: 0.7 }),
    o('sawtooth', 170, 45, 0.2, 0.12, { filter: 'lowpass', ff0: 900, ff1: 250, q: 0.6, verb: 0.08 }),
    thump(105, 30, 0.3, 0.22, 0.01),
  ],
  ar: [
    o('sawtooth', 180, 62, 0.07, 0.11, { filter: 'lowpass', ff0: 1300, ff1: 420, q: 0.8, verb: 0.06 }),
    n('bandpass', 1500, 520, 0.065, 0.17, { q: 0.7, verb: 0.07 }),
    thump(125, 48, 0.085, 0.12),
    click(0.07, 3000),
  ],
  sniper: [
    n('lowpass', 2700, 150, 0.42, 0.3, { q: 0.5, verb: 0.25 }),
    n('lowpass', 800, 90, 0.55, 0.22, { color: 'brown', q: 0.5, verb: 0.2 }),
    o('sine', 160, 28, 0.4, 0.26, { verb: 0.12 }),
    o('sawtooth', 190, 40, 0.18, 0.1, { filter: 'lowpass', ff0: 1000, ff1: 200, q: 0.7, verb: 0.1 }),
    click(0.14, 2200),
  ],
  deagle: [
    o('sawtooth', 190, 48, 0.14, 0.16, { filter: 'lowpass', ff0: 1500, ff1: 320, q: 0.8, verb: 0.08 }),
    n('lowpass', 2200, 320, 0.15, 0.24, { q: 0.6, verb: 0.1 }),
    thump(105, 38, 0.17, 0.2),
    click(0.1, 3000),
  ],
  m4: [
    o('square', 205, 74, 0.055, 0.09, { filter: 'lowpass', ff0: 1600, ff1: 600, q: 0.8 }),
    n('bandpass', 1900, 680, 0.055, 0.15, { q: 0.75, verb: 0.05 }),
    thump(150, 60, 0.06, 0.08),
    click(0.08, 3400),
  ],
  p90: [
    o('square', 310, 140, 0.04, 0.075, { filter: 'bandpass', ff0: 900, ff1: 1600, q: 1.1 }),
    n('bandpass', 2300, 1000, 0.042, 0.12, { q: 1.0, verb: 0.03 }),
    click(0.07, 3800),
  ],
  fists: [
    n('bandpass', 380, 1200, 0.085, 0.14, { q: 1.3, attack: 0.01, verb: 0.04 }),
    thump(110, 55, 0.09, 0.14, 0.015),
    n('lowpass', 600, 180, 0.07, 0.08, { q: 0.6, delay: 0.01 }),
  ],
  hurt: [
    o('sawtooth', 210, 80, 0.16, 0.17, { filter: 'lowpass', ff0: 900, ff1: 300, q: 1.1, verb: 0.05 }),
    n('lowpass', 560, 200, 0.09, 0.13, { q: 0.6 }),
    o('square', 140, 70, 0.13, 0.08, { delay: 0.01 }),
  ],
  kill: [
    o('triangle', 520, 790, 0.1, 0.17, { verb: 0.08 }),
    o('triangle', 790, 1060, 0.14, 0.16, { delay: 0.075, verb: 0.1 }),
    o('sine', 1580, 1580, 0.18, 0.05, { delay: 0.075, verb: 0.12 }),
    click(0.05, 4200, 0.07),
  ],
  death: [
    o('sawtooth', 300, 60, 0.5, 0.2, { filter: 'lowpass', ff0: 1400, ff1: 160, q: 0.9, verb: 0.1 }),
    n('lowpass', 800, 120, 0.3, 0.18, { color: 'brown', q: 0.5, verb: 0.08 }),
    thump(100, 30, 0.42, 0.18, 0.01),
  ],
  pickup: [
    o('sine', 600, 880, 0.08, 0.13, { verb: 0.06 }),
    o('sine', 880, 990, 0.1, 0.06, { delay: 0.05, verb: 0.08 }),
  ],
  gunpickup: [
    click(0.09, 2200),
    o('square', 330, 440, 0.07, 0.1, { delay: 0.01, filter: 'lowpass', ff0: 1800, ff1: 1800, q: 0.7 }),
    o('square', 440, 680, 0.1, 0.1, { delay: 0.07, filter: 'lowpass', ff0: 2200, ff1: 2200, q: 0.7, verb: 0.06 }),
  ],
  reload: [
    n('bandpass', 2600, 1500, 0.035, 0.15, { q: 2.2 }),
    o('square', 190, 140, 0.04, 0.07, { filter: 'lowpass', ff0: 1000, ff1: 700, q: 0.8 }),
    n('bandpass', 1800, 1100, 0.028, 0.09, { q: 2.4, delay: 0.06 }),
  ],
  reloaded: [
    n('lowpass', 800, 300, 0.045, 0.14, { q: 1.0, color: 'brown' }),
    o('triangle', 220, 330, 0.09, 0.11, { delay: 0.02, verb: 0.05 }),
    o('square', 440, 550, 0.07, 0.05, { delay: 0.07, filter: 'lowpass', ff0: 1400, ff1: 1400, q: 0.7 }),
  ],
  heal: [
    o('sine', 520, 660, 0.16, 0.12, { verb: 0.1 }),
    o('sine', 660, 900, 0.22, 0.1, { delay: 0.11, verb: 0.12 }),
    o('triangle', 1320, 1320, 0.18, 0.035, { delay: 0.16, verb: 0.14 }),
  ],
  click: [
    o('triangle', 700, 520, 0.035, 0.07, { verb: 0.02 }),
    click(0.04, 4000),
  ],
  empty: [
    n('highpass', 3000, 2200, 0.03, 0.1, { q: 0.6 }),
    o('triangle', 260, 180, 0.025, 0.05),
    click(0.04, 4200, 0.025),
  ],
  win: [
    o('triangle', 523.25, 523.25, 0.14, 0.17, { verb: 0.1 }),
    o('triangle', 659.25, 659.25, 0.14, 0.17, { delay: 0.13, verb: 0.1 }),
    o('triangle', 783.99, 783.99, 0.14, 0.17, { delay: 0.26, verb: 0.1 }),
    o('triangle', 1046.5, 1046.5, 0.36, 0.19, { delay: 0.39, verb: 0.14 }),
    o('sine', 523.25, 523.25, 0.36, 0.07, { delay: 0.39, verb: 0.12 }),
  ],
  lose: [
    o('triangle', 392, 370, 0.22, 0.14, { verb: 0.08 }),
    o('triangle', 294, 250, 0.3, 0.14, { delay: 0.2, verb: 0.1 }),
  ],
  // Match-start cue: bugle call (G4-C5-E5-G5) + snare tap, 0.7-0.9 s so it doesn't mask the drop.
  start: [
    n('bandpass', 1800, 1200, 0.1, 0.2, { color: 'white', q: 1, attack: 0.002, delay: 0.36 }), // snare tap
    o('sawtooth', 392, 392, 0.12, 0.14, { attack: 0.02, filter: 'lowpass', ff0: 2600, ff1: 1800, q: 0.8 }), // bugle G4
    o('sine', 392, 392, 0.12, 0.07, { attack: 0.02 }), // bugle G4 body
    o('sawtooth', 523, 523, 0.12, 0.14, { delay: 0.12, attack: 0.02, filter: 'lowpass', ff0: 2600, ff1: 1800, q: 0.8 }), // bugle C5
    o('sine', 523, 523, 0.12, 0.07, { delay: 0.12, attack: 0.02 }), // bugle C5 body
    o('sawtooth', 659, 659, 0.12, 0.15, { delay: 0.24, attack: 0.02, filter: 'lowpass', ff0: 2600, ff1: 1800, q: 0.8 }), // bugle E5
    o('sine', 659, 659, 0.12, 0.075, { delay: 0.24, attack: 0.02 }), // bugle E5 body
    o('sawtooth', 784, 784, 1, 0.18, { delay: 0.36, attack: 0.02, filter: 'lowpass', ff0: 2600, ff1: 1800, q: 0.8, verb: 0.35 }), // bugle G5
    o('sine', 784, 784, 1, 0.09, { delay: 0.36, attack: 0.02 }), // bugle G5 body
  ],
};

export const SOUND_IDS = Object.keys(SOUNDS) as SoundId[];


interface SynthGraph {
  ctx: AudioContext;
  dry: GainNode; // volume-controlled sum of all voices
  verbSend: GainNode;
  convolver: ConvolverNode;
  white: AudioBuffer | null;
  brown: AudioBuffer | null;
  pool: GainNode[];
}

type OfflineCtor = new (channels: number, length: number, sampleRate: number) => OfflineAudioContext;

const VERB_SECONDS = 0.85;
const NOISE_SECONDS = 0.8;
const MAX_POOL = 48;

function audioCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  return w.AudioContext ?? w.webkitAudioContext ?? null;
}

function offlineCtor(): OfflineCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { OfflineAudioContext?: OfflineCtor; webkitOfflineAudioContext?: OfflineCtor };
  return w.OfflineAudioContext ?? w.webkitOfflineAudioContext ?? null;
}

function scheduleIdle(task: () => void): void {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(task, { timeout: 250 });
  } else {
    setTimeout(task, 0);
  }
}

function noiseData(sampleRate: number, brown: boolean): Float32Array {
  const len = Math.floor(sampleRate * NOISE_SECONDS);
  const d = new Float32Array(len);
  let last = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    if (brown) {
      last = (last + 0.02 * w) / 1.02;
      d[i] = last * 3.2;
    } else {
      d[i] = w;
    }
  }
  return d;
}

function impulseData(sampleRate: number): [Float32Array, Float32Array] {
  const len = Math.floor(sampleRate * VERB_SECONDS);
  const out: [Float32Array, Float32Array] = [new Float32Array(len), new Float32Array(len)];
  for (const d of out) {
    for (let i = 0; i < len; i++) {
      const t = i / len;
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 2.8);
    }
  }
  return out;
}

function toAudioBuffer(ctx: BaseAudioContext, ...channels: Float32Array[]): AudioBuffer {
  const buf = ctx.createBuffer(channels.length, channels[0]!.length, ctx.sampleRate);
  channels.forEach((d, i) => buf.getChannelData(i).set(d));
  return buf;
}

/** Schedule one Voice layer on any WebAudio context (live fallback or offline bake). */
function scheduleVoice(
  ctx: BaseAudioContext,
  dry: GainNode,
  verbSend: GainNode | null,
  white: AudioBuffer | null,
  brown: AudioBuffer | null,
  v: Voice,
  t0: number,
): void {
  const dur = Math.max(0.01, v.dur);
  const attack = Math.max(0.001, Math.min(v.attack ?? 0.004, dur * 0.45));
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0.0001, t0);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, v.vol), t0 + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);

  if (v.kind === 'osc') {
    const osc = ctx.createOscillator();
    osc.type = v.wave ?? 'sine';
    osc.frequency.setValueAtTime(Math.max(20, v.f0), t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, v.f1), t0 + dur);
    let node: AudioNode = osc;
    if (v.filter) {
      const bq = ctx.createBiquadFilter();
      bq.type = v.filter;
      bq.Q.value = v.q ?? 0.8;
      bq.frequency.setValueAtTime(Math.max(30, v.ff0 ?? v.f0), t0);
      bq.frequency.exponentialRampToValueAtTime(Math.max(30, v.ff1 ?? v.f1), t0 + dur);
      osc.connect(bq);
      node = bq;
    }
    node.connect(gain);
    osc.start(t0);
    osc.stop(t0 + dur + 0.03);
  } else {
    const src = ctx.createBufferSource();
    src.buffer = v.color === 'brown' ? brown : white;
    src.loop = true;
    const bq = ctx.createBiquadFilter();
    bq.type = v.filter ?? 'bandpass';
    bq.Q.value = v.q ?? 0.8;
    bq.frequency.setValueAtTime(Math.max(30, v.f0), t0);
    bq.frequency.exponentialRampToValueAtTime(Math.max(30, v.f1), t0 + dur);
    src.connect(bq).connect(gain);
    src.start(t0, Math.random() * 0.4);
    src.stop(t0 + dur + 0.03);
  }

  gain.connect(dry);
  const verb = v.verb ?? 0;
  if (verb > 0 && verbSend) {
    const send = ctx.createGain();
    send.gain.value = verb;
    gain.connect(send).connect(verbSend);
  }
}

/**
 * Reusable WebAudio synth graph: compressor + tiny generated reverb room, shared noise buffers,
 * a `emit(spec)` that schedules one SoundSpec of layered voices, and idle offline baking so
 * repeated plays are a single BufferSource -> pooled GainNode.
 */
export class Synth {
  private graph: SynthGraph | null = null;
  private volume = 0.55;
  private whiteData: Float32Array | null = null;
  private brownData: Float32Array | null = null;
  private verbData: [Float32Array, Float32Array] | null = null;
  private baked = new WeakMap<SoundSpec, AudioBuffer>();
  private prepStarted = false;
  private prepPhase = 0;
  private pendingSpecs: SoundSpec[] | null = null;

  get context(): AudioContext | null {
    return this.graph?.ctx ?? null;
  }

  setVolume(v: number): void {
    this.volume = Math.max(0, Math.min(1, v));
    const g = this.graph;
    if (g) {
      g.dry.gain.cancelScheduledValues(g.ctx.currentTime);
      g.dry.gain.setTargetAtTime(this.volume, g.ctx.currentTime, 0.02);
    }
  }

  /** Must be called from a user gesture at least once. */
  unlock(): void {
    const existing = this.graph;
    if (existing) {
      this.resume(existing.ctx);
      if (!this.prepStarted) this.prepare();
      return;
    }
    const g = this.ensureGraph();
    if (!g) return;
    this.resume(g.ctx);
    if (!this.prepStarted) this.prepare();
  }

  /** Idle-builds context, noise/impulse buffers and baked sounds without blocking a click. */
  prepare(): void {
    if (this.prepStarted || !audioCtor()) return;
    this.prepStarted = true;
    scheduleIdle(() => this.prepStep());
  }

  /** Schedule a layered SoundSpec; plays a baked buffer when ready, else synthesizes live. */
  emit(spec: SoundSpec): void {
    const g = this.graph;
    if (!g) return;
    // Scheduling works while suspended too: the graph starts as soon as resume() resolves.
    this.resume(g.ctx);
    const buf = this.baked.get(spec);
    if (buf) {
      this.playBuffer(g, buf);
      return;
    }
    this.ensureLiveBuffers(g, spec);
    const t = g.ctx.currentTime;
    for (const v of spec) scheduleVoice(g.ctx, g.dry, g.verbSend, g.white, g.brown, v, t + (v.delay ?? 0));
  }

  private resume(ctx: AudioContext): void {
    if (ctx.state === 'suspended' || (ctx.state as string) === 'interrupted') void ctx.resume();
  }

  private ensureGraph(): SynthGraph | null {
    if (this.graph) return this.graph;
    const Ctor = audioCtor();
    if (!Ctor) return null;
    try {
      const ctx = new Ctor();
      const dry = ctx.createGain();
      dry.gain.value = this.volume;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 16;
      comp.ratio.value = 6;
      comp.attack.value = 0.003;
      comp.release.value = 0.16;
      dry.connect(comp).connect(ctx.destination);

      // Short generated room tail so shots and chimes have some air.
      const convolver = ctx.createConvolver();
      const verbSend = ctx.createGain();
      verbSend.gain.value = 1;
      const verbWet = ctx.createGain();
      verbWet.gain.value = 0.9;
      verbSend.connect(convolver).connect(verbWet).connect(dry);

      const g: SynthGraph = { ctx, dry, verbSend, convolver, white: null, brown: null, pool: [] };
      this.graph = g;
      return g;
    } catch {
      return null; // audio unavailable
    }
  }

  private prepStep(): void {
    const g = this.graph ?? this.ensureGraph();
    if (!g) {
      this.prepStarted = false;
      return;
    }
    try {
      switch (this.prepPhase) {
        case 0:
          this.whiteData ??= noiseData(g.ctx.sampleRate, false);
          break;
        case 1:
          this.brownData ??= noiseData(g.ctx.sampleRate, true);
          break;
        case 2:
          this.verbData ??= impulseData(g.ctx.sampleRate);
          break;
        case 3:
          g.white ??= toAudioBuffer(g.ctx, this.whiteData!);
          g.brown ??= toAudioBuffer(g.ctx, this.brownData!);
          break;
        case 4:
          if (!g.convolver.buffer) {
            g.convolver.buffer = toAudioBuffer(g.ctx, this.verbData![0], this.verbData![1]);
          }
          this.pendingSpecs ??= SOUND_IDS.map((id) => SOUNDS[id]);
          break;
        default:
          this.bakeNext(g);
          return;
      }
      this.prepPhase++;
      scheduleIdle(() => this.prepStep());
    } catch {
      this.prepStarted = false;
    }
  }

  private bakeNext(g: SynthGraph): void {
    const Offline = offlineCtor();
    const pending = this.pendingSpecs;
    if (!Offline || !pending) return;
    while (pending.length > 0) {
      const spec = pending.shift()!;
      if (this.baked.has(spec)) continue;
      let job: Promise<AudioBuffer>;
      try {
        job = this.bakeSpec(Offline, g.ctx.sampleRate, spec);
      } catch {
        continue;
      }
      job.then(
        (buf) => { this.baked.set(spec, buf); },
        () => { /* keep live synthesis as the fallback for this spec */ },
      ).finally(() => {
        if (pending.length > 0) scheduleIdle(() => this.prepStep());
      });
      return;
    }
  }

  private bakeSpec(Ctor: OfflineCtor, sampleRate: number, spec: SoundSpec): Promise<AudioBuffer> {
    let maxEnd = 0;
    let needWhite = false;
    let needBrown = false;
    let needVerb = false;
    for (const v of spec) {
      maxEnd = Math.max(maxEnd, (v.delay ?? 0) + Math.max(0.01, v.dur) + 0.03);
      if (v.kind === 'noise') {
        if (v.color === 'brown') needBrown = true;
        else needWhite = true;
      }
      if ((v.verb ?? 0) > 0) needVerb = true;
    }
    const len = Math.max(1, Math.ceil((maxEnd + (needVerb ? VERB_SECONDS : 0)) * sampleRate));
    const off = new Ctor(2, len, sampleRate);
    const dry = off.createGain();
    dry.gain.value = 1;
    dry.connect(off.destination);
    let verbSend: GainNode | null = null;
    if (needVerb) {
      const conv = off.createConvolver();
      const vd = this.verbData!;
      conv.buffer = toAudioBuffer(off, vd[0], vd[1]);
      verbSend = off.createGain();
      verbSend.gain.value = 1;
      const wet = off.createGain();
      wet.gain.value = 0.9;
      verbSend.connect(conv).connect(wet).connect(dry);
    }
    const white = needWhite ? toAudioBuffer(off, this.whiteData!) : null;
    const brown = needBrown ? toAudioBuffer(off, this.brownData!) : null;
    for (const v of spec) scheduleVoice(off, dry, verbSend, white, brown, v, v.delay ?? 0);
    return off.startRendering();
  }

  private ensureLiveBuffers(g: SynthGraph, spec: SoundSpec): void {
    let needWhite = false;
    let needBrown = false;
    let needVerb = false;
    for (const v of spec) {
      if (v.kind === 'noise') {
        if (v.color === 'brown') needBrown = true;
        else needWhite = true;
      }
      if ((v.verb ?? 0) > 0) needVerb = true;
    }
    const sr = g.ctx.sampleRate;
    if (needWhite && !g.white) {
      this.whiteData ??= noiseData(sr, false);
      g.white = toAudioBuffer(g.ctx, this.whiteData);
    }
    if (needBrown && !g.brown) {
      this.brownData ??= noiseData(sr, true);
      g.brown = toAudioBuffer(g.ctx, this.brownData);
    }
    if (needVerb && !g.convolver.buffer) {
      this.verbData ??= impulseData(sr);
      g.convolver.buffer = toAudioBuffer(g.ctx, this.verbData[0], this.verbData[1]);
    }
  }

  private playBuffer(g: SynthGraph, buf: AudioBuffer): void {
    const out = g.pool.pop() ?? g.ctx.createGain();
    out.gain.value = 1;
    out.connect(g.dry);
    const src = g.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(out);
    src.addEventListener('ended', () => {
      src.disconnect();
      out.disconnect();
      if (g.pool.length < MAX_POOL) g.pool.push(out);
    }, { once: true });
    src.start();
  }
}

/** Game sound effects. */
export class Sfx {
  private synth = new Synth();
  private last = new Map<string, number>();
  muted = false;

  constructor() {
    this.muted = loadStore('foes-muted') === '1';
    this.synth.setVolume(this.muted ? 0 : 0.55);
    this.prepare();
  }

  /** Idle-builds context/buffers before or after a gesture; safe if audio is unavailable. */
  prepare(): void {
    this.synth.prepare();
  }

  /** Must be called from a user gesture at least once. */
  unlock(): void {
    this.synth.unlock();
    this.synth.setVolume(this.muted ? 0 : 0.55);
  }

  setMuted(m: boolean): void {
    this.muted = m;
    saveStore('foes-muted', m ? '1' : '0');
    this.synth.setVolume(m ? 0 : 0.55);
  }

  play(name: string): void {
    const ctx = this.synth.context;
    if (!ctx || this.muted) return;
    const now = performance.now();
    const minGap = 28;
    const prev = this.last.get(name) ?? 0;
    if (now - prev < minGap) return;
    this.last.set(name, now);
    const spec = SOUNDS[name as SoundId];
    if (!spec) return;
    this.synth.emit(spec);
  }
}
