import { Fft2 } from './fft.ts';
import { fitMotion, type Similarity } from './fit.ts';
import { findSpots, followAll, type Spot } from './flow.ts';
import { createGray, halve, pyramid, sample, toGray, type Gray, type Pixels } from './image.ts';

/** 目标在分析图上的位姿，像素坐标；width/height 已含缩放 */
export interface Pose { x: number; y: number; width: number; height: number; rotation: number }
export interface Tracked { pose: Pose; /** 0..1，低于 WEAK 视为看不清 */ score: number }
export const WEAK = 0.45;

/** 一帧画面：亮度逐级缩小备用，颜色按需取样 */
export class Frame {
  readonly pixels: Pixels;
  private readonly levels: Gray[];
  constructor(pixels: Pixels) { this.pixels = pixels; this.levels = [toGray(pixels)]; }
  /** 取样间距为 step 像素时该用的亮度图：缩小取样不产生混叠 */
  level(step: number): { image: Gray; scale: number } {
    let n = 0;
    while (step >= 1.7 && n < 4) { n++; step /= 2; if (!this.levels[n]) this.levels[n] = halve(this.levels[n - 1]!); }
    return { image: this.levels[n]!, scale: 1 / 2 ** n };
  }
}

// ---------- 相关滤波：粗定位，靠颜色和轮廓，目标没有纹理时也有效 ----------

const N = 64, FEATURES = 7, PADDING = 2.6, fft = new Fft2(N), CELLS = N * N;
const windowed = Float32Array.from({ length: CELLS }, (_, i) => Math.sin((Math.PI * ((i % N) + 0.5)) / N) ** 2 * Math.sin((Math.PI * (Math.floor(i / N) + 0.5)) / N) ** 2);
type Spectrum = { re: Float32Array; im: Float32Array }[];
/** 期望响应：正中一个窄峰 */
const wanted = (() => { const re = new Float32Array(CELLS), im = new Float32Array(CELLS), s = (N / PADDING) * 0.09; for (let i = 0; i < CELLS; i++) { const x = (i % N) - N / 2, y = Math.floor(i / N) - N / 2; re[i] = Math.exp(-(x * x + y * y) / (2 * s * s)); } fft.forward(re, im); return { re, im }; })();

/** 以目标为中心取 64×64：亮度、四个方向的梯度、两路色度，加窗后变换到频域 */
function describe(frame: Frame, pose: Pose): Spectrum {
  const { data, width: W, height: H } = frame.pixels, stepX = (pose.width * PADDING) / N, stepY = (pose.height * PADDING) / N, a = (pose.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const { image, scale } = frame.level(Math.min(stepX, stepY)), gray = createGray(N, N), out: Spectrum = Array.from({ length: FEATURES }, () => ({ re: new Float32Array(CELLS), im: new Float32Array(CELLS) }));
  for (let i = 0; i < CELLS; i++) {
    const u = ((i % N) + 0.5 - N / 2) * stepX, v = (Math.floor(i / N) + 0.5 - N / 2) * stepY, x = pose.x + u * c - v * s, y = pose.y + u * s + v * c;
    gray.data[i] = sample(image, (x + 0.5) * scale - 0.5, (y + 0.5) * scale - 0.5);
    const p = (Math.min(H - 1, Math.max(0, Math.round(y))) * W + Math.min(W - 1, Math.max(0, Math.round(x)))) * 4, r = data[p]!, g = data[p + 1]!, b = data[p + 2]!;
    out[5]!.re[i] = (r - g) / 128; out[6]!.re[i] = (b - (r + g) / 2) / 128;
  }
  const g = gray.data;
  let mean = 0, spread = 0;
  for (const v of g) mean += v / CELLS;
  for (const v of g) spread += (v - mean) ** 2 / CELLS;
  spread = Math.sqrt(spread) + 8;
  for (let i = 0; i < CELLS; i++) {
    const x = i % N, y = i - x, gx = g[y + Math.min(N - 1, x + 1)]! - g[y + Math.max(0, x - 1)]!, gy = g[Math.min(CELLS - N, y + N) + x]! - g[Math.max(0, y - N) + x]!;
    out[0]!.re[i] = ((g[i]! - mean) / spread) * 0.5;
    // 方向按半圆归类：明暗反转的边缘视为同向
    const m = Math.hypot(gx, gy) / spread, t = ((Math.atan2(gy, gx) + Math.PI) / Math.PI) * 4 % 4, k = Math.floor(t) % 4, f = t - Math.floor(t);
    out[1 + k]!.re[i]! += m * (1 - f); out[1 + ((k + 1) % 4)]!.re[i]! += m * f;
  }
  for (const { re, im } of out) {
    let average = 0;
    for (const v of re) average += v / CELLS;
    for (let i = 0; i < CELLS; i++) re[i] = (re[i]! - average) * windowed[i]!;
    fft.forward(re, im);
  }
  return out;
}
class Correlator {
  private top: Spectrum | null = null;
  private readonly energy = new Float32Array(CELLS);
  learn(f: Spectrum, rate: number): void {
    const first = !this.top;
    this.top ??= f.map(() => ({ re: new Float32Array(CELLS), im: new Float32Array(CELLS) }));
    const keep = first ? 0 : 1 - rate, add = first ? 1 : rate;
    for (let i = 0; i < CELLS; i++) { let e = 0; for (const c of f) e += c.re[i]! ** 2 + c.im[i]! ** 2; this.energy[i] = this.energy[i]! * keep + e * add; }
    f.forEach((c, k) => { const t = this.top![k]!; for (let i = 0; i < CELLS; i++) { t.re[i] = t.re[i]! * keep + add * (wanted.re[i]! * c.re[i]! + wanted.im[i]! * c.im[i]!); t.im[i] = t.im[i]! * keep + add * (wanted.im[i]! * c.re[i]! - wanted.re[i]! * c.im[i]!); } });
  }
  /** 峰值位置（占取样范围的比例，中心为 0）与清晰程度 */
  find(f: Spectrum): { x: number; y: number; peak: number; clarity: number } {
    const re = new Float32Array(CELLS), im = new Float32Array(CELLS);
    f.forEach((c, k) => { const t = this.top![k]!; for (let i = 0; i < CELLS; i++) { re[i]! += t.re[i]! * c.re[i]! - t.im[i]! * c.im[i]!; im[i]! += t.re[i]! * c.im[i]! + t.im[i]! * c.re[i]!; } });
    let typical = 0;
    for (const e of this.energy) typical += e / CELLS;
    for (let i = 0; i < CELLS; i++) { const d = this.energy[i]! + typical * 0.02 + 1e-6; re[i]! /= d; im[i]! /= d; }
    fft.inverse(re, im);
    let at = 0;
    for (let i = 1; i < CELLS; i++) if (re[i]! > re[at]!) at = i;
    const px = at % N, py = Math.floor(at / N), peak = re[at]!;
    let mean = 0, square = 0, n = 0;
    for (let i = 0; i < CELLS; i++) { if (Math.abs((i % N) - px) < 6 && Math.abs(Math.floor(i / N) - py) < 6) continue; mean += re[i]!; square += re[i]! ** 2; n++; }
    mean /= n;
    const spread = Math.sqrt(Math.max(1e-12, square / n - mean * mean)), value = (x: number, y: number) => re[((y + N) % N) * N + ((x + N) % N)]!;
    const refine = (l: number, r: number) => { const d = l - 2 * peak + r; return Math.abs(d) < 1e-9 ? 0 : Math.max(-0.5, Math.min(0.5, (0.5 * (l - r)) / d)); };
    return { x: (px + refine(value(px - 1, py), value(px + 1, py)) - N / 2) / N, y: (py + refine(value(px, py - 1), value(px, py + 1)) - N / 2) / N, peak, clarity: (peak - mean) / spread };
  }
}

// ---------- 特征对齐：精确求位移、缩放、旋转 ----------

/** 按位姿摆正后的目标画面，边长约 88 像素，四周多留一圈 */
interface View { levels: Gray[]; pose: Pose; /** 分析图像素 / 摆正图像素 */ step: number; spots: Spot[] }
const SPAN = 88, MARGIN = 1.35;
function straighten(frame: Frame, pose: Pose, shape: { width: number; height: number }): View {
  const step = Math.sqrt((pose.width * pose.height) / (shape.width * shape.height)), w = Math.round(shape.width * MARGIN), h = Math.round(shape.height * MARGIN), image = createGray(w, h), a = (pose.rotation * Math.PI) / 180, c = Math.cos(a) * step, s = Math.sin(a) * step, source = frame.level(step);
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) { const u = x - (w - 1) / 2, v = y - (h - 1) / 2; image.data[i] = sample(source.image, (pose.x + u * c - v * s + 0.5) * source.scale - 0.5, (pose.y + u * s + v * c + 0.5) * source.scale - 0.5); }
  return { levels: pyramid(image, 3), pose, step, spots: [] };
}
function withSpots(view: View, shape: { width: number; height: number }): View {
  const image = view.levels[0]!, w = shape.width / 2, h = shape.height / 2, cx = (image.width - 1) / 2, cy = (image.height - 1) / 2;
  // 只取框内略收一圈的椭圆：四角多半是背景
  view.spots = findSpots(image, { cols: 5, rows: 5, perCell: 3, border: 6, gap: 5, accept: (x, y) => ((x - cx) / w) ** 2 + ((y - cy) / h) ** 2 < 1.05 });
  return view;
}
/** 从 from 到 to 的残余运动，坐标以摆正图中心为原点 */
function align(from: View, to: View, shape: { width: number; height: number }): { motion: Similarity; support: number; count: number } | null {
  if (from.spots.length < 5) return null;
  const cx = (from.levels[0]!.width - 1) / 2, cy = (from.levels[0]!.height - 1) / 2;
  const pairs = followAll(from.levels, to.levels, from.spots, undefined, 0.8).map((p) => ({ ...p, x: p.x - cx, y: p.y - cy, u: p.u - cx, v: p.v - cy }));
  // 越靠近中心越可信
  const fit = fitMotion(pairs, { tolerance: 1.6, rounds: 90, maxScale: 1.25, weight: (p) => Math.exp(-(((p.x / shape.width) * 2) ** 2 + ((p.y / shape.height) * 2) ** 2) * 0.9) });
  if (!fit || fit.inliers.length < 5) return null;
  // 支持点少（素净的目标）时转角和缩放并不可靠：不转，缩放缓慢跟上
  const firm = Math.min(1, Math.max(0, (fit.inliers.length - 7) / 9)), { a, b, tx, ty } = fit.motion, scale = 1 + (Math.hypot(a, b) - 1) * (0.25 + 0.75 * firm), turn = Math.atan2(b, a) * firm;
  return { motion: { a: scale * Math.cos(turn), b: scale * Math.sin(turn), tx, ty }, support: fit.support * Math.min(1, pairs.length / (from.spots.length * 0.6)), count: fit.inliers.length };
}
const moved = (view: View, m: Similarity, base: { width: number; height: number }, shape: { width: number; height: number }): Pose => {
  const a = (view.pose.rotation * Math.PI) / 180, c = Math.cos(a) * view.step, s = Math.sin(a) * view.step, scale = (view.step * Math.hypot(m.a, m.b) * shape.width) / base.width;
  return { x: view.pose.x + m.tx * c - m.ty * s, y: view.pose.y + m.tx * s + m.ty * c, width: base.width * scale, height: base.height * scale, rotation: view.pose.rotation + (Math.atan2(m.b, m.a) * 180) / Math.PI };
};
/** 框内（椭圆）两幅摆正图的相关程度，-1..1 */
function similarity(a: Gray, b: Gray, shape: { width: number; height: number }): number {
  const cx = (a.width - 1) / 2, cy = (a.height - 1) / 2;
  let n = 0, x = 0, y = 0, xx = 0, yy = 0, xy = 0;
  for (let j = 0, i = 0; j < a.height; j++) for (let k = 0; k < a.width; k++, i++) {
    if (((k - cx) / shape.width) ** 2 + ((j - cy) / shape.height) ** 2 > 0.25) continue;
    const p = a.data[i]!, q = b.data[i]!; n++; x += p; y += q; xx += p * p; yy += q * q; xy += p * q;
  }
  const dx = xx - (x * x) / n, dy = yy - (y * y) / n;
  return (xy - (x * y) / n) / Math.sqrt(Math.max(1e-6, dx * dy));
}
/** 框内靠中心部分的平均颜色与纹理强度 */
interface Tint { r: number; g: number; b: number; texture: number }
function tintOf(frame: Frame, pose: Pose): Tint {
  const { data, width: W, height: H } = frame.pixels, a = (pose.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  let r = 0, g = 0, b = 0, q = 0, n = 0;
  for (let j = -6; j <= 6; j++) for (let k = -6; k <= 6; k++) {
    if (j * j + k * k > 36) continue;
    const u = (k / 6) * 0.36 * pose.width, v = (j / 6) * 0.36 * pose.height, p = (Math.min(H - 1, Math.max(0, Math.round(pose.y + u * s + v * c))) * W + Math.min(W - 1, Math.max(0, Math.round(pose.x + u * c - v * s)))) * 4;
    r += data[p]!; g += data[p + 1]!; b += data[p + 2]!; q += (data[p]! + data[p + 1]! + data[p + 2]!) ** 2 / 9; n++;
  }
  r /= n; g /= n; b /= n;
  return { r, g, b, texture: Math.max(0, q / n - ((r + g + b) / 3) ** 2) };
}
/** 颜色接近程度 0..1；整体变亮变暗容许多一些 */
function sameTint(a: Tint, b: Tint): number {
  const l = (b.r + b.g + b.b - a.r - a.g - a.b) / 3, dr = b.r - a.r - l, dg = b.g - a.g - l, db = b.b - a.b - l;
  return Math.exp(-(dr * dr + dg * dg + db * db + l * l * 0.35) / (2 * 26 * 26)) * Math.exp(-Math.max(0, b.texture - a.texture * 2 - 150) / 900);
}

/** 色块：与目标颜色一致的像素的重心与总量，以框宽高为单位。素净的目标靠它精确定位 */
interface Blob { x: number; y: number; mass: number; /** 框外也有多少同色像素；高则颜色不足以区分 */ outside: number }
function blobOf(frame: Frame, pose: Pose, tint: Tint): Blob {
  const { data, width: W, height: H } = frame.pixels, a = (pose.rotation * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a), n = 56, reach = 1.7;
  let mass = 0, sx = 0, sy = 0, outer = 0;
  for (let j = 0; j < n; j++) for (let k = 0; k < n; k++) {
    const u = ((k + 0.5) / n - 0.5) * reach, v = ((j + 0.5) / n - 0.5) * reach, px = pose.x + u * pose.width * c - v * pose.height * s, py = pose.y + u * pose.width * s + v * pose.height * c;
    if (px < 0 || py < 0 || px > W - 1.001 || py > H - 1.001) continue;
    const x = px | 0, y = py | 0, fx = px - x, fy = py - y, p = (y * W + x) * 4, q = p + W * 4;
    const at = (o: number) => (data[p + o]! * (1 - fx) + data[p + 4 + o]! * fx) * (1 - fy) + (data[q + o]! * (1 - fx) + data[q + 4 + o]! * fx) * fy;
    const dr = at(0) - tint.r, dg = at(1) - tint.g, db = at(2) - tint.b, l = (dr + dg + db) / 3, d = (dr - l) ** 2 + (dg - l) ** 2 + (db - l) ** 2 + l * l * 0.6, w = Math.exp(-d / (2 * 24 * 24));
    if (w < 0.05) continue;
    mass += w; sx += w * u; sy += w * v;
    if (Math.max(Math.abs(u), Math.abs(v)) > 0.62) outer += w;
  }
  const cell = (reach / n) ** 2;
  return { x: mass ? sx / mass : 0, y: mass ? sy / mass : 0, mass: mass * cell, outside: mass ? outer / mass : 1 };
}

export class BoxTracker {
  private pose: Pose;
  private readonly base: { width: number; height: number };
  private readonly shape: { width: number; height: number };
  private readonly correlator = new Correlator();
  /** 起始画面，相当于「目标长什么样」；外观变化太大后换成较近的一帧 */
  private anchor: View;
  private last: View;
  /** 与参照对不上的连续帧数 */
  private adrift = 0;
  private speed = { x: 0, y: 0 };
  private clear = 0;
  private readonly tint: Tint;
  /** 起始时的色块；目标有纹理或颜色不突出时为 null，不用这种方法 */
  private readonly blob: Blob | null;
  /** 看得清时的位置，用来推算被挡住后的去向 */
  private readonly trail: { x: number; y: number }[] = [];
  /** 已连续看不清的帧数 */
  private blind = 0;

  constructor(frame: Frame, pose: Pose) {
    const k = SPAN / Math.sqrt(pose.width * pose.height), ratio = Math.min(2.6, Math.max(1 / 2.6, Math.sqrt(pose.width / pose.height)));
    this.pose = { ...pose }; this.base = { width: pose.width, height: pose.height };
    this.shape = { width: Math.min(pose.width * k, SPAN * ratio), height: Math.min(pose.height * k, SPAN / ratio) };
    this.anchor = this.last = withSpots(straighten(frame, pose, this.shape), this.shape);
    this.correlator.learn(describe(frame, pose), 1);
    this.tint = tintOf(frame, pose);
    const blob = blobOf(frame, pose, this.tint);
    // 内部有足够特征点时用特征点，能得到转角
    const image = this.anchor.levels[0]!, inner = this.anchor.spots.filter((s) => ((s.x - (image.width - 1) / 2) / this.shape.width) ** 2 + ((s.y - (image.height - 1) / 2) / this.shape.height) ** 2 < 0.09);
    this.blob = inner.length < 5 && this.tint.texture < 260 && blob.outside < 0.06 && blob.mass > 0.25 ? blob : null;
  }
  /** 按色块的重心和面积求位置、大小；色块变得不完整或混入别处时返回 null */
  private byColor(frame: Frame, guess: Pose): Pose | null {
    const { blob, base } = this;
    if (!blob) return null;
    let pose = { ...guess };
    for (let i = 0; i < 6; i++) {
      const b = blobOf(frame, pose, this.tint), k = Math.sqrt(b.mass / blob.mass);
      if (b.outside > 0.2 || k < 0.7 || k > 1.35) return null;
      const dx = (b.x - blob.x * k) * pose.width, dy = (b.y - blob.y * k) * pose.height, a = (pose.rotation * Math.PI) / 180, width = pose.width * k;
      pose = { ...pose, x: pose.x + dx * Math.cos(a) - dy * Math.sin(a), y: pose.y + dx * Math.sin(a) + dy * Math.cos(a), width, height: (width * base.height) / base.width };
      if (Math.hypot(dx, dy) < 0.03 && Math.abs(k - 1) < 0.002) break;
    }
    return pose;
  }
  /** 与最初的样子相比有多像：纹理丰富的看图案，素净的看颜色 */
  private likeness(frame: Frame, pose: Pose, view: View): number {
    const pattern = Math.max(similarity(this.anchor.levels[0]!, view.levels[0]!, this.shape), similarity(this.last.levels[0]!, view.levels[0]!, this.shape) * 0.92), plain = Math.exp(-this.tint.texture / 220);
    return plain < 0.03 ? pattern : pattern * (1 - plain) + sameTint(this.tint, tintOf(frame, pose)) * plain;
  }
  /** 目标重新出现时在附近各处寻找。像它、响应清楚、又能与参照对齐的才算找到 */
  private search(frame: Frame): Pose | null {
    const { blind, pose, base, shape } = this, reach = Math.min(3, 1 + Math.floor(blind / 6)), n = this.trail.length, start = this.trail[n - 1] ?? pose, places: Pose[] = [];
    for (let j = -reach; j <= reach; j++) for (let k = -reach; k <= reach; k++) places.push({ ...pose, x: pose.x + k * pose.width * 0.8, y: pose.y + j * pose.height * 0.8 });
    places.push({ ...pose, x: start.x, y: start.y });
    let best: { pose: Pose; peak: number } | null = null;
    for (const p of places) {
      if (p.x < 0 || p.y < 0 || p.x >= frame.pixels.width || p.y >= frame.pixels.height) continue;
      const f = this.correlator.find(describe(frame, p)), a = (p.rotation * Math.PI) / 180, u = f.x * PADDING * p.width, v = f.y * PADDING * p.height;
      if (f.clarity > Math.max(5, this.clear * 0.4) && f.peak > (best?.peak ?? 0)) best = { pose: { ...p, x: p.x + u * Math.cos(a) - v * Math.sin(a), y: p.y + u * Math.sin(a) + v * Math.cos(a) }, peak: f.peak };
    }
    if (!best) return null;
    let view = straighten(frame, best.pose, shape), found = best.pose;
    const match = align(this.anchor, view, shape);
    if (match && match.support > 0.3) { found = moved(view, match.motion, base, shape); view = straighten(frame, found, shape); }
    return this.likeness(frame, found, view) > 0.6 ? found : null;
  }

  /** 被遮挡：停止学习，沿惯性前进，等它重新出现 */
  private lose(): Tracked {
    this.blind++;
    this.pose = { ...this.pose, x: this.pose.x + this.speed.x, y: this.pose.y + this.speed.y };
    this.speed.x *= 0.98; this.speed.y *= 0.98;
    return { pose: this.pose, score: 0 };
  }
  push(frame: Frame): Tracked {
    const { shape, base } = this;
    if (this.blind) {
      const again = this.search(frame);
      if (again) { this.pose = again; this.blind = 0; this.speed = { x: 0, y: 0 }; this.trail.length = 0; this.last = withSpots(straighten(frame, again, shape), shape); }
      else return this.lose();
    }
    const before = this.pose;
    let guess: Pose = { ...before, x: before.x + this.speed.x * 0.7, y: before.y + this.speed.y * 0.7 };
    // 位移较大时，以新位置为中心再找一次，窗口边缘的响应不准
    let found = this.correlator.find(describe(frame, guess));
    for (let round = 0; round < 3; round++) {
      const a = (guess.rotation * Math.PI) / 180, u = found.x * PADDING * guess.width, v = found.y * PADDING * guess.height;
      const next = { ...guess, x: guess.x + u * Math.cos(a) - v * Math.sin(a), y: guess.y + u * Math.sin(a) + v * Math.cos(a) }, far = Math.hypot(found.x, found.y) > 0.05;
      if (found.clarity < 4) break;
      guess = next;
      if (!far) break;
      found = this.correlator.find(describe(frame, guess));
    }
    let view = straighten(frame, guess, shape), pose: Pose | null = null, exact = false;
    // 先与参照画面对齐（没有累积误差），对不上再与上一帧对齐
    const colored = this.byColor(frame, guess);
    let match = colored ? null : align(this.anchor, view, shape);
    if (colored) { pose = colored; exact = true; }
    else if (match && match.support > 0.35) {
      pose = moved(view, match.motion, base, shape); exact = true;
      if (Math.hypot(match.motion.tx, match.motion.ty) > 6 || Math.abs(Math.hypot(match.motion.a, match.motion.b) - 1) > 0.06) {
        // 残余较大：摆正到新位姿后再求一次，更准
        const again = straighten(frame, pose, shape), better = align(this.anchor, again, shape);
        if (better && better.support > 0.35) { view = again; pose = moved(again, better.motion, base, shape); }
      }
    } else if ((match = align(this.last, view, shape)) && match.support > 0.4) {
      // last 与 anchor 的摆正方式相同，残余运动可直接叠加
      pose = moved(view, match.motion, base, shape);
    }
    // 特征点结果与相关滤波相差太远时，多半跟到了背景上
    if (pose && Math.hypot(pose.x - guess.x, pose.y - guess.y) > Math.max(guess.width, guess.height) * 0.35 && found.clarity > 9) { pose = null; exact = false; }
    const next = pose ?? guess, growth = Math.min(1.12, Math.max(1 / 1.12, next.width / before.width));
    next.width = Math.min(base.width * 12, Math.max(base.width / 12, before.width * growth)); next.height = (next.width * base.height) / base.width;

    const seen = withSpots(straighten(frame, next, shape), shape), alike = this.likeness(frame, next, seen);
    this.clear = this.clear || found.clarity;
    const strength = Math.min(1, found.clarity / Math.max(8, this.clear * 0.8)), score = Math.max(0, Math.min(1, alike * 0.65 + strength * 0.35));
    if (score < WEAK) {
      // 快被挡住时的几帧已不可信，从更早的轨迹推算速度
      const { trail } = this, late = trail[trail.length - 5], early = trail[Math.max(0, trail.length - 13)];
      if (late && early && late !== early) { const n = trail.length - 5 - Math.max(0, trail.length - 13); this.speed = { x: (late.x - early.x) / n, y: (late.y - early.y) / n }; this.pose = { ...before, x: late.x + this.speed.x * 4, y: late.y + this.speed.y * 4 }; }
      return { ...this.lose(), score };
    }
    this.speed = { x: this.speed.x * 0.4 + (next.x - before.x) * 0.6, y: this.speed.y * 0.4 + (next.y - before.y) * 0.6 };
    this.pose = next; this.last = seen;
    this.trail.push({ x: next.x, y: next.y });
    if (this.trail.length > 24) this.trail.shift();
    this.adrift = exact ? 0 : this.adrift + 1;
    if (this.adrift >= 6 && pose) { this.anchor = seen; this.adrift = 0; }
    if (score > 0.6) this.correlator.learn(describe(frame, next), 0.03);
    return { pose: next, score };
  }
}

/**
 * 去抖：滑动窗口内拟合二次曲线。匀速和加速运动不被拖慢，只滤掉逐帧的微小抖动。
 */
export function settle(values: readonly number[], radius = 3): number[] {
  const n = values.length;
  return values.map((_, i) => {
    const r = Math.min(radius, i, n - 1 - i);
    if (r < 1) return values[i]!;
    let s0 = 0, s2 = 0, s4 = 0, t0 = 0, t2 = 0;
    for (let k = -r; k <= r; k++) { const w = 1 - (k / (r + 1)) ** 2, v = values[i + k]!; s0 += w; s2 += w * k * k; s4 += w * k ** 4; t0 += w * v; t2 += w * k * k * v; }
    // r=1 时三点恰好被抛物线穿过，等于原值；改取加权平均
    return r === 1 ? t0 / s0 : (s4 * t0 - s2 * t2) / (s0 * s4 - s2 * s2);
  });
}
