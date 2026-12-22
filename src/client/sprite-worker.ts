// Module worker: paints all world sprites off the main thread with OffscreenCanvas, converts
// them to transferable ImageBitmaps and sends them back in one message.

import { getSprites, type Sprites } from './sprites';
import { toTransferableImage, type SpriteImage } from './canvas-factory';

const scope = self as unknown as {
  addEventListener(type: 'message', listener: () => void): void;
  postMessage(message: unknown, transfer: Transferable[]): void;
};

scope.addEventListener('message', () => {
  const sprites: Sprites = getSprites();
  const transfer: Transferable[] = [];
  const convert = (img: SpriteImage): SpriteImage => {
    const out = toTransferableImage(img);
    if (out !== img && typeof ImageBitmap !== 'undefined' && out instanceof ImageBitmap) transfer.push(out);
    return out;
  };
  for (let b = 0; b < sprites.rocks.length; b++) {
    const set = sprites.rocks[b]!;
    for (let i = 0; i < set.length; i++) set[i] = convert(set[i]!);
  }
  for (let b = 0; b < sprites.decor.length; b++) {
    const set = sprites.decor[b]!;
    for (let i = 0; i < set.length; i++) {
      const d = set[i]!;
      set[i] = { c: convert(d.c), w: d.w, h: d.h };
    }
  }
  for (let i = 0; i < sprites.loot.length; i++) {
    const l = sprites.loot[i];
    if (l) sprites.loot[i] = convert(l);
  }
  for (let i = 0; i < sprites.gunLoot.length; i++) {
    const g = sprites.gunLoot[i];
    if (g) sprites.gunLoot[i] = { c: convert(g.c), w: g.w, h: g.h };
  }
  scope.postMessage(sprites, transfer);
});
