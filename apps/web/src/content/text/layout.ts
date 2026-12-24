import type { TextBody, TextRun, TextStroke, TextStyle } from '@opencut/core';
import type { FontNames, FontUse } from './fonts.ts';

export type Gradient = NonNullable<TextStyle['gradient']>;
export interface GlyphStyle {
  fontId: string; font: string; size: number;
  color: string; gradient: Gradient | null; strokes: readonly TextStroke[]; underline: boolean; strikethrough: boolean;
}
/** 一个可独立运动的字。坐标以内容框中心为原点，单位为画布像素 */
export interface Glyph {
  ch: string;
  /** 在全文中的 UTF-16 起点 */
  start: number;
  index: number; line: number; word: number;
  /** 字格中心 */
  x: number; y: number;
  /** 弯曲前的横向位置，用于整行渐变 */
  flatX: number; flatY: number;
  /** 字宽 */
  advance: number;
  /** 弯曲带来的旋转（弧度） */
  rotation: number;
  /** 竖排时需要躺倒或移位的标点 */
  turn: 0 | 1; shiftX: number; shiftY: number;
  style: GlyphStyle;
}
export interface LineBox { x: number; y: number; width: number; height: number }
export interface TextLayout {
  width: number; height: number; glyphs: Glyph[]; lines: LineBox[]; words: number;
  size: number; style: TextStyle; vertical: boolean;
  /** 全部描边累计的最大外扩 */
  outset: number;
}

/** 基线到字格中心的距离（字号倍数）。固定值让不同字体混排时基线一致，且中文视觉居中 */
export const BASELINE = 0.37;

const NO_START = new Set('、，。．！？；：）〉》」』】〕〗”’…—·～%,.!?;:)]}');
const NO_END = new Set('（〈《「『【〔〖“‘([{');
const CJK = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef\u3000-\u303f]|\p{Extended_Pictographic}/u;
/** 连写文字拆开会断裂，按整词处理 */
const JOINED = /[\u0590-\u08ff\u0900-\u0dff\u0e00-\u0eff\u1780-\u17ff\ufb1d-\ufdff\ufe70-\ufeff]/;
const TURNED = new Set('（）〈〉《》「」『』【】〔〕〖〗()[]{}<>…—～~-–=|：；');
const CORNER = new Set('、，。．');

const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const context = new OffscreenCanvas(1, 1).getContext('2d')!;
type Measure = (font: string, text: string, size: number) => number;
const measureWidth: Measure = (font, text) => { context.font = font; return context.measureText(text).width; };
/** 字体还没载入时估个大概，不碰 canvas：Worker 里提前量一次，之后就一直用后备字体（见 fontEpoch） */
export const roughWidth: Measure = (_font, text, size) => [...text].reduce((n, ch) => n + (CJK.test(ch) ? 1 : /[\s,.'!:;|ilI1]/.test(ch) ? 0.3 : /[A-Z]/.test(ch) ? 0.68 : 0.54), 0) * size;

interface Unit { ch: string; start: number; style: GlyphStyle; width: number; kern: number; space: boolean; cjk: boolean }

function units(content: string, base: TextStyle, runs: readonly TextRun[], basePx: number, fonts: FontNames, measure: Measure): Unit[] {
  const cache = new Map<TextRun | null, GlyphStyle>();
  const styleOf = (run: TextRun | null): GlyphStyle => {
    let s = cache.get(run);
    if (!s) {
      const m = { ...base, ...run?.style }, size = (m.fontSize / base.fontSize) * basePx;
      // 局部只改颜色时，不应被整体渐变盖住
      const gradient = run?.style.color !== undefined && run.style.gradient === undefined ? null : m.gradient;
      s = { fontId: m.fontId, font: fonts.css(m.fontId, m.bold, m.italic, size), size, color: m.color, gradient, strokes: m.strokes, underline: m.underline, strikethrough: m.strikethrough };
      cache.set(run, s);
    }
    return s;
  };
  const out: Unit[] = [];
  for (const { segment, index } of segmenter.segment(content)) {
    const run = runs.find((r) => index >= r.start && index < r.end) ?? null;
    const style = styleOf(run), last = out[out.length - 1];
    if (JOINED.test(segment) && last && JOINED.test(last.ch) && last.style === style) { last.ch += segment; continue; }
    out.push({ ch: segment, start: index, style, width: 0, kern: 0, space: /^\s$/.test(segment), cjk: CJK.test(segment) });
  }
  out.forEach((u, i) => {
    if (u.ch === '\n') return;
    u.width = measure(u.style.font, u.ch, u.style.size);
    // 与前一字的字偶距：连排宽度减去两字各自宽度
    const previous = out[i - 1];
    if (previous && previous.ch !== '\n' && previous.style === u.style && !u.cjk && !previous.cjk) u.kern = measure(u.style.font, previous.ch + u.ch, u.style.size) - previous.width - u.width;
  });
  return out;
}

function breakLines(all: readonly Unit[], limit: number, advance: (u: Unit, first: boolean) => number): Unit[][] {
  const lines: Unit[][] = [];
  let line: Unit[] = [], width = 0;
  const flush = (rest: Unit[] = []) => { lines.push(line); line = rest; width = rest.reduce((n, u, i) => n + advance(u, i === 0), 0); };
  for (const u of all) {
    if (u.ch === '\n') { flush(); continue; }
    const w = advance(u, !line.length);
    if (!u.space && line.length && width + w > limit) {
      // 找最近的合法断点：中日韩字之间、空格之后，且不违反标点避头尾
      let at = line.length;
      const canBreak = (i: number) => {
        const before = line[i - 1]!, after = line[i] ?? u;
        return (before.space || before.cjk || after.cjk) && !NO_START.has(after.ch) && !NO_END.has(before.ch);
      };
      while (at > 0 && !canBreak(at)) at--;
      if (at === 0) at = line.length; // 单词比整行还长，只能从中间断开
      const rest = line.splice(at);
      flush(rest);
    }
    line.push(u); width += advance(u, line.length === 1);
  }
  flush();
  return lines;
}

/** 排版。shortSide、canvasWidth/Height 为画布像素 */
export function layoutText(body: Pick<TextBody, 'content' | 'style' | 'runs'>, canvas: { width: number; height: number }, fonts: FontNames, measure: Measure = measureWidth): TextLayout {
  const { style } = body, size = (style.fontSize / 100) * Math.min(canvas.width, canvas.height), vertical = style.direction === 'vertical';
  const spacing = style.letterSpacing * size;
  const advance = (u: Unit, first: boolean) => (vertical ? (u.space ? u.style.size * 0.5 : u.style.size) : u.width) + (first ? 0 : spacing + (vertical ? 0 : u.kern));
  const limit = style.maxWidth === null ? Infinity : Math.max(size, style.maxWidth * (vertical ? canvas.height : canvas.width));
  const broken = breakLines(units(body.content, style, body.runs, size, fonts, measure), limit + 0.01, advance);
  const trimmed = broken.map((l) => { let n = l.length; while (n > 0 && l[n - 1]!.space) n--; return { all: l, visible: n }; });
  const lengths = trimmed.map(({ all, visible }) => all.slice(0, visible).reduce((n, u, i) => n + advance(u, i === 0), 0));
  const thickness = trimmed.map(({ all }) => Math.max(size * (all.length ? 0 : 1), ...all.map((u) => u.style.size)) * style.lineHeight);
  const main = Math.max(size * 0.3, ...lengths), cross = thickness.reduce((a, b) => a + b, 0);
  const width = vertical ? cross : main, height = vertical ? main : cross;

  const glyphs: Glyph[] = [], lines: LineBox[] = [];
  let at = -cross / 2, word = -1, previousWord = '';
  trimmed.forEach(({ all, visible }, li) => {
    const t = thickness[li]!, len = lengths[li]!, last = li === trimmed.length - 1 || all.length === 0;
    const extra = style.align === 'justify' && !last && visible > 1 && broken[li + 1]?.length ? (main - len) / (visible - 1) : 0;
    let p = style.align === 'left' || style.align === 'justify' ? -main / 2 : style.align === 'right' ? main / 2 - len : -len / 2;
    const c = vertical ? -(at + t / 2) : at + t / 2;
    lines.push(vertical ? { x: c - t / 2, y: p, width: t, height: len } : { x: p, y: at, width: len, height: t });
    previousWord = '';
    all.forEach((u, i) => {
      const a = advance(u, i === 0), own = vertical ? a - (i ? spacing : 0) : u.width;
      p += a + (i && i < visible ? extra : 0);
      if (u.space) { previousWord = ''; return; }
      if (u.cjk || !previousWord) word++;
      previousWord = u.cjk ? '' : 'w';
      const m = p - own / 2, x = vertical ? c : m, y = vertical ? m : c;
      const corner = vertical && CORNER.has(u.ch);
      glyphs.push({
        ch: u.ch, start: u.start, index: glyphs.length, line: li, word, x, y, flatX: x, flatY: y, advance: u.width, rotation: 0,
        turn: vertical && TURNED.has(u.ch) ? 1 : 0, shiftX: corner ? u.style.size * 0.6 : 0, shiftY: corner ? -u.style.size * 0.6 : 0, style: u.style,
      });
    });
    at += t;
  });

  const layout: TextLayout = {
    width, height, glyphs, lines, words: word + 1, size, style, vertical,
    outset: Math.max(0, ...glyphs.map((g) => g.style.strokes.reduce((n, s) => n + s.width, 0) * g.style.size)),
  };
  if (style.curve && !vertical) bend(layout, (style.curve * Math.PI) / 180);
  return layout;
}

/** 沿圆弧弯曲：整行宽度对应 angle 弧度，正数向上拱 */
function bend(layout: TextLayout, angle: number): void {
  const radius = layout.width / angle;
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const g of layout.glyphs) {
    const phi = g.flatX / radius, r = radius - g.flatY;
    g.x = r * Math.sin(phi); g.y = radius - r * Math.cos(phi); g.rotation = phi;
    const hw = g.advance / 2, hh = (g.style.size * layout.style.lineHeight) / 2;
    const ex = Math.abs(Math.cos(phi)) * hw + Math.abs(Math.sin(phi)) * hh, ey = Math.abs(Math.sin(phi)) * hw + Math.abs(Math.cos(phi)) * hh;
    left = Math.min(left, g.x - ex); right = Math.max(right, g.x + ex); top = Math.min(top, g.y - ey); bottom = Math.max(bottom, g.y + ey);
  }
  if (left > right) return;
  const cx = (left + right) / 2, cy = (top + bottom) / 2;
  for (const g of layout.glyphs) { g.x -= cx; g.y -= cy; }
  layout.width = right - left; layout.height = bottom - top;
  layout.lines = [{ x: left - cx, y: top - cy, width: layout.width, height: layout.height }];
}

/** 排版用到的字体与文字，用于按需加载 */
export function fontUses(body: Pick<TextBody, 'content' | 'style' | 'runs'>): FontUse[] {
  return [{ fontId: body.style.fontId, text: body.content }, ...body.runs.flatMap((r) => (r.style.fontId ? [{ fontId: r.style.fontId, text: body.content.slice(r.start, r.end) }] : []))];
}
