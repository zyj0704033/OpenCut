/** 单通道浮点图，0..255 */
export interface Gray { data: Float32Array; width: number; height: number }
export interface Pixels { data: Uint8ClampedArray | Uint8Array; width: number; height: number }

export const createGray = (width: number, height: number): Gray => ({ data: new Float32Array(width * height), width, height });
export function toGray({ data, width, height }: Pixels): Gray {
  const out = createGray(width, height), g = out.data;
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = data[j]! * 0.299 + data[j + 1]! * 0.587 + data[j + 2]! * 0.114;
  return out;
}
/** 先做 [1 2 1] 平滑再隔点取样，避免高频混叠成假运动 */
export function halve(s: Gray): Gray {
  const w = s.width, h = s.height, W = w >> 1, H = h >> 1, out = createGray(W, H), a = s.data, o = out.data;
  for (let y = 0; y < H; y++) {
    const r = y * 2, up = Math.max(0, r - 1) * w, mid = r * w, down = Math.min(h - 1, r + 1) * w, down2 = Math.min(h - 1, r + 2) * w;
    for (let x = 0; x < W; x++) {
      const c = x * 2, l = Math.max(0, c - 1), n = c + 1, n2 = Math.min(w - 1, c + 2);
      // 4×4 二项式核，中心落在两像素之间，各层坐标严格为 2 倍关系
      const row = (k: number) => a[k + l]! + 3 * a[k + c]! + 3 * a[k + n]! + a[k + n2]!;
      o[y * W + x] = (row(up) + 3 * row(mid) + 3 * row(down) + row(down2)) / 64;
    }
  }
  return out;
}
/** 各层像素中心满足 p(下一层) = (p + 0.5) / 2 - 0.5 */
export function pyramid(base: Gray, levels: number): Gray[] {
  const out = [base];
  while (out.length < levels && Math.min(out.at(-1)!.width, out.at(-1)!.height) >= 24) out.push(halve(out.at(-1)!));
  return out;
}
/** 双线性取样，越界取边缘 */
export function sample({ data, width, height }: Gray, x: number, y: number): number {
  x = x < 0 ? 0 : x > width - 1.001 ? width - 1.001 : x; y = y < 0 ? 0 : y > height - 1.001 ? height - 1.001 : y;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * width + x0;
  return (data[i]! * (1 - fx) + data[i + 1]! * fx) * (1 - fy) + (data[i + width]! * (1 - fx) + data[i + width + 1]! * fx) * fy;
}
/** 取左上角在 (x, y) 的 side×side 小块。整块的插值权重相同，比逐点取样快得多 */
export function grab(img: Gray, x: number, y: number, side: number, out: Float32Array): void {
  const { data, width } = img, x0 = Math.floor(x), y0 = Math.floor(y);
  if (x0 < 0 || y0 < 0 || x0 + side >= width || y0 + side >= img.height) { for (let j = 0, i = 0; j < side; j++) for (let k = 0; k < side; k++) out[i++] = sample(img, x + k, y + j); return; }
  const fx = x - x0, fy = y - y0, a = (1 - fx) * (1 - fy), b = fx * (1 - fy), c = (1 - fx) * fy, d = fx * fy;
  for (let j = 0, i = 0; j < side; j++) {
    let p = (y0 + j) * width + x0;
    for (let k = 0; k < side; k++, p++) out[i++] = data[p]! * a + data[p + 1]! * b + data[p + width]! * c + data[p + width + 1]! * d;
  }
}
