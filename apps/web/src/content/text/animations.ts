import { ease, resolveParams, catalog, type ActiveAnimation, type Params } from '@opencut/core';
import type { TextLayout } from './layout.ts';
import type { BlockState, GlyphState } from './paint.ts';

/** 每个参与动画的单位（字、词、行或整体） */
interface Step {
  /** 本单位的进度 0..1（已错开）；循环动画为整个周期的相位 */
  q: number;
  /** 整段动画进度或周期相位 */
  p: number; i: number; n: number;
  ms: number;
  /** 该单位固定不变的随机数 0..1 */
  random(salt: number): number;
  params: Params;
}
interface TextAnimation {
  /** all 连同背景框一起运动 */
  unit: 'char' | 'word' | 'line' | 'all';
  /** 相邻单位错开的时间，以单位自身时长为 1；0 为同时 */
  stagger?: number;
  order?: 'random';
  /** 运动会超出内容框多远（字号倍数） */
  reach?: number;
  /** 只沿一个方向越出；along 为文字排列方向 */
  axis?: 'x' | 'y' | 'along';
  /** 整体放大或旋转时，外框最多变为原来的几倍 */
  grow?: number;
  apply?(s: GlyphState, step: Step, layout: TextLayout, glyph: number): void;
  block?(b: BlockState, step: Omit<Step, 'q' | 'i' | 'random'>, layout: TextLayout): void;
}

export const hash = (a: number, b = 0): number => { let h = Math.imul(a + 1, 374761393) ^ Math.imul(b + 1, 668265263); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
const TAU = Math.PI * 2;
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const out = (t: number) => 1 - (1 - t) ** 3;
const inOut = (t: number) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
const back = (t: number) => ease('backOut', t), elastic = (t: number) => ease('elasticOut', t), bounce = (t: number) => ease('bounceOut', t);
const clamp = (t: number) => Math.max(0, Math.min(1, t));
const show = (t: number, over = 0.4) => clamp(t / over);
const NOISE = '零一二三四五六七八九甲乙丙丁天地玄黄宇宙洪荒', NOISE_LATIN = 'ABCDEFGHKLMNPQRSTUVXYZ0123456789#%&*+=?';
const scrambled = (ch: string, seed: number) => { const set = /[\u2e80-\u9fff]/.test(ch) ? NOISE : NOISE_LATIN; return set[Math.floor(hash(seed, 7) * set.length)]!; };

/** 入场：q 由 0 到 1，1 为静止。出场用同一套描述反向播放 */
const ENTER: Record<string, TextAnimation> = {
  fade: { unit: 'all', apply: (s, { q }) => { s.alpha *= q; } },
  type: { unit: 'char', apply: (s, { p, i, n }) => { if (i >= Math.floor(p * n + 1e-6)) s.alpha = 0; }, block: (b, { p, n }) => { b.caret = Math.floor(p * n + 1e-6); } },
  pop: { unit: 'char', stagger: 0.3, apply: (s, { q }) => { const k = back(q); s.scaleX *= k; s.scaleY *= k; s.alpha *= show(q, 0.25); } },
  rise: { unit: 'char', stagger: 0.2, reach: 1, axis: 'y', apply: (s, { q }) => { s.y += (1 - out(q)) * 0.9; s.alpha *= show(q, 0.7); } },
  float_away: { unit: 'char', stagger: 0.2, reach: 1.4, axis: 'y', apply: (s, { q }) => { s.y -= (1 - inOut(q)) * 1.2; s.alpha *= show(q, 0.8); } },
  drop: { unit: 'char', stagger: 0.18, reach: 2.6, axis: 'y', apply: (s, { q }) => { s.y -= (1 - bounce(q)) * 2.2; s.alpha *= show(q, 0.2); } },
  sink: { unit: 'char', stagger: 0.18, reach: 2.4, axis: 'y', apply: (s, { q }) => { s.y += (1 - q) ** 2 * 2.2; s.rotate += (1 - q) * 24; s.alpha *= show(q, 0.6); } },
  blur: { unit: 'char', stagger: 0.15, reach: 0.8, apply: (s, { q }) => { s.blur += (1 - out(q)) * 0.32; s.alpha *= show(q, 0.8); s.scaleX *= mix(1.25, 1, out(q)); s.scaleY *= mix(1.25, 1, out(q)); } },
  roll: { unit: 'char', stagger: 0.12, reach: 0.4, axis: 'y', apply: (s, { q }, l) => { s.y += (1 - out(q)) * l.style.lineHeight * 1.05; }, block: (b) => { b.clipLines = true; } },
  slide_x: { unit: 'all', reach: 4, axis: 'x', apply: (s, { q }) => { s.x -= (1 - out(q)) * 4; s.alpha *= show(q, 0.6); } },
  slide_x_right: { unit: 'all', reach: 4, axis: 'x', apply: (s, { q }) => { s.x += (1 - out(q)) * 4; s.alpha *= show(q, 0.6); } },
  slide_y: { unit: 'all', reach: 2, axis: 'y', apply: (s, { q }) => { s.y += (1 - out(q)) * 2; s.alpha *= show(q, 0.6); } },
  zoom: { unit: 'all', apply: (s, { q }) => { const k = out(q); s.scaleX *= k; s.scaleY *= k; s.alpha *= show(q, 0.5); } },
  burst: { unit: 'all', grow: 1.6, reach: 0.4, apply: (s, { q }) => { const k = mix(1.6, 1, out(q)); s.scaleX *= k; s.scaleY *= k; s.alpha *= show(q, 0.9); } },
  slam: { unit: 'all', grow: 2.6, reach: 0.4, apply: (s, { q, p }) => {
    const hit = clamp(q / 0.55), k = mix(2.6, 1, hit ** 3); s.scaleX *= k; s.scaleY *= k; s.alpha *= show(hit, 0.5);
    if (q > 0.55) { const d = (1 - q) / 0.45; s.x += Math.sin(p * 60) * 0.07 * d; s.y += Math.cos(p * 73) * 0.07 * d; }
  } },
  elastic: { unit: 'all', grow: 1.45, reach: 0.4, apply: (s, { q }) => { const k = Math.max(0, elastic(q)); s.scaleX *= k; s.scaleY *= k; s.alpha *= show(q, 0.1); } },
  spin: { unit: 'char', stagger: 0.2, reach: 0.6, apply: (s, { q }) => { const k = back(q); s.rotate -= (1 - out(q)) * 240; s.scaleX *= k; s.scaleY *= k; s.alpha *= show(q, 0.4); } },
  flip: { unit: 'char', stagger: 0.25, apply: (s, { q }) => { const k = Math.cos(((1 - out(q)) * Math.PI) / 2); s.scaleX *= Math.max(0, k); s.skew += (1 - out(q)) * 18; s.alpha *= show(q, 0.3); } },
  wave: { unit: 'char', stagger: 0.12, reach: 1.6, axis: 'y', apply: (s, { q }) => { s.y += Math.sin((1 - q) * Math.PI * 2.5) * (1 - q) * 1.4; s.alpha *= show(q, 0.35); } },
  swing: { unit: 'char', stagger: 0.18, reach: 1, apply: (s, { q }) => { const a = Math.cos(q * Math.PI * 3.5) * (1 - q) ** 1.4 * 70, r = (a * Math.PI) / 180; s.rotate += a; s.x -= Math.sin(r) * 0.5; s.y -= 0.5 - Math.cos(r) * 0.5; s.alpha *= show(q, 0.2); } },
  scatter: { unit: 'char', stagger: 0.06, reach: 5, apply: (s, { q, random }) => {
    const e = 1 - out(q), a = random(1) * TAU, r = 3 + random(2) * 2.5; s.x += Math.cos(a) * r * e; s.y += Math.sin(a) * r * 0.8 * e; s.rotate += (random(3) - 0.5) * 360 * e; const k = mix(1, 0.3 + random(4) * 1.4, e); s.scaleX *= k; s.scaleY *= k; s.alpha *= show(q, 0.5);
  } },
  random: { unit: 'char', stagger: 0.3, order: 'random', apply: (s, { q }) => { s.alpha *= q; } },
  scramble: { unit: 'char', stagger: 0.18, apply: (s, { q, ms, i }, l, g) => { if (q <= 0) s.alpha = 0; else if (q < 1) { s.ch = scrambled(l.glyphs[g]!.ch, i * 131 + Math.floor(ms / 50)); s.alpha *= 0.75; } } },
  wipe: { unit: 'all', block: (b, { p }) => { b.wipe = { from: 'left', ratio: inOut(p) }; } },
  wipe_right: { unit: 'all', block: (b, { p }) => { b.wipe = { from: 'right', ratio: inOut(p) }; } },
  open: { unit: 'all', block: (b, { p }) => { b.wipe = { from: 'center', ratio: out(p) }; } },
  spread: { unit: 'char', reach: 6, axis: 'along', apply: (s, { q }, l, g) => { const gl = l.glyphs[g]!, e = 1 - out(q), k = Math.min(0.9, (l.size * 10) / Math.max(1, l.width)); if (l.vertical) s.y += (gl.flatY / l.size) * e * k; else s.x += (gl.flatX / l.size) * e * k; s.alpha *= show(q, 0.8); s.blur += e * 0.08; } },
  line: { unit: 'line', stagger: 0.45, reach: 3, axis: 'x', apply: (s, { q }) => { s.x -= (1 - out(q)) * 3; s.alpha *= show(q, 0.6); } },
  word: { unit: 'word', stagger: 0.5, apply: (s, { q }) => { const k = mix(0.4, 1, back(q)); s.scaleX *= k; s.scaleY *= k; s.y += (1 - out(q)) * 0.35; s.alpha *= show(q, 0.3); } },
  neon: { unit: 'char', apply: (s, { p, random }) => { const start = random(1) * 0.3, t = (p - start) / 0.55; s.alpha *= t <= 0 ? 0.06 : t >= 1 ? 1 : hash(Math.floor(t * 9), Math.floor(random(2) * 99)) > 0.45 ? 1 : 0.12; } },
  glitch: { unit: 'char', reach: 1.5, apply: (s, { p, ms, i }) => {
    if (p >= 1) return; const f = Math.floor(ms / 45), k = 1 - p; s.alpha *= p < 0.08 ? 0 : hash(f, 3) < k * 0.35 ? 0.25 : 1; s.x += (hash(f, 1) - 0.5) * 1.4 * k; s.y += (hash(f, i % 3) - 0.5) * 0.35 * k; s.skew += (hash(f, 5) - 0.5) * 50 * k;
  } },
  karaoke: { unit: 'char', apply: (s, { p, i, n, params }, l, g) => { const base = l.glyphs[g]!.style; s.color = String(params.color); s.sweep = { ratio: clamp(p * n - i), color: base.gradient ? base.gradient.stops[0]!.color : base.color }; } },
};

/** 循环动画：相位 0 与 1 必须衔接 */
const LOOP: Record<string, TextAnimation> = {
  wave: { unit: 'char', reach: 0.5, axis: 'y', apply: (s, { p, i }) => { s.y += Math.sin(TAU * (p - i * 0.11)) * 0.2; } },
  bounce: { unit: 'char', reach: 0.8, axis: 'y', apply: (s, { p, i, n }) => { const t = (p - (i / Math.max(n, 4)) * 0.6 + 1) % 1; if (t < 0.4) { const u = t / 0.4; s.y -= Math.sin(u * Math.PI) * 0.45; s.scaleY *= 1 + Math.sin(u * Math.PI) * 0.08; } } },
  jelly: { unit: 'char', reach: 0.6, apply: (s, { p, i, n }) => { const t = (p - (i / Math.max(n, 4)) * 0.5 + 1) % 1; if (t < 0.5) { const w = Math.sin((t / 0.5) * TAU * 1.5) * (1 - t / 0.5) * 0.28; s.scaleX *= 1 + w; s.scaleY *= 1 - w; s.y += w * 0.4; } } },
  shake: { unit: 'all', grow: 1.1, reach: 0.4, apply: (s, { p }) => { const f = Math.floor(p * 8); s.x += (hash(f, 1) - 0.5) * 0.14; s.y += (hash(f, 2) - 0.5) * 0.14; s.rotate += (hash(f, 3) - 0.5) * 4; } },
  swing: { unit: 'all', grow: 1.15, reach: 1.2, apply: (s, { p }) => { s.rotate += Math.sin(TAU * p) * 6; } },
  breathe: { unit: 'all', grow: 1.08, reach: 0.6, apply: (s, { p }) => { const k = 1 + Math.sin(TAU * p) * 0.06; s.scaleX *= k; s.scaleY *= k; } },
  heartbeat: { unit: 'all', grow: 1.2, reach: 0.8, apply: (s, { p }) => { const beat = (c: number, h: number) => Math.exp(-(((p - c) / 0.06) ** 2)) * h, k = 1 + beat(0.15, 0.16) + beat(0.38, 0.1); s.scaleX *= k; s.scaleY *= k; } },
  rainbow: { unit: 'char', apply: (s, { p, i }) => { s.color = hsl((((i * 0.07 - p) % 1) + 1) % 1); } },
  flash: { unit: 'all', apply: (s, { p }) => { s.alpha *= p < 0.5 ? 1 : 0.15; } },
  neon_flicker: { unit: 'char', apply: (s, { p, random }) => { const f = Math.floor(p * 40), bad = random(1) < 0.35; if (bad && f > 24 && f < 34 && hash(f, 9) > 0.45) s.alpha *= 0.18; } },
  float: { unit: 'char', reach: 0.5, apply: (s, { p, random }) => { const a = random(1) * TAU, b = random(2) * TAU; s.x += Math.sin(TAU * p + a) * 0.07; s.y += Math.sin(TAU * p + b) * 0.16; s.rotate += Math.sin(TAU * p + a + b) * 5; } },
  shine: { unit: 'all', block: (b, { p }) => { if (p < 0.6) b.shine = p / 0.6; } },
  flip: { unit: 'char', apply: (s, { p, i, n }) => { const t = clamp((p * (n + 6) - i) / 5); if (t > 0 && t < 1) s.scaleX *= Math.cos(inOut(t) * TAU); } },
  sketch: { unit: 'char', reach: 0.3, apply: (s, { p, i }) => { const f = Math.floor(p * 4) * 17 + i; s.rotate += (hash(f, 1) - 0.5) * 7; s.x += (hash(f, 2) - 0.5) * 0.05; s.y += (hash(f, 3) - 0.5) * 0.07; const k = 1 + (hash(f, 4) - 0.5) * 0.07; s.scaleX *= k; s.scaleY *= k; } },
  glitch: { unit: 'char', reach: 1, apply: (s, { p, i, random }, l, g) => { const f = Math.floor(p * 32); if (!((f > 4 && f < 9) || (f > 20 && f < 23))) return; s.x += (hash(f, 1) - 0.5) * 0.5; s.skew += (hash(f, 2) - 0.5) * 30; if (hash(f, i) > 0.7) s.ch = scrambled(l.glyphs[g]!.ch, f * 31 + i); if (random(f) > 0.85) s.alpha *= 0.3; } },
  spotlight: { unit: 'char', apply: (s, { p, i, n, params }) => { const d = Math.abs(((p * (n + 2) - 1 - i))); if (d < 1) { s.color = String(params.color); const k = 1 + (1 - d) * 0.14; s.scaleX *= k; s.scaleY *= k; } } },
  pulse_words: { unit: 'word', reach: 0.5, apply: (s, { p, i, n }) => { const t = p * n - i; if (t > 0 && t < 1) { const k = 1 + Math.sin(t * Math.PI) * 0.18; s.scaleX *= k; s.scaleY *= k; } } },
  retype: { unit: 'char', apply: (s, { p, i, n }) => { if (i >= Math.floor(clamp(p / 0.6) * n + 1e-6)) s.alpha = 0; }, block: (b, { p, n, ms }) => { b.caret = p < 0.6 || Math.floor(ms / 300) % 2 ? Math.floor(clamp(p / 0.6) * n + 1e-6) : null; } },
  sway: { unit: 'char', reach: 0.4, apply: (s, { p, i }) => { const a = Math.sin(TAU * p + i * 0.5) * 9, r = (a * Math.PI) / 180; s.rotate += a; s.x += Math.sin(r) * 0.45; } },
  orbit: { unit: 'char', reach: 0.3, apply: (s, { p, i }) => { s.x += Math.cos(TAU * p + i * 0.9) * 0.08; s.y += Math.sin(TAU * p + i * 0.9) * 0.08; } },
};
function hsl(h: number): string {
  const f = (n: number) => { const k = (n + h * 12) % 12; return Math.round((0.6 - 0.4 * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255).toString(16).padStart(2, '0'); };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/** 资源 ID → 实现与播放方向 */
const table: Record<string, { def: TextAnimation; reverse?: boolean }> = {};
const enter = (id: string, key: string) => { table[`text_anim_${id}`] = { def: ENTER[key]! }; };
const exit = (id: string, key: string) => { table[`text_anim_${id}`] = { def: ENTER[key]!, reverse: true }; };
for (const [id, key] of Object.entries({
  fade_in: 'fade', typewriter: 'type', pop_in: 'pop', rise_in: 'rise', drop_in: 'drop', blur_in: 'blur', roll_in: 'roll', slide_left_in: 'slide_x', slide_up_in: 'slide_y', zoom_in: 'zoom', slam_in: 'slam',
  elastic_in: 'elastic', spin_in: 'spin', flip_in: 'flip', wave_in: 'wave', swing_in: 'swing', scatter_in: 'scatter', random_in: 'random', scramble_in: 'scramble', wipe_in: 'wipe', open_in: 'open', spread_in: 'spread',
  line_in: 'line', word_in: 'word', neon_on: 'neon', glitch_in: 'glitch', karaoke: 'karaoke',
})) enter(id, key);
for (const [id, key] of Object.entries({
  fade_out: 'fade', typewriter_out: 'type', pop_out: 'pop', rise_out: 'float_away', sink_out: 'sink', blur_out: 'blur', roll_out: 'roll', slide_right_out: 'slide_x_right', slide_down_out: 'slide_y', zoom_out: 'zoom', burst_out: 'burst',
  spin_out: 'spin', flip_out: 'flip', scatter_out: 'scatter', random_out: 'random', scramble_out: 'scramble', wipe_out: 'wipe_right', close_out: 'open', spread_out: 'spread', glitch_out: 'glitch',
})) exit(id, key);
for (const key of Object.keys(LOOP)) table[`text_anim_${key}`] = { def: LOOP[key]! };
export const textAnimationIds = (): string[] => Object.keys(table);

/** 动画可能越出静止画面多远（像素），横竖分开以免位图过大 */
export function animationReach(ids: readonly string[], size: number, width: number, height: number): { x: number; y: number } {
  const at = (axis: 'x' | 'y') => Math.max(0, ...ids.map((id) => {
    const def = table[id]?.def, moves = def?.axis === 'along' ? (width >= height ? 'x' : 'y') : def?.axis;
    // 单向移动时另一方向只留少量余地
    return def ? Math.min(def.reach ?? 0, moves && moves !== axis ? 0.4 : Infinity) * size + (((def.grow ?? 1) - 1) / 2) * Math.max(width, height) : 0;
  }));
  return { x: at('x'), y: at('y') };
}

/** 把一个动画叠加到各字的状态上 */
export function applyAnimation(a: ActiveAnimation, layout: TextLayout, states: GlyphState[], block: BlockState): void {
  const entry = table[a.ref.resourceId];
  if (!entry || !layout.glyphs.length) return;
  const { def, reverse } = entry, loop = a.slot === 'loop';
  const p = reverse ? 1 - a.progress : a.progress;
  const params = resolveParams(catalog.get(a.ref.resourceId), a.ref.params);
  const { unit } = def, last = layout.glyphs[layout.glyphs.length - 1]!;
  const n = unit === 'char' ? layout.glyphs.length : unit === 'word' ? layout.words : unit === 'line' ? last.line + 1 : 1;
  const step = Math.min(def.stagger ?? 0, 3 / Math.max(1, n - 1)), total = 1 + (n - 1) * step;
  const ranks = def.order === 'random' ? [...Array(n).keys()].sort((x, y) => hash(x, 11) - hash(y, 11)).reduce<number[]>((r, v, k) => { r[v] = k; return r; }, []) : null;
  if (def.apply && unit === 'all') def.apply(block.whole, { q: p, p, i: 0, n: 1, ms: a.elapsedMs, random: (salt) => hash(0, salt), params }, layout, 0);
  else if (def.apply) for (const gl of layout.glyphs) {
    const i = unit === 'char' ? gl.index : unit === 'word' ? gl.word : gl.line;
    const q = loop ? p : clamp(p * total - (ranks ? ranks[i]! : i) * step);
    const s = states[gl.index]!, sx = s.scaleX, sy = s.scaleY, r = s.rotate;
    def.apply(s, { q, p, i, n, ms: a.elapsedMs, random: (salt) => hash(i, salt), params }, layout, gl.index);
    if (unit !== 'char') pivot(s, sx, sy, r, gl, unit as 'word' | 'line', layout);
  }
  def.block?.(block, { p, n, ms: a.elapsedMs, params }, layout);
  if (!loop && unit !== 'all') block.backgroundAlpha *= clamp(p * 5);
}

/** 词、行作为一个刚体缩放旋转：把各字绕公共中心的位移补上 */
function pivot(s: GlyphState, sx: number, sy: number, r: number, gl: TextLayout['glyphs'][number], unit: 'word' | 'line', layout: TextLayout): void {
  const kx = s.scaleX / (sx || 1), ky = s.scaleY / (sy || 1), a = ((s.rotate - r) * Math.PI) / 180;
  if (kx === 1 && ky === 1 && a === 0) return;
  const same = layout.glyphs.filter((g) => (unit === 'word' ? g.word === gl.word : g.line === gl.line));
  const cx = same.reduce((t, g) => t + g.x, 0) / same.length, cy = same.reduce((t, g) => t + g.y, 0) / same.length;
  const dx = gl.x - cx, dy = gl.y - cy, x = dx * kx, y = dy * ky, c = Math.cos(a), q = Math.sin(a);
  s.x += (x * c - y * q - dx) / layout.size; s.y += (x * q + y * c - dy) / layout.size;
}
