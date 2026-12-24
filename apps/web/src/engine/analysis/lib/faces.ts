import { FACE_PARTS, FACE_POINT_COUNT, MAX_FACES, faceFromMesh, type Face } from '@opencut/core';
import type { Pixels } from './image.ts';

/** 图像中的旋转方框，像素坐标；rotation 为弧度，顺时针 */
export interface Region { x: number; y: number; size: number; rotation: number }
interface Found extends Region { score: number }
/** 推理函数：输入 NHWC 图像 */
export interface FaceModels {
  /** 128×128×3，-1..1 → 896 个候选框（每个 16 个数）与得分 */
  detect(image: Float32Array): Promise<{ boxes: Float32Array; scores: Float32Array }>;
  /** 256×256×3，0..1 → 478 点（每点 3 个数，单位像素）与是否为人脸的对数几率 */
  mesh(image: Float32Array): Promise<{ points: Float32Array; presence: number }>;
}
const DETECT = 128, MESH = 256;
const sigmoid = (v: number) => 1 / (1 + Math.exp(-Math.min(50, Math.max(-50, v))));

/** 逐级减半的 RGB 图：大面积缩小取样时不丢细节、不闪烁 */
export class Picture {
  readonly width: number; readonly height: number;
  private readonly levels: Pixels[];
  constructor(pixels: Pixels) { this.width = pixels.width; this.height = pixels.height; this.levels = [pixels]; }
  private level(n: number): Pixels {
    while (this.levels.length <= n) {
      const s = this.levels.at(-1)!, w = s.width >> 1, h = s.height >> 1, data = new Uint8Array(w * h * 4), row = s.width * 4;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4, p = y * 2 * row + x * 8; for (let c = 0; c < 3; c++) data[o + c] = (s.data[p + c]! + s.data[p + 4 + c]! + s.data[p + row + c]! + s.data[p + row + 4 + c]! + 2) >> 2; }
      this.levels.push({ data, width: w, height: h });
    }
    return this.levels[n]!;
  }
  /** 取出一块旋转方框，缩放为 n×n，值为 v / 255 * gain + offset；图外为黑 */
  crop(r: Region, n: number, gain: number, offset: number): Float32Array {
    const out = new Float32Array(n * n * 3), step = r.size / n;
    let depth = 0;
    while (step / 2 ** depth > 1.5 && Math.min(this.width, this.height) >> (depth + 1) >= 16) depth++;
    const k = 1 / 2 ** depth, { data, width: W, height: H } = this.level(depth), c = Math.cos(r.rotation) * step, s = Math.sin(r.rotation) * step;
    for (let y = 0, i = 0; y < n; y++) for (let x = 0; x < n; x++, i += 3) {
      const u = x + 0.5 - n / 2, v = y + 0.5 - n / 2, px = (r.x + u * c - v * s) * k - 0.5, py = (r.y + u * s + v * c) * k - 0.5, x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0;
      const inside = (a: number, b: number) => a >= 0 && b >= 0 && a < W && b < H, w00 = inside(x0, y0) ? (1 - fx) * (1 - fy) : 0, w10 = inside(x0 + 1, y0) ? fx * (1 - fy) : 0, w01 = inside(x0, y0 + 1) ? (1 - fx) * fy : 0, w11 = inside(x0 + 1, y0 + 1) ? fx * fy : 0, p = (y0 * W + x0) * 4, q = p + W * 4;
      for (let ch = 0; ch < 3; ch++) out[i + ch] = (((w00 && w00 * data[p + ch]!) + (w10 && w10 * data[p + 4 + ch]!) + (w01 && w01 * data[q + ch]!) + (w11 && w11 * data[q + 4 + ch]!)) / 255) * gain + offset;
    }
    return out;
  }
}

/** 候选框中心，与模型结构对应：8 像素网格每格 2 个，16 像素网格每格 6 个 */
const ANCHORS = ([[16, 2], [8, 6]] as const).flatMap(([grid, each]) => Array.from({ length: grid * grid * each }, (_, i) => { const cell = Math.floor(i / each); return [((cell % grid) + 0.5) / grid, (Math.floor(cell / grid) + 0.5) / grid] as const; }));
const overlap = (a: Region, b: Region): number => {
  const half = (a.size + b.size) / 2, w = Math.min(a.size, b.size, half - Math.abs(a.x - b.x)), h = Math.min(a.size, b.size, half - Math.abs(a.y - b.y));
  if (w <= 0 || h <= 0) return 0;
  // 大框套小框也算重复
  return (w * h) / Math.min(a.size, b.size) ** 2;
};
/** 模型输出 → 图像坐标中的人脸方框（已放大到网格模型需要的范围，并按双眼摆正） */
export function decode(boxes: Float32Array, scores: Float32Array, square: Region, threshold: number): Found[] {
  const raw: Found[] = [];
  ANCHORS.forEach(([ax, ay], i) => {
    const score = sigmoid(scores[i]!);
    if (score < threshold) return;
    const at = (k: number, a: number) => boxes[i * 16 + k]! / DETECT + a, place = (u: number, v: number) => [square.x + (u - 0.5) * square.size, square.y + (v - 0.5) * square.size] as const;
    const [x, y] = place(at(0, ax), at(1, ay)), [rx, ry] = place(at(4, ax), at(5, ay)), [lx, ly] = place(at(6, ax), at(7, ay));
    const size = (Math.max(boxes[i * 16 + 2]!, boxes[i * 16 + 3]!) / DETECT) * square.size * 1.5;
    // 没有大小的框与自己也不重叠，会让合并无法结束
    if (size > 1) raw.push({ x, y, size, rotation: Math.atan2(ly - ry, lx - rx), score });
  });
  return merge(raw);
}
/** 重叠的框按得分加权合并 */
function merge(list: Found[]): Found[] {
  const rest = [...list].sort((a, b) => b.score - a.score), out: Found[] = [];
  while (rest.length) {
    const best = rest[0]!, same = rest.filter((r) => overlap(best, r) > 0.35), total = same.reduce((n, r) => n + r.score, 0), mean = (f: (r: Found) => number) => same.reduce((n, r) => n + f(r) * r.score, 0) / total;
    out.push({ x: mean((r) => r.x), y: mean((r) => r.y), size: mean((r) => r.size), rotation: Math.atan2(mean((r) => Math.sin(r.rotation)), mean((r) => Math.cos(r.rotation))), score: best.score });
    for (const r of same) rest.splice(rest.indexOf(r), 1);
  }
  return out;
}
/** 由上一帧或上一轮的关键点推出取样框 */
export function regionOf(face: Face, width: number, height: number): Region {
  const p = (i: number) => [face.points[i * 2]! * width, face.points[i * 2 + 1]! * height] as const, [ax, ay] = p(FACE_PARTS.leftEye[0]), [bx, by] = p(FACE_PARTS.rightEye[0]), rotation = Math.atan2(by - ay, bx - ax), c = Math.cos(rotation), s = Math.sin(rotation);
  let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
  for (let i = 0; i < FACE_POINT_COUNT; i++) { const [x, y] = p(i), u = x * c + y * s, v = -x * s + y * c; l = Math.min(l, u); r = Math.max(r, u); t = Math.min(t, v); b = Math.max(b, v); }
  const u = (l + r) / 2, v = (t + b) / 2;
  return { x: u * c - v * s, y: u * s + v * c, size: Math.max(r - l, b - t) * 1.5, rotation };
}

/** 覆盖整幅画面的若干方块；fine 为小块密排，用于找远处的小脸 */
export function squares(width: number, height: number, fine: boolean): Region[] {
  const short = Math.min(width, height), long = Math.max(width, height), out: Region[] = [];
  const lay = (size: number, overlap_: number) => {
    const nx = Math.max(1, Math.ceil((width - size) / (size * (1 - overlap_)) + 1 - 1e-6)), ny = Math.max(1, Math.ceil((height - size) / (size * (1 - overlap_)) + 1 - 1e-6));
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out.push({ x: nx === 1 ? width / 2 : size / 2 + (i * (width - size)) / (nx - 1), y: ny === 1 ? height / 2 : size / 2 + (j * (height - size)) / (ny - 1), size, rotation: 0 });
  };
  if (fine) lay(short * 0.42, 0.3);
  else { out.push({ x: width / 2, y: height / 2, size: long, rotation: 0 }); if (long > short * 1.15) lay(short, 0.25); }
  return out;
}

const PRESENT = 0.5;
async function meshAt(models: FaceModels, picture: Picture, region: Region): Promise<Face | null> {
  const { points, presence } = await models.mesh(picture.crop(region, MESH, 1, 0)), confidence = sigmoid(presence);
  if (confidence < PRESENT) return null;
  const c = Math.cos(region.rotation), s = Math.sin(region.rotation), k = region.size / MESH;
  return faceFromMesh(Array.from({ length: points.length / 3 }, (_, i) => { const u = (points[i * 3]! - MESH / 2) * k, v = (points[i * 3 + 1]! - MESH / 2) * k; return { x: (region.x + u * c - v * s) / picture.width, y: (region.y + u * s + v * c) / picture.height }; }), confidence);
}
/** 检测框只是大致位置：按第一轮关键点重新取样再求一次才准。第二轮不再像脸的是误认，不采用 */
async function fit(models: FaceModels, picture: Picture, at: Region): Promise<{ face: Face; trust: number } | null> {
  const rough = await meshAt(models, picture, at), face = rough && (await meshAt(models, picture, regionOf(rough, picture.width, picture.height)));
  return face && { face, trust: rough.confidence * face.confidence };
}
/**
 * 某方向是否明显比倒过来更像脸。网格模型对倒着的模糊正脸也会给高分，分不出方向；检测模型的得分才分得出。
 * 正脸远比倒脸常见，接近时按正脸处理。
 */
async function isTurned(models: FaceModels, picture: Picture, at: Region): Promise<boolean> {
  const best = async (rotation: number) => (await models.detect(picture.crop({ ...at, rotation }, DETECT, 2, -1))).scores.reduce((m, v) => Math.max(m, v), -Infinity);
  return await best(at.rotation) > await best(at.rotation + Math.PI) + 0.5;
}
/**
 * 找出画面中的人脸并给出关键点，从大到小。
 * known 为相邻帧的人脸：直接在原处细化，比重新检测更快更稳；search 为 true 时仍会全图检测，发现新出现的人脸。
 */
export async function findFaces(models: FaceModels, picture: Picture, known: readonly Face[] = [], search = true): Promise<Face[]> {
  const { width, height } = picture, found: { face: Face; region: Region }[] = [];
  const add = (face: Face | null) => {
    if (!face) return;
    const region = regionOf(face, width, height), same = found.findIndex((f) => overlap(f.region, region) > 0.45);
    if (same < 0) found.push({ face, region }); else if (found[same]!.face.confidence < face.confidence) found[same] = { face, region };
  };
  for (const k of known) add(await meshAt(models, picture, regionOf(k, width, height)));
  if (search || !found.length) for (const fine of [false, true]) {
    const candidates: Found[] = [];
    for (const square of squares(width, height, fine)) {
      const { boxes, scores } = await models.detect(picture.crop(square, DETECT, 2, -1));
      candidates.push(...decode(boxes, scores, square, 0.5));
    }
    for (const c of merge(candidates).slice(0, MAX_FACES * 2)) {
      if (found.some((f) => overlap(f.region, c) > 0.45)) continue;
      const upright = await fit(models, picture, c);
      if (upright && upright.trust >= 0.9) { add(upright.face); continue; }
      // 头朝下的脸有时会被当成正的：把握不足时倒过来再看一次
      const turned = await fit(models, picture, { ...c, rotation: c.rotation + Math.PI });
      add(turned && turned.trust > (upright?.trust ?? 0) && await isTurned(models, picture, regionOf(turned.face, width, height)) ? turned.face : upright?.face ?? null);
    }
    if (found.length) break;
  }
  return found.sort((a, b) => b.region.size - a.region.size).slice(0, MAX_FACES).map((f) => f.face);
}

/** 与上一帧衔接：静止时强力去抖，动作越大越直接；新出现与刚消失的人脸淡入淡出 */
export function steady(now: readonly Face[], before: readonly Face[] | null): Face[] {
  if (!before) return [...now];
  const middle = (f: Face) => { let x = 0, y = 0, l = 1, r = 0; for (let i = 0; i < 36; i++) { const px = f.points[i * 2]!, py = f.points[i * 2 + 1]!; x += px / 36; y += py / 36; l = Math.min(l, px); r = Math.max(r, px); } return { x, y, width: Math.max(1e-4, r - l) }; };
  const left = new Set(before), out = now.map((f): Face => {
    const m = middle(f), old = [...left].map((face) => ({ face, at: middle(face) })).filter((o) => Math.hypot(o.at.x - m.x, o.at.y - m.y) < m.width * 0.6).sort((a, b) => Math.hypot(a.at.x - m.x, a.at.y - m.y) - Math.hypot(b.at.x - m.x, b.at.y - m.y))[0];
    if (!old) return { ...f, confidence: Math.min(f.confidence, 0.55) };
    left.delete(old.face);
    const points = new Float32Array(f.points.length), whole = Math.hypot(old.at.x - m.x, old.at.y - m.y) / m.width;
    for (let i = 0; i < points.length; i += 2) {
      const dx = f.points[i]! - old.face.points[i]!, dy = f.points[i + 1]! - old.face.points[i + 1]!, k = Math.min(1, Math.max(0.25, Math.max(whole, Math.hypot(dx, dy) / m.width) / 0.02));
      points[i] = old.face.points[i]! + dx * k; points[i + 1] = old.face.points[i + 1]! + dy * k;
    }
    return { points, confidence: Math.min(f.confidence, old.face.confidence + 0.15) };
  });
  for (const f of left) if (f.confidence > 0.45) out.push({ points: f.points, confidence: f.confidence * 0.65 });
  return out.slice(0, MAX_FACES);
}
