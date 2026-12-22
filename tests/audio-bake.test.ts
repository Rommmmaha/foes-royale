import { afterEach, describe, expect, test } from 'bun:test';
import { Sfx, SOUND_IDS, SOUNDS, Synth } from '../src/client/audio';

class FakeParam {
  value = 0;
  setValueAtTime() {}
  exponentialRampToValueAtTime() {}
  cancelScheduledValues() {}
  setTargetAtTime() {}
}

class FakeNode {
  gain = new FakeParam();
  frequency = new FakeParam();
  Q = new FakeParam();
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
  buffer: unknown = null;
  loop = false;
  type = '';
  ended: (() => void) | null = null;
  connect(target: FakeNode): FakeNode { return target; }
  disconnect() {}
  addEventListener(type: string, listener: () => void) { if (type === 'ended') this.ended = listener; }
  start(_when?: number, _offset?: number) {}
  stop(_when?: number) {}
}

class FakeBuffer {
  channels: Float32Array[];
  sampleRate: number;
  constructor(channels: number, length: number, sampleRate: number) {
    this.channels = Array.from({ length: channels }, () => new Float32Array(length));
    this.sampleRate = sampleRate;
  }
  getChannelData(ch: number): Float32Array { return this.channels[ch]!; }
}

let oscCount = 0;
let bufferStarts = 0;
let offlineCount = 0;

class FakeBaseContext {
  sampleRate = 8000;
  destination = new FakeNode();
  createGain(): FakeNode { return new FakeNode(); }
  createDynamicsCompressor(): FakeNode { return new FakeNode(); }
  createConvolver(): FakeNode { return new FakeNode(); }
  createBiquadFilter(): FakeNode { return new FakeNode(); }
  createBuffer(channels: number, length: number, sampleRate: number): FakeBuffer {
    return new FakeBuffer(channels, length, sampleRate);
  }
  createOscillator(): FakeNode {
    oscCount++;
    return new FakeNode();
  }
  createBufferSource(): FakeNode {
    const node = new FakeNode();
    node.start = () => { bufferStarts++; if (node.ended) node.ended(); };
    return node;
  }
}

class FakeAudioContext extends FakeBaseContext {
  state = 'suspended';
  resume(): Promise<void> { this.state = 'running'; return Promise.resolve(); }
}

class FakeOfflineAudioContext extends FakeBaseContext {
  constructor(_channels: number, _length: number, _sampleRate: number) {
    super();
    offlineCount++;
  }
  startRendering(): Promise<FakeBuffer> {
    return Promise.resolve(new FakeBuffer(2, 1, this.sampleRate));
  }
}

const savedWindow = (globalThis as { window?: unknown }).window;

afterEach(() => {
  if (savedWindow === undefined) delete (globalThis as { window?: unknown }).window;
  else (globalThis as { window?: unknown }).window = savedWindow;
  oscCount = 0;
  bufferStarts = 0;
  offlineCount = 0;
});

async function waitFor(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
}

describe('audio baking', () => {
  test('headless prepare/unlock/play are safe without AudioContext', () => {
    delete (globalThis as { window?: unknown }).window;
    const sfx = new Sfx();
    expect(() => {
      sfx.prepare();
      sfx.unlock();
      sfx.play('ar');
      sfx.setMuted(true);
      sfx.play('ar');
      sfx.setMuted(false);
    }).not.toThrow();
  });

  test('prepare bakes every sound spec and emit switches to baked buffers', async () => {
    (globalThis as { window?: unknown }).window = {
      AudioContext: FakeAudioContext,
      OfflineAudioContext: FakeOfflineAudioContext,
    };
    const synth = new Synth();
    synth.prepare();
    synth.unlock();
    const spec = SOUNDS.ar;
    const beforeOsc = oscCount;
    synth.emit(spec); // live fallback before baking finishes
    expect(oscCount).toBeGreaterThan(beforeOsc);

    await waitFor(() => offlineCount >= SOUND_IDS.length);
    await new Promise((r) => setTimeout(r, 10));
    expect(offlineCount).toBe(SOUND_IDS.length);

    const oscsAfterBake = oscCount;
    const startsBefore = bufferStarts;
    synth.emit(spec);
    expect(oscCount).toBe(oscsAfterBake);
    expect(bufferStarts).toBe(startsBefore + 1);
  });

  test('Sfx keeps the 28 ms per-sound throttle and mute behavior', async () => {
    (globalThis as { window?: unknown }).window = {
      AudioContext: FakeAudioContext,
      OfflineAudioContext: FakeOfflineAudioContext,
    };
    const sfx = new Sfx();
    await waitFor(() => offlineCount >= SOUND_IDS.length);
    await new Promise((r) => setTimeout(r, 10));
    sfx.unlock();
    let starts = bufferStarts;
    sfx.play('ar');
    sfx.play('ar');
    expect(bufferStarts).toBe(starts + 1);
    sfx.setMuted(true);
    sfx.play('ar');
    expect(bufferStarts).toBe(starts + 1);
    sfx.setMuted(false);
    await new Promise((r) => setTimeout(r, 32));
    sfx.play('ar');
    expect(bufferStarts).toBe(starts + 2);
  });
});
