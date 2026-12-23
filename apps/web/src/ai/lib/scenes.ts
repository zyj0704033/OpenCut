/** 一帧的小图特征：亮度与颜色直方图 + 4×4 分块均值 */
export interface FrameFeature { timeMs: number; histogram: Float32Array; blocks: Float32Array }

/** pixels 为 RGBA，任意小尺寸 */
export function frameFeature(timeMs: number, pixels: Uint8ClampedArray, width: number, height: number): FrameFeature {
  const histogram = new Float32Array(16 * 3), blocks = new Float32Array(16 * 3), counts = new Float32Array(16), n = width * height;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4, r = pixels[i]!, g = pixels[i + 1]!, b = pixels[i + 2]!;
    const luma = 0.299 * r + 0.587 * g + 0.114 * b, cb = 128 + (b - luma) * 0.564, cr = 128 + (r - luma) * 0.713;
    histogram[Math.min(15, luma >> 4)]! += 1 / n; histogram[16 + Math.max(0, Math.min(15, cb >> 4))]! += 1 / n; histogram[32 + Math.max(0, Math.min(15, cr >> 4))]! += 1 / n;
    const k = Math.min(3, Math.floor((y * 4) / height)) * 4 + Math.min(3, Math.floor((x * 4) / width));
    blocks[k * 3]! += r; blocks[k * 3 + 1]! += g; blocks[k * 3 + 2]! += b; counts[k]!++;
  }
  for (let k = 0; k < 16; k++) for (let c = 0; c < 3; c++) blocks[k * 3 + c]! /= (counts[k] || 1) * 255;
  return { timeMs, histogram, blocks };
}
/** 两帧差异 0..1：直方图对运动不敏感，分块均值能分辨色调相近的不同画面 */
export function featureDistance(a: FrameFeature, b: FrameFeature): number {
  let h = 0, m = 0;
  for (let i = 0; i < 48; i++) { h += Math.abs(a.histogram[i]! - b.histogram[i]!); m += Math.abs(a.blocks[i]! - b.blocks[i]!); }
  return 0.6 * (h / 6) + 0.4 * Math.min(1, (m / 48) * 2.5);
}

export interface CutCandidate { index: number; score: number }
/** 在等间隔采样中找突变：既要绝对差异够大，又要明显高于前后的平均变化（快速运镜时四处都在变） */
export function findCuts(features: readonly FrameFeature[], sensitivity = 0.5): CutCandidate[] {
  const d = features.slice(1).map((f, i) => featureDistance(features[i]!, f));
  const absolute = 0.3 - sensitivity * 0.2, ratio = 4 - sensitivity * 2;
  return d.flatMap((score, i) => {
    if (score < absolute || score < (d[i - 1] ?? 0) || score <= (d[i + 1] ?? 0)) return [];
    const around = [d[i - 3], d[i - 2], d[i - 1], d[i + 1], d[i + 2], d[i + 3]].filter((v): v is number => v !== undefined).sort((a, b) => a - b);
    const median = around.length ? around[Math.floor(around.length / 2)]! : 0;
    // 闪白、闪光：前后画面其实相同，不是切换镜头
    const before = features[i]!, after = features[i + 2] ?? features[i + 1]!;
    if (features[i + 2] && featureDistance(before, after) < score * 0.4) return [];
    const back = features[i - 1];
    if (back && featureDistance(back, features[i + 1]!) < score * 0.4) return [];
    return score > median * ratio ? [{ index: i + 1, score }] : [];
  });
}
