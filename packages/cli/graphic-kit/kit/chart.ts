/** 线性比例：const y = scale([0, max], [bottom, top]) */
export const scale = ([d0, d1]: readonly [number, number], [r0, r1]: readonly [number, number]) => (v: number) => r0 + ((v - d0) / (d1 - d0 || 1)) * (r1 - r0);
/** 整齐的刻度：ticks(0, 137, 4) → 0 50 100 150 */
export function ticks(min: number, max: number, count = 4): number[] {
  const span = max - min || 1, raw = span / count, base = 10 ** Math.floor(Math.log10(raw)), step = ([1, 2, 2.5, 5, 10].find((k) => k * base >= raw) ?? 10) * base, out: number[] = [];
  for (let v = Math.floor(min / step) * step; v < max + step * 0.999; v += step) out.push(Number(v.toFixed(10)));
  return out;
}
/** 把宽度均分成 count 栏，gap 为间隙占栏宽的比例 */
export function bands(count: number, width: number, gap = 0.4): { w: number; x: (i: number) => number } {
  const w = width / (count + (count - 1) * gap); return { w, x: (i) => i * w * (1 + gap) };
}
/** 折线路径 */
export const linePath = (points: readonly { x: number; y: number }[]) => points.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join('');
