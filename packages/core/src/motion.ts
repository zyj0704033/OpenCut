import type { FrameShift, Size } from './geometry.ts';
import { rotatePoint } from './geometry.ts';
import type { Asset, Clip, Draft, Motion, MotionKind } from './schema/index.ts';
import { FRAME_TOLERANCE_MS } from './time.ts';

// ---------- 紧凑编码 ----------
// 每个通道量化为整数后存相邻采样之差，再按变长整数写成 base64。累计量不会产生漂移误差。

/** 相邻两帧之间画面内容的移动：绕画面中心放大 scale、顺时针旋转 rotation 度，并平移 x、y（占画面宽、高的比例） */
export interface CameraStep { x: number; y: number; rotation: number; scale: number }
/** 目标在素材画面中的位置：中心 x/y 与宽高为 0..1，rotation 为顺时针角度 */
export interface ObjectSample { x: number; y: number; width: number; height: number; rotation: number }

/** 各通道的最小刻度 */
const QUANTA: Record<MotionKind, readonly number[]> = {
  camera: [1 / 50_000, 1 / 50_000, 0.001, 1 / 50_000],
  object: [1 / 20_000, 1 / 20_000, 1 / 20_000, 1 / 20_000, 0.02],
};
const DIGITS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function toBase64(bytes: readonly number[]): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += DIGITS[n >> 18]! + DIGITS[(n >> 12) & 63]! + (i + 1 < bytes.length ? DIGITS[(n >> 6) & 63]! : '=') + (i + 2 < bytes.length ? DIGITS[n & 63]! : '=');
  }
  return out;
}
function fromBase64(text: string): number[] {
  const out: number[] = [];
  let bits = 0, held = 0;
  for (const c of text) {
    if (c === '=') break;
    const v = DIGITS.indexOf(c);
    if (v < 0) return [];
    bits = ((bits << 6) | v) & 0xffff; held += 6;
    if (held >= 8) { held -= 8; out.push((bits >> held) & 255); }
  }
  return out;
}

function encode(kind: MotionKind, rows: readonly (readonly number[])[]): string {
  const quanta = QUANTA[kind], last = quanta.map(() => 0), bytes: number[] = [];
  for (const row of rows) quanta.forEach((q, c) => {
    const value = Math.round((Number.isFinite(row[c]) ? row[c]! : 0) / q), delta = value - last[c]!;
    last[c] = value;
    // 正负交替编码后每 7 位一个字节
    let n = delta >= 0 ? delta * 2 : -delta * 2 - 1;
    while (n >= 128) { bytes.push((n % 128) + 128); n = Math.floor(n / 128); }
    bytes.push(n);
  });
  return toBase64(bytes);
}

type Payload = Pick<Motion, 'startMs' | 'stepMs' | 'count' | 'data' | 'cutsMs'>;
/** 镜头运动。steps[0] 一般为零，steps[i] 是第 i-1 帧到第 i 帧画面内容的移动；切换镜头处填零并写入 cutsMs */
export function encodeCamera(steps: readonly CameraStep[], timing: { startMs: number; stepMs: number; cutsMs?: readonly number[] }): Payload {
  const sum = [0, 0, 0, 0];
  const rows = steps.map((s) => { sum[0]! += s.x; sum[1]! += s.y; sum[2]! += s.rotation; sum[3]! += Math.log(Math.max(1e-3, s.scale)); return [...sum]; });
  return { startMs: timing.startMs, stepMs: timing.stepMs, count: rows.length, data: encode('camera', rows), cutsMs: [...(timing.cutsMs ?? [])] };
}
/** 目标轨迹，每个采样对应一帧 */
export function encodeObject(samples: readonly ObjectSample[], timing: { startMs: number; stepMs: number }): Payload {
  // 角度取最近的等价值，跨过 ±180° 时不突跳
  let previous = 0;
  const rows = samples.map((s) => { previous += ((((s.rotation - previous) % 360) + 540) % 360) - 180; return [s.x, s.y, s.width, s.height, previous]; });
  return { startMs: timing.startMs, stepMs: timing.stepMs, count: rows.length, data: encode('object', rows), cutsMs: [] };
}

const decoded = new WeakMap<object, Float64Array[]>();
/** 解出各通道；数据损坏时返回 null。camera 为累计量，第 4 通道是放大倍数的对数 */
export function decodeMotion(motion: Pick<Motion, 'kind' | 'count' | 'data'>): Float64Array[] | null {
  const hit = decoded.get(motion);
  if (hit) return hit;
  const quanta = QUANTA[motion.kind], bytes = fromBase64(motion.data), out = quanta.map(() => new Float64Array(motion.count)), last = quanta.map(() => 0);
  let at = 0;
  for (let i = 0; i < motion.count; i++) for (let c = 0; c < quanta.length; c++) {
    let n = 0, unit = 1, byte = 128;
    while (byte >= 128) { byte = bytes[at++] ?? -1; if (byte < 0) return null; n += (byte % 128) * unit; unit *= 128; }
    last[c]! += n % 2 ? -(n + 1) / 2 : n / 2;
    out[c]![i] = last[c]! * quanta[c]!;
  }
  if (at !== bytes.length) return null;
  // 草稿中的对象是冻结的，内容不会再变
  if (Object.isFrozen(motion)) decoded.set(motion, out);
  return out;
}

// ---------- 取样 ----------

export const motionEnd = (m: Pick<Motion, 'startMs' | 'stepMs' | 'count'>): number => m.startMs + m.stepMs * m.count;
/** 与取素材帧同一规则：取正在显示的那一帧，不在帧间插值，否则修正会与画面错开。范围外取首尾 */
export const motionIndex = (m: Pick<Motion, 'startMs' | 'stepMs' | 'count'>, sourceMs: number): number =>
  Math.min(m.count - 1, Math.max(0, Math.floor((sourceMs + FRAME_TOLERANCE_MS - m.startMs) / m.stepMs)));

export function objectAt(motion: Motion, sourceMs: number): ObjectSample | null {
  const c = motion.kind === 'object' ? decodeMotion(motion) : null;
  if (!c) return null;
  const i = motionIndex(motion, sourceMs);
  return { x: c[0]![i]!, y: c[1]![i]!, width: c[2]![i]!, height: c[3]![i]!, rotation: c[4]![i]! };
}

/** 片段取用的素材区间；定格为该帧 */
function sourceSpanOf(clip: Clip): [number, number] | null {
  if (clip.type !== 'video') return null;
  if (clip.freezeMs !== null) return [clip.freezeMs, clip.freezeMs + 1];
  return [clip.source.startMs, clip.source.startMs + clip.source.durationMs];
}
/** 片段画面与某份运动数据重叠的素材时长（毫秒） */
export function motionOverlap(clip: Clip, motion: Motion): number {
  const span = sourceSpanOf(clip);
  if (!span || !('assetId' in clip) || clip.assetId !== motion.assetId) return 0;
  return Math.max(0, Math.min(span[1], motionEnd(motion)) - Math.max(span[0], motion.startMs));
}

// ---------- 防抖 ----------

/** 该片段使用的镜头数据：同一素材可分段分析，取重叠最多的一份 */
export function cameraMotionOf(draft: Draft, clip: Clip): Motion | null {
  let best: Motion | null = null, most = 0;
  for (const id in draft.motions) {
    const m = draft.motions[id]!, overlap = m.kind === 'camera' ? motionOverlap(clip, m) : 0;
    if (overlap > most) { best = m; most = overlap; }
  }
  return best;
}
/** 片段画面有多少已完成镜头分析，0..1。小于 1 时界面应提示重新分析，其余部分沿用首尾帧的修正 */
export function stabilizeCoverage(draft: Draft, clip: Clip): number {
  const motion = cameraMotionOf(draft, clip), span = sourceSpanOf(clip);
  // 首尾各容忍一帧：最后一帧之后没有下一帧可比较
  return motion && span ? Math.min(1, (motionOverlap(clip, motion) + motion.stepMs * 2) / (span[1] - span[0])) : 0;
}

/** strength 对应的平滑时长（高斯标准差）与允许的最大放大倍数 */
export const stabilizeTuning = (strength: number): { sigmaMs: number; maxZoom: number } => ({ sigmaMs: 120 + 1380 * strength ** 1.5, maxZoom: 1.1 + 0.3 * strength });

/** 手抖、步伐造成的快速晃动在这一时长内即可滤除 */
const QUICK_MS = 160;
interface Solved { shifts: FrameShift[]; zoom: number }
const solutions = new WeakMap<object, Map<string, Solved>>();

/** 在 [from, to) 内做高斯平滑。端点外作中心对称延伸，匀速平移的镜头不会在首尾被拉偏 */
function smooth(values: Float64Array, sigma: number, from: number, to: number, out: Float64Array): void {
  const n = to - from, radius = Math.min(n - 1, Math.ceil(sigma * 3)), weights = Array.from({ length: radius + 1 }, (_, i) => Math.exp(-(i * i) / (2 * sigma * sigma)));
  const at = (i: number) => (i < 0 ? 2 * values[from]! - values[from - i]! : i >= n ? 2 * values[to - 1]! - values[from + 2 * (n - 1) - i]! : values[from + i]!);
  for (let i = 0; i < n; i++) {
    let sum = values[from + i]!, total = 1;
    for (let k = 1; k <= radius; k++) { sum += weights[k]! * (at(i - k) + at(i + k)); total += 2 * weights[k]!; }
    out[from + i] = sum / total;
  }
}
/** 修正后仍铺满画面所需的放大倍数 */
function coverZoom(shift: FrameShift, size: Size): number {
  let u = 1;
  const t = rotatePoint({ x: shift.x * size.width, y: shift.y * size.height }, -shift.rotation);
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
    const c = rotatePoint({ x: (sx * size.width) / 2, y: (sy * size.height) / 2 }, -shift.rotation);
    for (const [a, b, half] of [[c.x, t.x, size.width / 2], [c.y, t.y, size.height / 2]] as const) if (Math.abs(a) > 1e-9) u = Math.min(u, a > 0 ? (half * shift.scale + b) / a : (half * shift.scale - b) / -a);
  }
  return u > 1e-3 ? 1 / u : Infinity;
}

/**
 * 逐帧的修正上限起伏不定，直接用会引入新的抖动。先取邻域最小值，再在同样范围内平均：
 * 结果平缓变化，且处处不超过原上限。不跨越画面切换。
 */
function easeLimit(limit: Float64Array, edges: readonly number[], radius: number): Float64Array {
  const out = new Float64Array(limit.length), low = new Float64Array(limit.length);
  for (let e = 1; e < edges.length; e++) {
    const from = edges[e - 1]!, to = edges[e]!;
    for (let i = from; i < to; i++) { let m = Infinity; for (let k = Math.max(from, i - radius); k <= Math.min(to - 1, i + radius); k++) m = Math.min(m, limit[k]!); low[i] = m; }
    for (let i = from; i < to; i++) {
      let sum = 0, total = 0;
      for (let k = Math.max(from, i - radius); k <= Math.min(to - 1, i + radius); k++) { const w = 1 + Math.cos((Math.PI * (k - i)) / (radius + 1)); sum += low[k]! * w; total += w; }
      out[i] = sum / total;
    }
  }
  return out;
}

function solve(motion: Motion, strength: number, size: Size): Solved | null {
  const key = `${strength}|${(size.width / size.height).toFixed(4)}`, cache = solutions.get(motion);
  const hit = cache?.get(key);
  if (hit) return hit;
  const path = decodeMotion(motion);
  if (!path) return null;
  const { sigmaMs, maxZoom } = stabilizeTuning(strength), sigma = Math.max(0.5, sigmaMs / motion.stepMs);
  const edges = [0, ...motion.cutsMs.map((ms) => Math.ceil((ms - FRAME_TOLERANCE_MS - motion.startMs) / motion.stepMs)).filter((i) => i > 0 && i < motion.count).sort((a, b) => a - b), motion.count];
  const smoothed = (by: number) => path.map((channel) => { const out = new Float64Array(motion.count); for (let i = 1; i < edges.length; i++) if (edges[i]! > edges[i - 1]!) smooth(channel, by, edges[i - 1]!, edges[i]!, out); return out; });
  const steady = smoothed(sigma), quick = Math.max(0.5, QUICK_MS / motion.stepMs), near = sigma > quick * 1.05 ? smoothed(quick) : steady;
  // 裁切有上限。k 从 0 到 1 先消除快速抖动，从 1 到 2 再压平缓慢漂移：余量不够时先放弃后者；连快速抖动都超出余量时只能减轻
  const scaled = (i: number, k: number): FrameShift => {
    const fast = Math.min(1, k), slow = Math.max(0, k - 1), at = (c: number) => (near[c]![i]! - path[c]![i]!) * fast + (steady[c]![i]! - near[c]![i]!) * slow;
    return { x: at(0), y: at(1), rotation: at(2), scale: Math.exp(at(3)) };
  };
  const limit = Float64Array.from({ length: motion.count }, (_, i) => {
    if (coverZoom(scaled(i, 2), size) <= maxZoom) return 2;
    let lo = 0, hi = 2;
    for (let n = 0; n < 12; n++) { const mid = (lo + hi) / 2; if (coverZoom(scaled(i, mid), size) > maxZoom) hi = mid; else lo = mid; }
    return lo;
  });
  const share = limit.some((k) => k < 2) ? easeLimit(limit, edges, Math.max(3, Math.round(sigma * 1.5))) : limit;
  let zoom = 1;
  const shifts = Array.from({ length: motion.count }, (_, i): FrameShift => {
    const shift = scaled(i, share[i]!);
    zoom = Math.max(zoom, coverZoom(shift, size));
    return shift;
  });
  // 整份数据共用一个放大倍数：画面大小始终不变，分割后两段也一致
  const solved: Solved = { zoom, shifts: shifts.map((s) => ({ x: s.x * zoom, y: s.y * zoom, rotation: s.rotation, scale: s.scale * zoom })) };
  if (Object.isFrozen(motion)) {
    const map = cache ?? new Map<string, Solved>();
    if (map.size >= 4) map.delete(map.keys().next().value!);
    map.set(key, solved);
    solutions.set(motion, map);
  }
  return solved;
}

const sizeOf = (asset: Asset | undefined): Size => ({ width: asset?.width || 16, height: asset?.height || 9 });
/** 片段在某素材时刻的防抖修正；未开启或没有分析数据时为 null */
export function stabilizeAt(draft: Draft, clip: Clip, sourceMs: number): FrameShift | null {
  if (clip.type !== 'video' || !clip.stabilize) return null;
  const motion = cameraMotionOf(draft, clip), solved = motion && solve(motion, clip.stabilize.strength, sizeOf(draft.assets[clip.assetId]));
  return solved ? solved.shifts[motionIndex(motion!, sourceMs)]! : null;
}
/** 防抖造成的画面放大倍数，供界面显示「裁切 x%」；未生效时为 1 */
export function stabilizeZoom(draft: Draft, clip: Clip, strength?: number): number {
  if (clip.type !== 'video') return 1;
  const value = strength ?? clip.stabilize?.strength, motion = cameraMotionOf(draft, clip);
  return value === undefined || !motion ? 1 : solve(motion, value, sizeOf(draft.assets[clip.assetId]))?.zoom ?? 1;
}
