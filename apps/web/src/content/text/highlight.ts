import { evenWords, type Caption } from '@opencut/core';
import type { TextLayout } from './layout.ts';
import type { BlockState, GlyphState } from './paint.ts';

export interface WordSpan { startMs: number; endMs: number; from: number; to: number }

/** 把逐词时间对应到排版后的字。忽略空白和大小写差异；没有逐词时间时按字数均分 */
export function wordSpans(content: string, caption: Caption, durationMs: number, layout: TextLayout): WordSpan[] {
  const words = caption.words.length ? caption.words : evenWords(content, 0, durationMs);
  const spans: WordSpan[] = [];
  let at = 0;
  for (const [i, w] of words.entries()) {
    // 旧字幕里单独成词的标点不另起一拍，跟着前一个词
    if (/^[\p{P}\s]+$/u.test(w.text) && !/^[\p{Ps}\p{Pi}]/u.test(w.text) && spans.length) {
      const last = spans.at(-1)!;
      while (at < layout.glyphs.length && /^[\p{P}]$/u.test(layout.glyphs[at]!.ch)) at++;
      last.to = Math.max(last.to, at); last.endMs = w.endMs;
      continue;
    }
    const wanted = w.text.replace(/\s+/g, '').length;
    if (!wanted) continue;
    const from = at;
    let taken = 0;
    while (at < layout.glyphs.length && taken < wanted) { taken += layout.glyphs[at]!.ch.length; at++; }
    // 词语不含紧随其后的标点时，把标点并入该词
    while (at < layout.glyphs.length && /^[\p{P}]$/u.test(layout.glyphs[at]!.ch) && !/^[\p{Ps}\p{Pi}]$/u.test(layout.glyphs[at]!.ch) && !words[i + 1]?.text.startsWith(layout.glyphs[at]!.ch)) at++;
    if (at > from) spans.push({ startMs: w.startMs, endMs: w.endMs, from, to: at });
  }
  return spans;
}
/** 正在说的词：说完到下一个词开始前仍算当前词 */
export function activeWord(spans: readonly WordSpan[], localMs: number): number {
  let current = -1;
  for (let i = 0; i < spans.length; i++) if (spans[i]!.startMs <= localMs) current = i;
  return current;
}

/** 叠加逐词高亮，返回能区分画面变化的状态串 */
export function applyHighlight(caption: Caption, spans: readonly WordSpan[], localMs: number, layout: TextLayout, states: GlyphState[], block: BlockState): string {
  const { highlight } = caption;
  if (!highlight) return '';
  const current = activeWord(spans, localMs), span = spans[current];
  if (highlight.mode === 'fill') {
    let key = '';
    spans.forEach((s) => {
      const ratio = Math.max(0, Math.min(1, (localMs - s.startMs) / Math.max(1, s.endMs - s.startMs))), count = s.to - s.from;
      for (let g = s.from; g < s.to; g++) { const r = Math.max(0, Math.min(1, ratio * count - (g - s.from))); if (r > 0) states[g]!.sweep = { ratio: r, color: highlight.color }; }
      key += Math.round(ratio * 60);
    });
    return `f${key}`;
  }
  if (!span) return 'none';
  const glyphs = layout.glyphs.slice(span.from, span.to), { size } = layout;
  if (highlight.mode === 'box') {
    // 底色要盖过描边，否则只露出一圈边；同一个词跨行时每行各一块
    const boxes: NonNullable<BlockState['boxes']> = [], padX = layout.outset + size * 0.14, padY = layout.outset + size * 0.06;
    for (const line of new Set(glyphs.map((g) => g.line))) {
      const part = glyphs.filter((g) => g.line === line), half = (g: (typeof part)[number]) => (layout.vertical ? g.style.size : g.advance) / 2;
      const left = Math.min(...part.map((g) => g.x - half(g))), right = Math.max(...part.map((g) => g.x + half(g)));
      const top = Math.min(...part.map((g) => g.y - g.style.size / 2)), bottom = Math.max(...part.map((g) => g.y + g.style.size / 2));
      boxes.push({ x: left - padX, y: top - padY, width: right - left + padX * 2, height: bottom - top + padY * 2, color: highlight.boxColor, radius: size * 0.22 });
    }
    block.boxes = boxes;
    for (const g of glyphs) states[g.index]!.color = highlight.color;
    return `b${current}`;
  }
  for (const g of glyphs) states[g.index]!.color = highlight.color;
  if (highlight.mode === 'color') return `c${current}`;
  const t = Math.min(1, (localMs - span.startMs) / 160), k = 1 + 0.2 * (t < 1 ? 1 - (1 - t) ** 3 + Math.sin(t * Math.PI) * 0.35 : 1);
  const cx = glyphs.reduce((n, g) => n + g.x, 0) / glyphs.length, cy = glyphs.reduce((n, g) => n + g.y, 0) / glyphs.length;
  for (const g of glyphs) { const s = states[g.index]!; s.scaleX *= k; s.scaleY *= k; s.x += ((g.x - cx) * (k - 1)) / size; s.y += ((g.y - cy) * (k - 1)) / size; }
  return `p${current}|${Math.round(t * 20)}`;
}
