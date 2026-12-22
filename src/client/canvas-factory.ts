// Environment-neutral 2D canvas creation: DOM canvas on the main thread, OffscreenCanvas in the
// sprite worker. Painters use the shared CanvasRenderingContext2D API in both environments.

export type SpriteImage = HTMLCanvasElement | OffscreenCanvas | ImageBitmap;

export interface Canvas2D {
  c: SpriteImage;
  x: CanvasRenderingContext2D;
}

export function createCanvas(w: number, h: number): Canvas2D {
  const width = Math.max(1, Math.round(w));
  const height = Math.max(1, Math.round(h));
  if (typeof document !== 'undefined') {
    const c = document.createElement('canvas');
    c.width = width;
    c.height = height;
    const x = c.getContext('2d');
    if (!x) throw new Error('2D canvas context unavailable');
    return { c, x };
  }
  const c = new OffscreenCanvas(width, height);
  const x = c.getContext('2d') as unknown as CanvasRenderingContext2D;
  return { c, x };
}

/** Convert an OffscreenCanvas to a transferable ImageBitmap; DOM canvases pass through. */
export function toTransferableImage(c: SpriteImage): SpriteImage {
  if (typeof OffscreenCanvas !== 'undefined' && c instanceof OffscreenCanvas) return c.transferToImageBitmap();
  return c;
}
