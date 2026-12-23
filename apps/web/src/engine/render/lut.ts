import type { Curves, CurvePoint } from '@opencut/core';

export interface Lut { kind: '1d' | '3d'; size: number; min: [number, number, number]; max: [number, number, number]; /** RGBA，红色变化最快 */ pixels: Float32Array }

/** 解析 .cube（Adobe / Resolve 通用格式，含一维、三维与自定义输入范围）；不是有效文件返回 null */
export function parseCube(text: string): Lut | null {
  let kind: Lut['kind'] = '3d', size = 0;
  const min: Lut['min'] = [0, 0, 0], max: Lut['max'] = [1, 1, 1], values: number[] = [];
  for (const raw of text.split(/\r\n|\r|\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parts = line.split(/\s+/), numbers = parts.slice(1).map(Number);
    if (/^[-+.\d]/.test(line)) {
      for (let i = 0; i < 3; i++) { const v = Number(parts[i]); if (!Number.isFinite(v)) return null; values.push(v); }
    } else if (parts[0] === 'LUT_3D_SIZE') { kind = '3d'; size = numbers[0]!; }
    else if (parts[0] === 'LUT_1D_SIZE') { kind = '1d'; size = numbers[0]!; }
    else if (parts[0] === 'DOMAIN_MIN' && numbers.length >= 3) for (let i = 0; i < 3; i++) min[i] = numbers[i]!;
    else if (parts[0] === 'DOMAIN_MAX' && numbers.length >= 3) for (let i = 0; i < 3; i++) max[i] = numbers[i]!;
    else if (/^LUT_[13]D_INPUT_RANGE$/.test(parts[0]!) && numbers.length >= 2) { min.fill(numbers[0]!); max.fill(numbers[1]!); }
  }
  const count = kind === '3d' ? size ** 3 : size;
  if (!Number.isInteger(size) || size < 2 || (kind === '3d' && size > 129) || size > 65536 || values.length < count * 3) return null;
  if (kind === '1d' && size > 4096) return null;
  const pixels = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) { for (let c = 0; c < 3; c++) pixels[i * 4 + c] = values[i * 3 + c]!; pixels[i * 4 + 3] = 1; }
  return { kind, size, min, max, pixels };
}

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
