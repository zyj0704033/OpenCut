import { createDraft, layerForClip, makeClip, catalog, type SceneLayer, type StickerClip, type TextClip } from '@opencut/core';
import { createContentRenderer } from '../renderer.ts';
import { templateSize } from './build.ts';
import { drawPlaceholder } from './placeholder.ts';
import type { ProjectTemplate } from './templates.ts';

let renderer: ReturnType<typeof createContentRenderer> | null = null;
/** 模板封面：某一拍的占位画面叠上文字与贴纸，版式与套用后一致；缺省取标题最完整的时刻 */
export async function drawPoster(canvas: HTMLCanvasElement, t: ProjectTemplate, atBeat?: number): Promise<void> {
  renderer ??= createContentRenderer({ files: { put: async () => '', get: async () => null, setResourceResolver: () => undefined } });
  const size = templateSize(t), base = createDraft({ id: 'poster' }), draft = { ...base, canvas: { ...base.canvas, ...size } }, view = { width: canvas.width, height: canvas.height };
  const title = t.texts.find((x) => x.template) ?? t.texts[0]!, at = atBeat ?? title.at + title.beats * 0.6, beat = 1000;
  const here = <T extends { at: number; beats: number }>(list: readonly T[] | undefined) => (list ?? []).filter((x) => x.at <= at && x.at + x.beats > at);
  const layers: SceneLayer<TextClip | StickerClip>[] = [];
  for (const s of here(t.stickers)) layers.push(layer(makeClip({ id: 'poster', type: 'sticker', resourceId: s.id, startMs: 0, durationMs: s.beats * beat, params: s.params ?? {}, transform: { x: s.x ?? 0, y: s.y ?? 0, scale: s.scale ?? 1 } }), (at - s.at) * beat));
  for (const x of here(t.texts)) {
    const resource = x.template ? catalog.getOf('textTemplate', x.template)! : null, preset = x.style ? catalog.getOf('textStyle', x.style)!.style : {};
    layers.push(layer(makeClip({ id: 'poster', type: 'text', startMs: 0, durationMs: Math.max(3000, x.beats * beat), transform: { x: x.x ?? 0, y: x.y ?? 0, scale: x.scale ?? 1 }, text: resource ? { content: x.slots?.[0] ?? '', template: { resourceId: resource.id, slots: x.slots ?? [], params: {} } } : { content: x.content ?? '', style: { ...preset, fontSize: x.size ?? 8, ...(x.font ? { fontId: x.font } : {}), ...(x.vertical ? { direction: 'vertical' as const, align: 'left' as const } : {}) } } }), (at - x.at) * beat));
  }
  function layer(clip: TextClip | StickerClip, timeMs: number) { return layerForClip(draft, clip, Math.min(timeMs, clip.durationMs - 1)) as SceneLayer<TextClip | StickerClip>; }
  await renderer.prepare(draft, layers);
  const g = canvas.getContext('2d')!;
  let index = 0, passed = 0; for (; index < t.slots.length - 1; index++) { passed += t.slots[index]!.beats; if (passed > at) break; }
  drawPlaceholder(g, canvas.width, canvas.height, t, index, false);
  const k = canvas.height / size.height;
  for (const l of layers) {
    const raster = renderer.render(draft, l, view); if (!raster) continue;
    const { transform: m } = l.clip, s = (k * m.scale) / raster.resolution;
    g.save(); g.translate(canvas.width * (0.5 + m.x), canvas.height * (0.5 + m.y)); g.scale(s, s); g.drawImage(raster.source, -raster.originX, -raster.originY); g.restore();
  }
}
