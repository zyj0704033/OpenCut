import { catalog, resolveParams, type Draft, type Params, type SceneLayer, type Size, type StickerClip } from '@opencut/core';
import type { TextFrame } from '../text/renderer.ts';
import type { FontLibrary } from '../text/fonts.ts';
import { faceArt } from './faces.ts';
import { festiveArt, frameArt, objectArt, socialArt } from './festive.ts';
import type { Art, Canvas2D } from './kit.ts';
import { markArt } from './marks.ts';
import { animalArt, foodArt, natureArt } from './things.ts';

export const stickers: Record<string, Art> = Object.fromEntries(
  Object.entries({ ...faceArt, ...markArt, ...natureArt, ...foodArt, ...animalArt, ...festiveArt, ...socialArt, ...objectArt, ...frameArt }).map(([id, art]) => [`sticker_${id}`, art]),
);
/** 动态贴纸每秒画面数；相位取整后各帧可缓存复用 */
const RATE = 30;

export function stickerSize(draft: Draft, clip: StickerClip): Size {
  const { width, height: h } = draft.canvas;
  if (stickers[clip.resourceId]?.fill) return { width, height: h };
  const r = catalog.getOf('sticker', clip.resourceId), height = (r?.baseSize ?? 0.3) * Math.min(draft.canvas.width, draft.canvas.height);
  return { width: height * (r?.aspect ?? 1), height };
}

/** 以 (cx, cy) 为中心画贴纸，scale 为每单位像素。half 仅对铺满画布的贴纸有意义 */
export function drawSticker(g: Canvas2D, id: string, cx: number, cy: number, scale: number, phase: number, params: Params = {}, half = { w: 50, h: 50 }): void {
  const art = stickers[id];
  if (!art) return;
  const resolved = resolveParams(catalog.get(id), params);
  const paint = (c: Canvas2D) => { c.save(); c.translate(cx, cy); c.scale(scale, scale); art.draw(c, phase, resolved, half); c.restore(); };
  if (!art.outline) { paint(g); return; }
  // 白边：把图形剪影沿圆周错开铺一圈，再盖上本体
  const { width, height } = g.canvas, body = new OffscreenCanvas(width, height), b = body.getContext('2d')!;
  paint(b);
  const mask = new OffscreenCanvas(width, height), m = mask.getContext('2d')!;
  m.drawImage(body, 0, 0); m.globalCompositeOperation = 'source-in'; m.fillStyle = '#ffffff'; m.fillRect(0, 0, width, height);
  const r = art.outline * scale;
  for (let i = 0; i < 20; i++) g.drawImage(mask, Math.cos((i / 20) * Math.PI * 2) * r, Math.sin((i / 20) * Math.PI * 2) * r);
  g.drawImage(body, 0, 0);
}

export function stickerFrame(draft: Draft, layer: SceneLayer<StickerClip>, fonts: FontLibrary): TextFrame | null {
  const { clip, localMs } = layer, art = stickers[clip.resourceId], size = stickerSize(draft, clip);
  if (art?.fonts && !fonts.ready(art.fonts, null)) { void fonts.load(art.fonts, null); return null; }
  const frames = Math.max(1, Math.round(((art?.period ?? 0) / 1000) * RATE)), period = Math.max(1, art?.period ?? 1);
  const index = art?.period ? Math.floor((((localMs % period) + period) % period) / period * frames + 1e-6) % frames : 0;
  // 铺满画布的按短边计单位，其余按自身高度
  const unit = (art?.fill ? Math.min(size.width, size.height) : size.height) / 100;
  return {
    ...size, padX: art?.fill ? 0 : size.height * 0.08, padY: art?.fill ? 0 : size.height * 0.08, still: true, state: `${clip.resourceId}|${size.width}x${size.height}|${index}|${JSON.stringify(clip.params)}`,
    paint: (g, s) => drawSticker(g, clip.resourceId, s.originX, s.originY, unit * s.resolution, index / frames, clip.params, { w: size.width / unit / 2, h: size.height / unit / 2 }),
  };
}
