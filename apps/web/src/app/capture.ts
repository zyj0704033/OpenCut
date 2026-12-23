import { ROOT, catalog, layerForClip, sequenceDuration, type Draft } from '@opencut/core';
import { services } from './services.ts';

export interface CaptureOptions { sequenceId?: string; timeMs: number; /** 输出高度，宽按画布比例 */ height: number; type?: 'image/jpeg' | 'image/png' | 'image/webp'; quality?: number }

/** 渲染时间线某一刻的画面为图片。用于封面、首页缩略图，以及让 AI 看到画面。与预览、导出走同一渲染路径。 */
export async function captureFrame(draft: Draft, options: CaptureOptions): Promise<Blob> {
  return (await captureFrames(draft, [options.timeMs], options))[0]!;
}
/** 一次取多帧，复用同一个渲染器 */
export async function captureFrames(draft: Draft, timesMs: readonly number[], options: Omit<CaptureOptions, 'timeMs'>): Promise<Blob[]> {
  const { render, media, content, mattes, files } = services();
  const height = Math.max(2, Math.round(options.height)), width = Math.max(2, Math.round((height * draft.canvas.width) / draft.canvas.height));
  const canvas = new OffscreenCanvas(width, height);
  const frames = media.createFrameSource();
  const renderer = render.createRenderer(canvas, { frames, content, mattes, files, catalog });
  const type = options.type ?? 'image/jpeg', quality = options.quality ?? 0.85;
  const out: Blob[] = [];
  try {
    renderer.resize(width, height);
    for (const timeMs of timesMs) {
      await renderer.render(draft, options.sequenceId ?? ROOT, timeMs);
      out.push(await canvas.convertToBlob({ type, quality }));
    }
  } finally { renderer.dispose(); frames.dispose(); }
  return out;
}

/** 草稿封面：优先使用设置的封面，否则取开头附近画面 */
export async function captureCover(draft: Draft, height: number): Promise<Blob | null> {
  const { cover } = draft;
  const total = sequenceDuration(draft);
  if (!cover) return total ? captureFrame(draft, { timeMs: Math.min(1000, total / 2), height }) : null;
  const { content, files } = services();
  const h = Math.round(height), w = Math.round((h * draft.canvas.width) / draft.canvas.height);
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext('2d')!;
  const base = cover.source.kind === 'frame' ? await captureFrame(draft, { timeMs: cover.source.timeMs, height, type: 'image/png' })
    : await files.get(draft.assets[cover.source.assetId]!);
  if (base) {
    const image = await createImageBitmap(base);
    const scale = Math.max(w / image.width, h / image.height);
    g.drawImage(image, (w - image.width * scale) / 2, (h - image.height * scale) / 2, image.width * scale, image.height * scale);
    image.close();
  }
  const layers = cover.overlays.map((clip) => layerForClip(draft, clip, clip.durationMs / 2)).map((l) => ({ ...l, animations: [] })) as Parameters<typeof content.prepare>[1];
  await content.prepare(draft, layers);
  for (const layer of layers) {
    const raster = content.render(draft, layer, { width: w, height: h });
    if (!raster) continue;
    const { transform, opacity } = layer.clip, k = ((h / draft.canvas.height) * transform.scale) / raster.resolution;
    g.save();
    g.globalAlpha = opacity;
    g.translate(w * (0.5 + transform.x), h * (0.5 + transform.y));
    g.rotate((transform.rotation * Math.PI) / 180);
    g.scale(k * transform.stretchX, k * transform.stretchY);
    g.drawImage(raster.source, -raster.originX, -raster.originY);
    g.restore();
  }
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
}
