import { catalog, type Draft, type SceneLayer, type Size, type StickerClip, type TextClip } from '@opencut/core';
import type { AssetFiles, ContentRenderer, RasterLayer } from '@/contracts';

type ContentClip = TextClip | StickerClip;
interface Line { chars: string[]; width: number }

const measureContext = new OffscreenCanvas(1, 1).getContext('2d')!;
const shortSide = (draft: Draft) => Math.min(draft.canvas.width, draft.canvas.height);

function layout(draft: Draft, clip: TextClip, g: OffscreenCanvasRenderingContext2D) {
  const { style } = clip.text, size = (style.fontSize / 100) * shortSide(draft);
  const family = catalog.getOf('font', style.fontId)?.family ?? 'sans-serif';
  g.font = `${style.italic ? 'italic ' : ''}${style.bold ? 700 : 400} ${size}px ${family}`;
  g.letterSpacing = `${style.letterSpacing * size}px`;
  const limit = style.maxWidth === null ? Infinity : style.maxWidth * draft.canvas.width;
  const lines: Line[] = [];
  for (const paragraph of clip.text.content.split('\n')) {
    let chars: string[] = [];
    for (const ch of paragraph) { if (chars.length && g.measureText(chars.join('') + ch).width > limit) { lines.push({ chars, width: 0 }); chars = []; } chars.push(ch); }
    lines.push({ chars, width: 0 });
  }
  for (const l of lines) l.width = g.measureText(l.chars.join('')).width;
  return { size, lines, width: Math.max(size * 0.3, ...lines.map((l) => l.width)), height: lines.length * size * style.lineHeight };
}

export function createContentRenderer(_deps: { files: AssetFiles }): ContentRenderer {
  const measure = (draft: Draft, clip: ContentClip): Size => {
    if (clip.type === 'text') { const l = layout(draft, clip, measureContext); return { width: l.width, height: l.height }; }
    const r = catalog.getOf('sticker', clip.resourceId), height = (r?.baseSize ?? 0.3) * shortSide(draft);
    return { width: height * (r?.aspect ?? 1), height };
  };
  return {
    measure,
    prepare: async () => { await document.fonts?.ready; },
    render(draft: Draft, layer: SceneLayer<ContentClip>, view: Size): RasterLayer | null {
      const { clip } = layer, box = measure(draft, clip);
      const resolution = Math.min((view.height / draft.canvas.height) * Math.max(0.1, clip.transform.scale), 4096 / Math.max(box.width, box.height));
      const pad = clip.type === 'text' ? (clip.text.style.fontSize / 100) * shortSide(draft) * 0.6 : 4;
      const width = Math.max(1, Math.ceil((box.width + pad * 2) * resolution)), height = Math.max(1, Math.ceil((box.height + pad * 2) * resolution));
      const canvas = new OffscreenCanvas(width, height), g = canvas.getContext('2d')!;
      g.scale(resolution, resolution); g.translate(pad, pad);
      const state = clip.type === 'text' ? drawText(draft, layer as SceneLayer<TextClip>, g, box) : drawSticker(g, box);
      return { source: canvas, width, height, resolution, originX: width / 2, originY: height / 2, key: `${JSON.stringify(clip.type === 'text' ? clip.text : clip.resourceId)}|${resolution}|${state}` };
    },
  };
}
function drawText(draft: Draft, layer: SceneLayer<TextClip>, g: OffscreenCanvasRenderingContext2D, box: Size): string {
  const { clip } = layer, { style } = clip.text, { lines, size } = layout(draft, clip, g);
  let shown = Infinity, alpha = 1;
  for (const a of layer.animations) {
    if (a.ref.resourceId === 'text_anim_fade_in') alpha *= a.progress;
    if (a.ref.resourceId === 'text_anim_fade_out') alpha *= 1 - a.progress;
    if (a.ref.resourceId === 'text_anim_typewriter') shown = Math.ceil(a.progress * lines.reduce((n, l) => n + l.chars.length, 0));
  }
  const state = `${shown}|${alpha}`;
  g.globalAlpha = alpha; g.textBaseline = 'middle'; g.lineJoin = 'round';
  lines.forEach((line, i) => {
    const text = line.chars.slice(0, Math.max(0, shown)).join(''); shown -= line.chars.length;
    const x = style.align === 'left' ? 0 : style.align === 'right' ? box.width - line.width : (box.width - line.width) / 2, y = (i + 0.5) * size * style.lineHeight;
    for (const s of [...style.strokes].reverse()) { g.strokeStyle = s.color; g.lineWidth = s.width * size * 2; g.strokeText(text, x, y); }
    g.fillStyle = style.color; g.fillText(text, x, y);
  });
  return state;
}
function drawSticker(g: OffscreenCanvasRenderingContext2D, box: Size): string {
  starPath(g, box.width / 2, box.height / 2, box.height * 0.48);
  g.fillStyle = '#ffcf33'; g.fill(); g.lineWidth = box.height * 0.03; g.strokeStyle = '#fff'; g.lineJoin = 'round'; g.stroke();
  return '';
}
export function starPath(g: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D, cx: number, cy: number, r: number): void {
  g.beginPath();
  for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5, k = i % 2 ? r * 0.45 : r; g.lineTo(cx + Math.cos(a) * k, cy + Math.sin(a) * k); }
  g.closePath();
}
