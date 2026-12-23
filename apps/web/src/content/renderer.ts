import type { Draft, SceneLayer, Size, StickerClip, TextClip } from '@opencut/core';
import type { AssetFiles, ContentRenderer, RasterLayer } from '@/contracts';
import { Lru } from './cache.ts';
import { stickerFrame, stickerSize, stickers } from './stickers/index.ts';
import { FontLibrary } from './text/fonts.ts';
import { TextRenderer } from './text/renderer.ts';

type ContentClip = TextClip | StickerClip;
/** 位图最长边，超过部分靠放大 */
const MAX_SIDE = 4096;
/** 缓存位图的总像素上限，约 200MB */
const CACHE_PIXELS = 50_000_000;
/** 动态画面轮换使用的位图数，避免每帧新建 */
const RING = 4;

/** 分辨率归到 2^(1/4) 的档位再取大：连续缩放时不必每帧重画，静止时最多略高于所需 */
const quantize = (r: number) => 2 ** (Math.ceil(Math.log2(r) * 4 - 1e-6) / 4);

export function createContentRenderer({ files }: { files: AssetFiles }): ContentRenderer {
  const fonts = new FontLibrary(files), text = new TextRenderer(fonts);
  const cache = new Lru<RasterLayer>(CACHE_PIXELS);
  const rings = new Map<string, { canvases: OffscreenCanvas[]; at: number }>();

  /** 动态文字的位图：同一片段轮换几张 */
  function borrow(id: string, width: number, height: number): OffscreenCanvas {
    let ring = rings.get(id);
    if (!ring) { ring = { canvases: [], at: 0 }; rings.set(id, ring); if (rings.size > 12) rings.delete(rings.keys().next().value!); }
    ring.at = (ring.at + 1) % RING;
    const old = ring.canvases[ring.at];
    if (old && old.width === width && old.height === height) { const g = old.getContext('2d')!; g.reset(); return old; }
    return (ring.canvases[ring.at] = new OffscreenCanvas(width, height));
  }
  const measure = (draft: Draft, clip: ContentClip): Size => (clip.type === 'text' ? text.measure(draft, clip) : stickerSize(draft, clip));

  return {
    measure,
    prepare: async (draft, layers) => { await Promise.all(layers.map((l) => (l.clip.type === 'text' ? text.prepare(draft, l.clip) : fonts.load(stickers[l.clip.resourceId]?.fonts ?? [], null)))); },
    render(draft: Draft, layer: SceneLayer<ContentClip>, view: Size): RasterLayer | null {
      const { clip } = layer, { transform: t } = clip;
      const frame = clip.type === 'text' ? text.frame(draft, layer as SceneLayer<TextClip>) : stickerFrame(draft, layer as SceneLayer<StickerClip>, fonts);
      if (!frame) return null;
      const wanted = (view.height / draft.canvas.height) * Math.max(0.02, t.scale * Math.max(t.stretchX, t.stretchY));
      const resolution = Math.min(quantize(wanted), MAX_SIDE / Math.max(frame.width + frame.padX * 2, frame.height + frame.padY * 2));
      const key = `${frame.state}|${resolution.toFixed(4)}`;
      const known = cache.get(key);
      if (known) return known;
      const width = Math.max(1, Math.ceil((frame.width + frame.padX * 2) * resolution)), height = Math.max(1, Math.ceil((frame.height + frame.padY * 2) * resolution));
      const canvas = frame.still ? new OffscreenCanvas(width, height) : borrow(clip.id, width, height);
      const surface = { width, height, resolution, originX: width / 2, originY: height / 2 };
      frame.paint(canvas.getContext('2d')!, surface);
      const raster: RasterLayer = { source: canvas, width, height, resolution, originX: surface.originX, originY: surface.originY, key };
      if (frame.still) cache.set(key, raster, width * height);
      return raster;
    },
  };
}
