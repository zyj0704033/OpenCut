import type { Curves, CurvePoint } from '@opencut/core';

export interface Lut { kind: '1d' | '3d'; size: number; min: [number, number, number]; max: [number, number, number]; /** RGBA，红色变化最快 */ pixels: Float32Array }

/** 一维表超过此长度时重新取样：再细也看不出差别，且受显卡纹理尺寸限制 */
const LONGEST_1D = 4096;
/** 解析 .cube（Adobe / Resolve 通用格式，含一维、三维与自定义输入范围）；不能用时给出可直接展示的原因 */
export function readCube(text: string): { lut: Lut } | { error: string } {
  let kind: Lut['kind'] | null = null, size = 0, n = 0;
  const min: Lut['min'] = [0, 0, 0], max: Lut['max'] = [1, 1, 1], values: number[] = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    n++;
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/), numbers = parts.slice(1).map(Number);
    if (/^[-+.\d]/.test(line)) {
      for (let i = 0; i < 3; i++) { const v = Number(parts[i]); if (!Number.isFinite(v)) return { error: `第 ${n} 行应为三个数字` }; values.push(v); }
    } else if (parts[0] === 'LUT_3D_SIZE') {
      if (kind === '1d') return { error: '同时含一维和三维表，暂不支持' };
      kind = '3d'; size = numbers[0]!;
    } else if (parts[0] === 'LUT_1D_SIZE') {
      if (kind === '3d') return { error: '同时含一维和三维表，暂不支持' };
      kind = '1d'; size = numbers[0]!;
    } else if (parts[0] === 'DOMAIN_MIN' && numbers.length >= 3) for (let i = 0; i < 3; i++) min[i] = numbers[i]!;
    else if (parts[0] === 'DOMAIN_MAX' && numbers.length >= 3) for (let i = 0; i < 3; i++) max[i] = numbers[i]!;
    else if (/^LUT_[13]D_INPUT_RANGE$/.test(parts[0]!) && numbers.length >= 2) { min.fill(numbers[0]!); max.fill(numbers[1]!); }
  }
  if (!kind) return { error: '缺少 LUT_3D_SIZE 或 LUT_1D_SIZE，不是 .cube 调色文件' };
  if (!Number.isInteger(size) || size < 2) return { error: '表格大小写错了' };
  if (kind === '3d' ? size > 129 : size > 65536) return { error: `表格太大（${size}），最多 ${kind === '3d' ? 129 : 65536}` };
  if (![...min, ...max].every(Number.isFinite) || min.some((v, i) => max[i]! <= v)) return { error: '输入范围写错了' };
  const count = kind === '3d' ? size ** 3 : size, rows = values.length / 3;
  if (rows < count) return { error: `数据不完整：应有 ${count} 行，只有 ${rows} 行` };
  if (kind === '1d' && size > LONGEST_1D) {
    const out = new Float32Array(LONGEST_1D * 4);
    for (let i = 0; i < LONGEST_1D; i++) {
      const x = (i * (size - 1)) / (LONGEST_1D - 1), a = Math.min(size - 2, Math.floor(x)), f = x - a;
      for (let c = 0; c < 3; c++) out[i * 4 + c] = values[a * 3 + c]! * (1 - f) + values[a * 3 + 3 + c]! * f;
      out[i * 4 + 3] = 1;
    }
    return { lut: { kind, size: LONGEST_1D, min, max, pixels: out } };
  }
  const pixels = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) { for (let c = 0; c < 3; c++) pixels[i * 4 + c] = values[i * 3 + c]!; pixels[i * 4 + 3] = 1; }
  return { lut: { kind, size, min, max, pixels } };
}
export function parseCube(text: string): Lut | null { const r = readCube(text); return 'lut' in r ? r.lut : null; }

/** 单调三次插值：经过全部控制点，且不会在点间过冲 */
export function sampleCurve(points: readonly CurvePoint[], x: number): number {
  const n = points.length, first = points[0]!, last = points[n - 1]!;
  if (x <= first.x) return first.y;
  if (x >= last.x) return last.y;
  let i = 0;
  while (i < n - 2 && points[i + 1]!.x <= x) i++;
  const slope = (k: number) => { const a = points[k]!, b = points[k + 1]!; return (b.y - a.y) / Math.max(1e-6, b.x - a.x); };
  const tangent = (k: number) => {
    if (k === 0) return slope(0);
    if (k === n - 1) return slope(n - 2);
    const a = slope(k - 1), b = slope(k);
    if (a * b <= 0) return 0;
    const h0 = points[k]!.x - points[k - 1]!.x, h1 = points[k + 1]!.x - points[k]!.x, w0 = 2 * h1 + h0, w1 = h1 + 2 * h0;
    return (w0 + w1) / (w0 / a + w1 / b);
  };
  const a = points[i]!, b = points[i + 1]!, h = Math.max(1e-6, b.x - a.x), t = (x - a.x) / h, t2 = t * t, t3 = t2 * t;
  const limit = 3 * Math.abs(slope(i)), clamp = (m: number) => Math.sign(m) * Math.min(Math.abs(m), limit);
  const y = (2 * t3 - 3 * t2 + 1) * a.y + (t3 - 2 * t2 + t) * h * clamp(tangent(i)) + (-2 * t3 + 3 * t2) * b.y + (t3 - t2) * h * clamp(tangent(i + 1));
  return Math.min(1, Math.max(0, y));
}
/** 亮度曲线先作用，再过各通道曲线，合并成一张 256×1 的查找表 */
export function bakeCurves(curves: Curves): Float32Array {
  const out = new Float32Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    const l = sampleCurve(curves.luma, i / 255);
    out[i * 4] = sampleCurve(curves.red, l); out[i * 4 + 1] = sampleCurve(curves.green, l); out[i * 4 + 2] = sampleCurve(curves.blue, l); out[i * 4 + 3] = 1;
  }
  return out;
}
