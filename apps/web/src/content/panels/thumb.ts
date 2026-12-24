import { createDraft, layerForClip, makeClip, type Draft, type Resource, type SceneLayer, type StickerClip, type TextBody, type TextClip } from '@opencut/core';
import { services } from '@/app/services.ts';
import { createContentRenderer } from '../renderer.ts';
import { FontLibrary } from '../text/fonts.ts';

/** 缩略图用独立的渲染器与方形画布，不与播放器争抢缓存 */
let renderer: ReturnType<typeof createContentRenderer> | null = null, draft: Draft | null = null;
const SIDE = 1080;
type Item = { type: 'text'; text: Partial<Omit<TextBody, 'style'>> & { style?: Partial<TextBody['style']> } } | { type: 'sticker'; resourceId: string };

/** 把一段文字或贴纸按比例放进 canvas。字体未就绪时先等待；返回是否画成 */
export async function drawContent(canvas: HTMLCanvasElement, item: Item, o: { timeMs?: number; durationMs?: number; fit?: number } = {}): Promise<boolean> {
  renderer ??= createContentRenderer({ files: { put: async () => '', get: async () => null, setResourceResolver: () => undefined } });
  draft ??= (() => { const d = createDraft({ id: 'thumb' }); return { ...d, canvas: { ...d.canvas, width: SIDE, height: SIDE } }; })();
  const durationMs = o.durationMs ?? 4000, base = { id: 'thumb', startMs: 0, durationMs };
  const probe = item.type === 'text' ? makeClip({ ...base, type: 'text', text: item.text }) : makeClip({ ...base, type: 'sticker', resourceId: item.resourceId });
  const layer = (clip: typeof probe) => layerForClip(draft!, clip, Math.min(o.timeMs ?? durationMs / 2, durationMs - 1)) as SceneLayer<TextClip | StickerClip>;
  if (!renderer.render(draft, layer(probe), { width: 64, height: 64 })) await renderer.prepare(draft, [layer(probe)]);
  const size = renderer.measure(draft, probe), fit = o.fit ?? 0.86, scale = Math.min((SIDE * fit) / size.width, (SIDE * fit * (canvas.height / canvas.width)) / size.height);
  const raster = renderer.render(draft, layer({ ...probe, transform: { ...probe.transform, scale } }), { width: canvas.width, height: canvas.width });
  const g = canvas.getContext('2d')!;
  g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, canvas.width, canvas.height);
  if (!raster) return false;
  const k = ((canvas.width / SIDE) * scale) / raster.resolution;
  g.setTransform(k, 0, 0, k, canvas.width / 2 - raster.originX * k, canvas.height / 2 - raster.originY * k);
  g.drawImage(raster.source, 0, 0);
  return true;
}
/** 某个内容资源的示例画面 */
export function resourceItem(r: Resource): Item | null {
  switch (r.kind) {
    case 'textStyle': return { type: 'text', text: { content: '花字', style: { fontSize: 30, ...r.style } } };
    case 'textTemplate': return { type: 'text', text: { content: r.slots[0]!.default, template: { resourceId: r.id, slots: r.slots.map((s) => s.default), params: {} } } };
    case 'font': return { type: 'text', text: { content: r.category === '中文' ? '永字' : 'Aa', style: { fontId: r.id, fontSize: 34 } } };
    case 'sticker': return { type: 'sticker', resourceId: r.id };
    default: return null;
  }
}

// 滚动时逐个绘制，避免一次画几十张卡住界面
const queue: (() => Promise<void>)[] = [];
let running = false;
export function enqueue(job: () => Promise<void>): void {
  queue.push(job);
  if (running) return;
  running = true;
  void (async () => { for (let next = queue.shift(); next; next = queue.shift()) { await next().catch((e: unknown) => console.warn('缩略图绘制失败', e)); await new Promise((r) => setTimeout(r)); } running = false; })();
}

let fonts: FontLibrary | null = null;
/** 字体选择器里的一行：用该字体写自己的名字 */
export async function drawFontName(canvas: HTMLCanvasElement, fontId: string, text: string, source: Draft): Promise<void> {
  fonts ??= new FontLibrary(services().files);
  await fonts.load([{ fontId, text }], source);
  const g = canvas.getContext('2d')!, size = canvas.height * 0.56;
  g.clearRect(0, 0, canvas.width, canvas.height);
  g.font = fonts.css(fontId, false, false, size, source); g.fillStyle = '#e9eaee'; g.textBaseline = 'alphabetic';
  g.save(); const w = g.measureText(text).width; if (w > canvas.width - 4) g.scale((canvas.width - 4) / w, 1); g.fillText(text, 2, canvas.height * 0.7); g.restore();
}
