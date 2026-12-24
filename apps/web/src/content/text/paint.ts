import type { TextStroke } from '@opencut/core';
import { Lru } from '../cache.ts';
import { BASELINE, type Glyph, type Gradient, type TextLayout } from './layout.ts';

export type Canvas2D = OffscreenCanvasRenderingContext2D;

/** 一个字在某一时刻的变化。位移以字号为单位，缺省即静止 */
export interface GlyphState {
  x: number; y: number; scaleX: number; scaleY: number;
  /** 角度 */
  rotate: number; skew: number; alpha: number;
  /** 模糊半径（字号倍数） */
  blur: number;
  /** 替换显示的字 */
  ch?: string;
  /** 替换填充色 */
  color?: string;
  /** 从左到右已填色的比例 */
  sweep?: { ratio: number; color: string };
}
export const restState = (): GlyphState => ({ x: 0, y: 0, scaleX: 1, scaleY: 1, rotate: 0, skew: 0, alpha: 1, blur: 0 });

/** 整段文字的附加效果 */
export interface BlockState {
  /** 背景框的不透明度 */
  backgroundAlpha: number;
  /** 文字连同背景作为整体的变化，绕内容框中心 */
  whole: GlyphState;
  /** 字越出所在行时裁掉，用于「从行内升起」 */
  clipLines?: boolean;
  /** 擦除：沿方向露出的比例 */
  wipe?: { from: 'left' | 'right' | 'top' | 'bottom' | 'center'; ratio: number };
  /** 打字光标跟在第几个字之后；null 不显示 */
  caret?: number | null;
  /** 逐词底色块 */
  boxes?: { x: number; y: number; width: number; height: number; color: string; radius: number }[];
  /** 扫光位置 0..1，扫过的一道高光 */
  shine?: number;
}

const withAlpha = (hex: string, opacity: number): string => {
  const a = Math.round(opacity * (hex.length === 9 ? parseInt(hex.slice(7, 9), 16) : 255));
  return `${hex.slice(0, 7)}${Math.max(0, Math.min(255, a)).toString(16).padStart(2, '0')}`;
};
export { withAlpha };

interface Scratch { canvas: OffscreenCanvas; g: Canvas2D; busy: boolean }
const pool: Scratch[] = [];
let depth = 0;
/** 借一张临时画布，最外层 paintText 结束时一并归还。逐帧新建大画布很慢 */
function scratch(width: number, height: number): Scratch {
  const w = Math.max(1, Math.ceil(width)), h = Math.max(1, Math.ceil(height));
  const free = pool.findIndex((x) => !x.busy && x.canvas.width === w && x.canvas.height === h);
  if (free >= 0) { const s = pool.splice(free, 1)[0]!; pool.push(s); s.busy = true; s.g.reset(); return s; }
  const canvas = new OffscreenCanvas(w, h), s: Scratch = { canvas, g: canvas.getContext('2d')!, busy: true };
  pool.push(s);
  if (pool.length > 12) { const old = pool.findIndex((x) => !x.busy); if (old >= 0) pool.splice(old, 1); }
  return s;
}

export function linearGradient(g: Canvas2D, gradient: Gradient, cx: number, cy: number, width: number, height: number): CanvasGradient {
  const a = (gradient.angle * Math.PI) / 180, dx = Math.cos(a), dy = Math.sin(a), l = (Math.abs(dx) * width + Math.abs(dy) * height) / 2;
  const out = g.createLinearGradient(cx - dx * l, cy - dy * l, cx + dx * l, cy + dy * l);
  for (const s of gradient.stops) out.addColorStop(s.offset, s.color);
  return out;
}

function enter(g: Canvas2D, layout: TextLayout, gl: Glyph, st: GlyphState | null): void {
  const { size } = layout;
  g.translate(gl.x + (st ? st.x * size : 0), gl.y + (st ? st.y * size : 0));
  const rotation = gl.rotation + (st ? (st.rotate * Math.PI) / 180 : 0);
  if (rotation) g.rotate(rotation);
  if (st) { if (st.skew) g.transform(1, 0, Math.tan((st.skew * Math.PI) / 180), 1, 0, 0); if (st.scaleX !== 1 || st.scaleY !== 1) g.scale(st.scaleX, st.scaleY); }
  if (gl.turn) g.rotate(Math.PI / 2);
  if (gl.shiftX || gl.shiftY) g.translate(gl.shiftX, gl.shiftY);
}

type Pass = { kind: 'stroke'; index: number } | { kind: 'fill' } | { kind: 'silhouette'; color: string } | { kind: 'cut' };

const passKey = (p: Pass) => (p.kind === 'stroke' ? `s${p.index}` : p.kind === 'fill' ? 'f' : p.kind === 'cut' ? 'c' : p.color);
const strokeTotal = (s: Glyph['style'], upto: number) => { let n = 0; for (let i = 0; i <= upto; i++) n += s.strokes[i]!.width; return n * s.size * 2; };
interface Sprite { canvas: OffscreenCanvas; x: number; y: number; /** 降采样比例，缺省 1 */ scale?: number }
/** 单字小图与整段位图共用的缓存，按像素数淘汰，约 160MB */
const bitmaps = new Lru<Sprite>(40_000_000);
const ruler = new OffscreenCanvas(1, 1).getContext('2d')!;
/** 超过此像素数不缓存，直接画 */
const MAX_BITMAP = 9_000_000;
const ids = new WeakMap<TextLayout, number>();
let nextId = 1;
const idOf = (layout: TextLayout): number => { let id = ids.get(layout); if (!id) ids.set(layout, (id = nextId++)); return id; };
/** 运动中的字先画成小图再逐帧贴：描边和渐变只画一次。小图按静止位置的亚像素偏移生成，落定时与直接绘制逐像素一致 */
function sprite(layout: TextLayout, gl: Glyph, pass: Pass | 'back' | 'all', surface: Surface): Sprite | null {
  const { resolution: k } = surface, frac = (v: number) => Math.round((v - Math.floor(v)) * 8) / 8, fx = frac(surface.originX + gl.x * k), fy = frac(surface.originY + gl.y * k);
  const key = `${idOf(layout)}|${gl.index}|${typeof pass === 'string' ? pass : passKey(pass)}|${k.toFixed(4)}|${fx}|${fy}`, known = bitmaps.get(key);
  if (known) return known;
  const s = gl.style, whole = typeof pass === 'string', { shadow, glow } = layout.style;
  // 按字形实际轮廓取范围，花体伸出字格也不会被切；整字小图另含发光与阴影
  ruler.font = s.font; ruler.textAlign = 'center'; ruler.textBaseline = 'alphabetic';
  const m = ruler.measureText(gl.ch), base = BASELINE * s.size, bars = s.underline || s.strikethrough;
  const spread = (s.strokes.length ? strokeTotal(s, s.strokes.length - 1) / 2 : 0) + s.size * 0.03 + (whole ? Math.max(shadow ? shadow.distance + shadow.blur * 1.6 : 0, glow ? glow.radius * 1.7 : 0) * layout.size : 0);
  let ex = Math.max(m.actualBoundingBoxLeft, m.actualBoundingBoxRight, bars ? (layout.vertical ? s.size * 0.65 : gl.advance / 2 + (layout.style.letterSpacing * layout.size) / 2) : 0), ey = Math.max(m.actualBoundingBoxAscent - base, m.actualBoundingBoxDescent + base, bars ? s.size * 0.56 : 0);
  if (whole && (gl.rotation || gl.turn)) ex = ey = Math.hypot(ex, ey);
  ex += Math.abs(whole ? gl.shiftX : 0) + spread; ey += Math.abs(whole ? gl.shiftY : 0) + spread;
  const hw = Math.ceil(ex * k), hh = Math.ceil(ey * k), pixels = hw * hh * 4;
  if (pixels > MAX_BITMAP) return null;
  const canvas = new OffscreenCanvas(hw * 2 + 1, hh * 2 + 1), g = canvas.getContext('2d')!, made = { canvas, x: hw + fx, y: hh + fy };
  if (whole) {
    const own: Surface = { width: canvas.width, height: canvas.height, resolution: k, originX: made.x - gl.x * k, originY: made.y - gl.y * k };
    place(g, own);
    if (pass === 'back') paintEffects(g, own, layout, [gl], null); else paintSolid(g, own, layout, [gl], null);
    bitmaps.set(key, made, pixels);
    return made;
  }
  g.setTransform(k, 0, 0, k, made.x, made.y);
  g.textBaseline = 'alphabetic'; g.textAlign = 'center'; g.lineJoin = 'round'; g.lineCap = 'round';
  drawGlyph(g, layout, gl, null, pass);
  bitmaps.set(key, made, pixels);
  return made;
}
/** 模糊后的整字小图。canvas 的 filter 会对整张画布做合成，先在小图里模糊快得多 */
function blurredSprite(layout: TextLayout, gl: Glyph, surface: Surface, radius: number): Sprite | null {
  const sharp = sprite(layout, gl, 'all', surface);
  if (!sharp) return null;
  const key = `${idOf(layout)}|${gl.index}|blur${radius.toFixed(1)}|${sharp.canvas.width}x${sharp.canvas.height}|${sharp.x}|${sharp.y}`, known = bitmaps.get(key);
  if (known) return known;
  const scale = Math.min(1, 4 / radius), pad = radius * 3, w = Math.ceil((sharp.canvas.width + pad * 2) * scale), h = Math.ceil((sharp.canvas.height + pad * 2) * scale), canvas = new OffscreenCanvas(w, h), g = canvas.getContext('2d')!;
  g.filter = `blur(${(radius * scale).toFixed(2)}px)`;
  g.drawImage(sharp.canvas, pad * scale, pad * scale, sharp.canvas.width * scale, sharp.canvas.height * scale);
  const made: Sprite = { canvas, x: (sharp.x + pad) * scale, y: (sharp.y + pad) * scale, scale };
  bitmaps.set(key, made, w * h);
  return made;
}
/** 贴整字小图：图中已含弯曲带来的旋转 */
function stamp(g: Canvas2D, layout: TextLayout, gl: Glyph, st: GlyphState, image: Sprite, resolution: number): void {
  const k = resolution * (image.scale ?? 1);
  if (st.scaleX === 0 || st.scaleY === 0) return;
  g.save();
  g.translate(gl.x + st.x * layout.size, gl.y + st.y * layout.size);
  const rotation = gl.rotation + (st.rotate * Math.PI) / 180;
  if (rotation) g.rotate(rotation);
  if (st.skew) g.transform(1, 0, Math.tan((st.skew * Math.PI) / 180), 1, 0, 0);
  g.scale(st.scaleX, st.scaleY);
  if (gl.rotation) g.rotate(-gl.rotation);
  g.drawImage(image.canvas, -image.x / k, -image.y / k, image.canvas.width / k, image.canvas.height / k);
  g.restore();
}
function drawPass(g: Canvas2D, layout: TextLayout, glyphs: readonly Glyph[], states: readonly GlyphState[] | null, pass: Pass, surface: Surface | null = null): void {
  g.textBaseline = 'alphabetic'; g.textAlign = 'center'; g.lineJoin = 'round'; g.lineCap = 'round';
  for (const gl of glyphs) {
    const st = states?.[gl.index] ?? null;
    if (pass.kind === 'stroke' && !gl.style.strokes[pass.index]) continue;
    if (st && (st.scaleX === 0 || st.scaleY === 0)) continue;
    g.save();
    enter(g, layout, gl, st);
    // 放大很多时小图会糊，换字、变色、逐字填充时内容在变，都直接画
    const steady = surface && st && st.ch === undefined && Math.max(st.scaleX, st.scaleY) < 1.6 && (pass.kind !== 'fill' || (st.color === undefined && !st.sweep));
    const image = steady ? sprite(layout, gl, pass, surface) : null;
    if (image) g.drawImage(image.canvas, -image.x / surface!.resolution, -image.y / surface!.resolution, image.canvas.width / surface!.resolution, image.canvas.height / surface!.resolution);
    else drawGlyph(g, layout, gl, st, pass);
    g.restore();
  }
}
/** 在已就位的坐标系里画一个字的一层 */
function drawGlyph(g: Canvas2D, layout: TextLayout, gl: Glyph, st: GlyphState | null, pass: Pass): void {
  const { style: s } = gl, ch = st?.ch ?? gl.ch;
  g.font = s.font;
  const y = BASELINE * s.size;
  if (pass.kind === 'stroke') {
    const k: TextStroke = s.strokes[pass.index]!;
    g.strokeStyle = withAlpha(k.color, k.opacity); g.lineWidth = strokeTotal(s, pass.index);
    if (g.lineWidth > 0) g.strokeText(ch, 0, y);
  } else if (pass.kind === 'cut') {
    g.fillStyle = '#000000'; g.fillText(ch, 0, y);
  } else if (pass.kind === 'silhouette') {
    g.fillStyle = g.strokeStyle = pass.color;
    if (s.strokes.length) { g.lineWidth = strokeTotal(s, s.strokes.length - 1); if (g.lineWidth > 0) g.strokeText(ch, 0, y); }
    g.fillText(ch, 0, y);
  } else {
    const color = st?.color ?? s.color;
    const paint = (fill: string | CanvasGradient) => {
      g.fillStyle = fill;
      g.fillText(ch, 0, y);
      const bar = s.size * 0.065, reach = gl.advance / 2 + (layout.style.letterSpacing * layout.size) / 2;
      if (s.underline) { if (layout.vertical) g.fillRect(s.size * 0.56, -s.size / 2, bar, s.size); else g.fillRect(-reach, y + s.size * 0.1, reach * 2, bar); }
      if (s.strikethrough) { if (layout.vertical) g.fillRect(-bar / 2, -s.size / 2, bar, s.size); else g.fillRect(-reach, -bar / 2, reach * 2, bar); }
    };
    const span = layout.vertical ? { w: s.size, h: layout.height } : { w: layout.width, h: s.size };
    paint(s.gradient && !st?.color ? linearGradient(g, s.gradient, layout.vertical ? 0 : -gl.flatX, layout.vertical ? -gl.flatY : 0, span.w, span.h) : color);
    if (st?.sweep && st.sweep.ratio > 0) {
      const w = Math.max(gl.advance, s.size * 0.2), r = Math.min(1, st.sweep.ratio), pad = r >= 1 ? s.size : 0;
      g.save(); g.beginPath();
      if (layout.vertical) g.rect(-s.size * 2, -s.size / 2, s.size * 4, s.size * r + pad); else g.rect(-w / 2 - s.size * 0.5, -s.size * 2, s.size * 0.5 + w * r + pad, s.size * 4);
      g.clip(); paint(st.sweep.color); g.restore();
    }
  }
}

export interface Surface { width: number; height: number; /** 位图像素 / 画布像素 */ resolution: number; originX: number; originY: number; whole?: GlyphState; unit?: number }
/** 建立画布像素坐标系，k 为额外的降采样比例 */
function place(g: Canvas2D, s: Surface, k = 1): void {
  g.setTransform(s.resolution * k, 0, 0, s.resolution * k, s.originX * k, s.originY * k);
  const w = s.whole;
  if (!w) return;
  g.translate(w.x * s.unit!, w.y * s.unit!);
  if (w.rotate) g.rotate((w.rotate * Math.PI) / 180);
  if (w.skew) g.transform(1, 0, Math.tan((w.skew * Math.PI) / 180), 1, 0, 0);
  g.scale(w.scaleX, w.scaleY);
}

/** 发光与阴影 */
function paintEffects(g: Canvas2D, surface: Surface, layout: TextLayout, glyphs: readonly Glyph[], states: readonly GlyphState[] | null): void {
  const { style, size } = layout, px = size * surface.resolution;
  /** 模糊先在低分辨率下做，大半径也很快 */
  const blurred = (color: string, radiusPx: number, dx: number, dy: number, alpha: number, times = 1) => {
    const k = Math.min(1, 5 / Math.max(1, radiusPx));
    const { canvas, g: s } = scratch(surface.width * k, surface.height * k);
    place(s, surface, k); drawPass(s, layout, glyphs, states, { kind: 'silhouette', color }, k === 1 ? surface : null);
    g.save(); g.setTransform(1, 0, 0, 1, dx, dy); g.globalAlpha = alpha;
    if (radiusPx > 0.3) {
      const soft = scratch(canvas.width, canvas.height);
      soft.g.filter = `blur(${(radiusPx * k).toFixed(2)}px)`; soft.g.drawImage(canvas, 0, 0);
      g.imageSmoothingQuality = 'high';
      for (let i = 0; i < times; i++) g.drawImage(soft.canvas, 0, 0, canvas.width / k, canvas.height / k);
    } else g.drawImage(canvas, 0, 0, canvas.width / k, canvas.height / k);
    g.restore();
  };
  const { glow, shadow } = style;
  if (glow && glow.intensity > 0 && glow.radius > 0) {
    blurred(glow.color, glow.radius * px * 0.5, 0, 0, Math.min(1, glow.intensity), 2);
    blurred(glow.color, glow.radius * px * 0.15, 0, 0, glow.intensity * 0.8);
  }
  if (shadow && shadow.opacity > 0) {
    const a = (shadow.angle * Math.PI) / 180, dx = Math.cos(a) * shadow.distance * px, dy = Math.sin(a) * shadow.distance * px;
    if (shadow.blur === 0) {
      // 无模糊的阴影画成立体厚度：从原位连续推到终点
      const { canvas, g: s } = scratch(surface.width, surface.height);
      place(s, surface); drawPass(s, layout, glyphs, states, { kind: 'silhouette', color: shadow.color }, surface);
      // 每次把已有结果平移后叠到自身，厚度翻倍，几次就能推满
      const solid = scratch(surface.width, surface.height), steps = Math.max(1, Math.min(64, Math.ceil(Math.hypot(dx, dy) / 1.2))), ux = dx / steps, uy = dy / steps;
      solid.g.drawImage(canvas, ux, uy);
      for (let have = 1; have < steps;) { const add = Math.min(have, steps - have), copy = scratch(surface.width, surface.height); copy.g.drawImage(solid.canvas, 0, 0); solid.g.drawImage(copy.canvas, ux * add, uy * add); copy.busy = false; have += add; }
      g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = shadow.opacity; g.drawImage(solid.canvas, 0, 0); g.restore();
    } else blurred(shadow.color, shadow.blur * px * 0.5, dx, dy, shadow.opacity);
  }
}
const isHollow = (s: Glyph['style'], st: GlyphState | null | undefined): boolean => !s.gradient && /^#.{6}00$/.test(s.color) && s.strokes.length > 0 && !st?.color && !st?.sweep;
/** 画一批不透明的字：发光 → 阴影 → 描边（外到内）→ 填充 */
function paintSolid(g: Canvas2D, surface: Surface, layout: TextLayout, glyphs: readonly Glyph[], states: readonly GlyphState[] | null): void {
  if (layout.style.glow || layout.style.shadow) {
    const images = states && glyphs.every((gl) => { const st = states[gl.index]!; return st.ch === undefined && Math.max(st.scaleX, st.scaleY) < 1.6; }) ? glyphs.map((gl) => sprite(layout, gl, 'back', surface)) : [];
    if (images.length && images.every((x) => x !== null)) glyphs.forEach((gl, i) => stamp(g, layout, gl, states![gl.index]!, images[i]!, surface.resolution));
    else paintEffects(g, surface, layout, glyphs, states);
  }
  const layers = Math.max(0, ...glyphs.map((gl) => gl.style.strokes.length));
  const strokes = (to: Canvas2D) => { for (let i = layers - 1; i >= 0; i--) drawPass(to, layout, glyphs, states, { kind: 'stroke', index: i }, surface); };
  const hollow = layers ? glyphs.filter((gl) => isHollow(gl.style, states?.[gl.index])) : [];
  if (hollow.length) {
    // 空心字：笔画在字形里互相重叠，直接描边会露出内部交叉的线。挖掉字身，只留外轮廓
    const s = scratch(surface.width, surface.height);
    place(s.g, surface); strokes(s.g);
    s.g.globalCompositeOperation = 'destination-out'; drawPass(s.g, layout, hollow, states, { kind: 'cut' }, surface);
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(s.canvas, 0, 0); g.restore(); s.busy = false;
  } else strokes(g);
  drawPass(g, layout, glyphs, states, { kind: 'fill' }, surface);
}

export function roundRect(g: Canvas2D, x: number, y: number, w: number, h: number, r: number): void {
  g.beginPath(); g.roundRect(x, y, w, h, Math.max(0, Math.min(r, w / 2, h / 2)));
}
function paintBackground(g: Canvas2D, layout: TextLayout, alpha: number): void {
  const { background: b } = layout.style, { size } = layout;
  if (!b || alpha <= 0) return;
  g.save(); g.globalAlpha = alpha; g.fillStyle = withAlpha(b.color, b.opacity);
  const px = b.paddingX * size, py = b.paddingY * size, dx = b.offsetX * size, dy = b.offsetY * size;
  const rects = b.shape === 'line' ? layout.lines.filter((l) => l.width > 0 && l.height > 0) : [{ x: -layout.width / 2, y: -layout.height / 2, width: layout.width, height: layout.height }];
  g.beginPath();
  for (const r of rects) { const w = r.width + px * 2, h = r.height + py * 2; g.roundRect(r.x - px + dx, r.y - py + dy, w, h, Math.min(b.radius * size, w / 2, h / 2)); }
  g.fill(); g.restore();
}

/** 需要的留白：描边、阴影、发光、背景框超出内容框的部分，另加字形本身越界的余量 */
export function textPadding(layout: TextLayout): number {
  const { style, size } = layout, { shadow, glow, background: b } = style;
  const largest = Math.max(size, ...layout.glyphs.map((g) => g.style.size));
  const ink = layout.outset + Math.max(shadow ? (shadow.distance + shadow.blur * 1.6) * size : 0, glow ? glow.radius * 1.7 * size : 0);
  const box = b ? Math.max(b.paddingX + Math.abs(b.offsetX), b.paddingY + Math.abs(b.offsetY)) * size : 0;
  return Math.max(ink + largest * 0.45, box) + 2;
}

const isRest = (s: GlyphState): boolean => s.x === 0 && s.y === 0 && s.scaleX === 1 && s.scaleY === 1 && s.rotate === 0 && s.skew === 0 && s.alpha === 1 && s.blur === 0 && s.ch === undefined && s.color === undefined && !s.sweep;
/** 各字都静止时的整段位图。模板停留、整体位移缩放时每帧只需贴一张图 */
function restImage(layout: TextLayout, surface: Surface): Sprite | null {
  const { resolution: k } = surface, pad = textPadding(layout), fx = surface.originX - Math.floor(surface.originX), fy = surface.originY - Math.floor(surface.originY), key = `${idOf(layout)}|rest|${k.toFixed(4)}|${fx.toFixed(2)}|${fy.toFixed(2)}`, known = bitmaps.get(key);
  if (known) return known;
  const hw = Math.ceil((layout.width / 2 + pad) * k) + 1, hh = Math.ceil((layout.height / 2 + pad) * k) + 1;
  if (hw * hh * 4 > MAX_BITMAP) return null;
  const canvas = new OffscreenCanvas(hw * 2 + 1, hh * 2 + 1), g = canvas.getContext('2d')!, own: Surface = { width: canvas.width, height: canvas.height, resolution: k, originX: hw + fx, originY: hh + fy }, made = { canvas, x: own.originX, y: own.originY };
  place(g, own);
  paintBackground(g, layout, 1);
  paintSolid(g, own, layout, layout.glyphs, null);
  bitmaps.set(key, made, hw * hh * 4);
  return made;
}

export function paintText(target: Canvas2D, base: Surface, layout: TextLayout, states: readonly GlyphState[] | null, block: BlockState): void {
  depth++;
  try { paint(target, base, layout, states, block); } finally { if (--depth === 0) for (const s of pool) s.busy = false; }
}
function paint(target: Canvas2D, base: Surface, layout: TextLayout, states: readonly GlyphState[] | null, block: BlockState): void {
  const { whole } = block, alpha = Math.max(0, Math.min(1, whole.alpha));
  if (alpha === 0 || whole.scaleX <= 0.001 || whole.scaleY <= 0.001) return;
  const surface: Surface = { ...base, whole, unit: layout.size };
  const settled = states && !block.boxes?.length && (block.backgroundAlpha === 1 || !layout.style.background) && Math.max(whole.scaleX, whole.scaleY) < 1.3 && states.every(isRest) ? restImage(layout, base) : null;
  // 半透明的整体先完整画好再淡化；扫光只能落在文字自身的像素上。已有整段位图时贴图即可淡化
  const simple = settled && block.shine === undefined && (block.caret === undefined || block.caret === null);
  const layered = !simple && (alpha < 1 || whole.blur > 0 || block.shine !== undefined), g = layered ? scratch(base.width, base.height).g : target;
  g.save();
  place(g, surface);
  const pad = Math.max(layout.size * 1.2, textPadding(layout)), w = layout.width + pad * 2, h = layout.height + pad * 2;
  if (block.wipe) {
    const { from, ratio: r } = block.wipe, x = -w / 2, y = -h / 2;
    g.beginPath();
    if (from === 'left') g.rect(x, y, w * r, h); else if (from === 'right') g.rect(x + w * (1 - r), y, w * r, h);
    else if (from === 'top') g.rect(x, y, w, h * r); else if (from === 'bottom') g.rect(x, y + h * (1 - r), w, h * r);
    else g.rect((-w / 2) * r, y, w * r, h);
    g.clip();
  }
  if (simple) { g.globalAlpha = alpha; if (whole.blur > 0) g.filter = `blur(${(whole.blur * layout.size * base.resolution).toFixed(1)}px)`; }
  if (settled) g.drawImage(settled.canvas, -settled.x / base.resolution, -settled.y / base.resolution, settled.canvas.width / base.resolution, settled.canvas.height / base.resolution);
  else paintBackground(g, layout, block.backgroundAlpha);
  for (const b of block.boxes ?? []) { g.fillStyle = b.color; roundRect(g, b.x, b.y, b.width, b.height, b.radius); g.fill(); }
  if (!states) paintSolid(g, surface, layout, layout.glyphs, null);
  else if (!settled) {
    // 按不透明度、模糊归组；完全可见的一次画完，半透明的先整体画好再淡化，避免描边透出
    const groups = new Map<string, { alpha: number; blur: number; line: number; glyphs: Glyph[] }>();
    for (const gl of layout.glyphs) {
      const st = states[gl.index]!, alpha = Math.round(Math.max(0, Math.min(1, st.alpha)) * 32) / 32, blur = Math.round(st.blur * 40) / 40;
      if (alpha === 0) continue;
      const line = block.clipLines ? gl.line : 0, key = `${alpha}|${blur}|${line}`;
      let group = groups.get(key);
      if (!group) groups.set(key, (group = { alpha, blur, line, glyphs: [] }));
      group.glyphs.push(gl);
    }
    for (const { alpha, blur, line, glyphs } of [...groups.values()].sort((a, b) => a.alpha - b.alpha)) {
      g.save();
      const box = layout.lines[line];
      if (block.clipLines && box) { g.beginPath(); if (layout.vertical) g.rect(box.x, -h / 2, box.width, h); else g.rect(-w / 2, box.y - layout.outset, w, box.height + layout.outset * 2); g.clip(); }
      if (alpha === 1 && blur === 0) paintSolid(g, surface, layout, glyphs, states);
      else {
        // 逐字淡入、模糊：每个字作为整体淡化，不必为每档不透明度另开整张画布
        const images = glyphs.map((gl) => { const st = states[gl.index]!; return st.ch === undefined && st.color === undefined && !st.sweep && Math.max(st.scaleX, st.scaleY) < 1.6 ? (blur > 0 ? blurredSprite(layout, gl, surface, blur * layout.size * surface.resolution) : sprite(layout, gl, 'all', surface)) : null; });
        if (images.every((x) => x !== null)) {
          g.globalAlpha = alpha;
          glyphs.forEach((gl, i) => stamp(g, layout, gl, states[gl.index]!, images[i]!, surface.resolution));
          g.restore(); continue;
        }
        const s = scratch(surface.width, surface.height);
        place(s.g, surface); paintSolid(s.g, surface, layout, glyphs, states);
        g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = alpha;
        if (blur > 0) g.filter = `blur(${(blur * layout.size * surface.resolution).toFixed(1)}px)`;
        g.drawImage(s.canvas, 0, 0);
      }
      g.restore();
    }
  }
  if (block.shine !== undefined) {
    // 只在已有像素上叠加，不影响透明处
    g.save(); g.globalCompositeOperation = 'source-atop';
    const x = -w / 2 + (w + layout.size * 2) * block.shine - layout.size, half = layout.size * 0.7;
    const l = g.createLinearGradient(x - half, -half * 0.3, x + half, half * 0.3);
    l.addColorStop(0, '#ffffff00'); l.addColorStop(0.5, '#ffffffe0'); l.addColorStop(1, '#ffffff00');
    g.fillStyle = l; g.fillRect(-w / 2, -h / 2, w, h); g.restore();
  }
  if (block.caret !== undefined && block.caret !== null) {
    const gl = layout.glyphs[Math.min(block.caret, layout.glyphs.length) - 1], first = layout.glyphs[0];
    const s = gl ?? first;
    if (s) {
      const size = s.style.size, thick = size * 0.07;
      g.fillStyle = s.style.gradient ? s.style.gradient.stops[0]!.color : s.style.color;
      if (layout.vertical) g.fillRect(s.x - size / 2, s.y + (gl ? 1 : -1) * size * 0.55, size, thick);
      else g.fillRect(s.x + (gl ? 1 : -1) * (s.advance / 2 + size * 0.08) - thick / 2, s.y - size * 0.5, thick, size);
    }
  }
  g.restore();
  if (layered) {
    target.save(); target.setTransform(1, 0, 0, 1, 0, 0); target.globalAlpha = alpha;
    if (whole.blur > 0) target.filter = `blur(${(whole.blur * layout.size * base.resolution).toFixed(1)}px)`;
    target.drawImage(g.canvas, 0, 0); target.restore();
  }
}
