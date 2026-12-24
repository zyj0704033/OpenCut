/** 图片素材：静态图为一帧，动图解出全部帧。过大的图按上限缩小，显示尺寸仍以原图为准。 */
export interface ImageSet { width: number; height: number; /** 静态图为 0 */ durationMs: number; frames: { startMs: number; bitmap: ImageBitmap }[] }

const MAX_SIDE = 4096, ANIMATION_BYTES = 256 << 20;
const TYPES: [string, (d: Uint8Array) => boolean][] = [
  ['image/gif', (d) => d[0] === 0x47 && d[1] === 0x49 && d[2] === 0x46],
  ['image/png', (d) => d[0] === 0x89 && d[1] === 0x50],
  ['image/webp', (d) => d[0] === 0x52 && d[8] === 0x57 && d[9] === 0x45],
  ['image/avif', (d) => d[4] === 0x66 && d[8] === 0x61 && d[9] === 0x76 && d[10] === 0x69],
];
const fit = (width: number, height: number, limit: number): ImageBitmapOptions => {
  const k = Math.min(1, limit / Math.max(width, height));
  return k < 1 ? { resizeWidth: Math.max(1, Math.round(width * k)), resizeHeight: Math.max(1, Math.round(height * k)), resizeQuality: 'high' } : {};
};

async function animated(blob: Blob, type: string): Promise<ImageSet | null> {
  if (typeof ImageDecoder === 'undefined' || !(await ImageDecoder.isTypeSupported(type))) return null;
  const decoder = new ImageDecoder({ data: await blob.arrayBuffer(), type });
  try {
    await decoder.tracks.ready;
    await decoder.completed;
    const track = decoder.tracks.selectedTrack;
    if (!track || !track.animated || track.frameCount < 2) return null;
    const frames: ImageSet['frames'] = [];
    let at = 0, width = 0, height = 0;
    for (let i = 0; i < track.frameCount; i++) {
      const { image } = await decoder.decode({ frameIndex: i });
      if (!i) { width = image.displayWidth; height = image.displayHeight; }
      const share = Math.sqrt(ANIMATION_BYTES / (track.frameCount * width * height * 4));
      frames.push({ startMs: at, bitmap: await createImageBitmap(image, fit(width, height, Math.max(width, height) * Math.min(1, share))) });
      // 浏览器把过短的帧间隔按 100ms 播放，此处保持一致
      const ms = (image.duration ?? 100_000) / 1000;
      at += ms < 11 ? 100 : ms;
      image.close();
    }
    return { width, height, durationMs: Math.round(at), frames };
  } finally { decoder.close(); }
}

/** svg：矢量图要借助页面栅格化，在线程里使用时由外部代办 */
export async function loadImage(blob: Blob, svg: (blob: Blob) => Promise<ImageBitmap | null> = loadSvg): Promise<ImageSet | null> {
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer()), type = TYPES.find(([, test]) => test(head))?.[0];
  if (type) { const set = await animated(blob, type).catch(() => null); if (set) return set; }
  let source: ImageBitmap | null = await createImageBitmap(blob).catch(() => null);
  if (!source && (blob.type.includes('svg') || /^\s*(<\?xml|<svg|<!--)/.test(await blob.slice(0, 256).text()))) source = await svg(blob);
  if (!source) return null;
  const { width, height } = source, resize = fit(width, height, MAX_SIDE);
  if (resize.resizeWidth) { const small = await createImageBitmap(source, resize); source.close(); source = small; }
  return { width, height, durationMs: 0, frames: [{ startMs: 0, bitmap: source }] };
}
export async function loadSvg(blob: Blob): Promise<ImageBitmap | null> {
  if (typeof document === 'undefined') return null;
  const url = URL.createObjectURL(blob.type.includes('svg') ? blob : new Blob([blob], { type: 'image/svg+xml' })), image = new Image();
  try {
    image.src = url;
    await image.decode();
    // 矢量图按较大尺寸栅格化，放大后仍清晰
    const w = image.naturalWidth || 1000, h = image.naturalHeight || 1000, k = Math.max(1, 2000 / Math.max(w, h));
    return await createImageBitmap(image, { resizeWidth: Math.round(w * k), resizeHeight: Math.round(h * k) });
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}
export function frameAt(set: ImageSet, ms: number): number {
  let i = set.frames.length - 1;
  while (i > 0 && set.frames[i]!.startMs > ms + 0.75) i--;
  return i;
}
