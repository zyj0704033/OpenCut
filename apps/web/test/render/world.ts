import type { Pixels } from '@/engine/analysis/lib/image.ts';

/** 可在任意连续坐标取样的虚拟世界，因此能生成运动真值精确到任意小数的画面 */
const hash = (x: number, y: number, s: number) => { let h = (x * 374761393 + y * 668265263 + s * 1442695041) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
function noise(x: number, y: number, s: number): number {
  const i = Math.floor(x), j = Math.floor(y), f = x - i, g = y - j, u = f * f * (3 - 2 * f), v = g * g * (3 - 2 * g);
  return (hash(i, j, s) * (1 - u) + hash(i + 1, j, s) * u) * (1 - v) + (hash(i, j + 1, s) * (1 - u) + hash(i + 1, j + 1, s) * u) * v;
}
export type Rgb = [number, number, number];
export const scenery = (x: number, y: number, seed = 1): Rgb => {
  const a = noise(x / 41, y / 41, seed), b = noise(x / 13, y / 13, seed + 1), c = noise(x / 5, y / 5, seed + 2), v = 30 + 190 * (a * 0.45 + b * 0.35 + c * 0.2);
  return [v * (0.8 + 0.4 * noise(x / 60, y / 60, seed + 3)), v, v * (0.7 + 0.5 * noise(x / 50, y / 50, seed + 4))];
};
export interface View { /** 镜头：画面上的点 = 绕中心旋转缩放后平移，单位为像素与度 */ x: number; y: number; rotation: number; scale: number }
export interface Thing { x: number; y: number; width: number; height: number; rotation?: number; paint(u: number, v: number): Rgb | null }
/** 画一帧：先反推镜头得到世界坐标，再叠上各个物体（坐标为画面像素，不随镜头） */
export function shoot(width: number, height: number, view: View, things: Thing[] = [], options: { seed?: number; noise?: number; gain?: number; background?: (x: number, y: number) => Rgb } = {}): Pixels {
  const data = new Uint8ClampedArray(width * height * 4), r = (view.rotation * Math.PI) / 180, c = Math.cos(r) / view.scale, s = Math.sin(r) / view.scale, { seed = 1, gain = 1, background = (x, y) => scenery(x, y, seed) } = options;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const px = x - (width - 1) / 2 - view.x, py = y - (height - 1) / 2 - view.y;
    let color = background(px * c + py * s + 5000, -px * s + py * c + 5000);
    for (const t of things) {
      const q = ((t.rotation ?? 0) * Math.PI) / 180, dx = x - t.x, dy = y - t.y, u = (dx * Math.cos(q) + dy * Math.sin(q)) / t.width, v = (-dx * Math.sin(q) + dy * Math.cos(q)) / t.height;
      if (Math.abs(u) <= 0.5 && Math.abs(v) <= 0.5) color = t.paint(u, v) ?? color;
    }
    const i = (y * width + x) * 4, n = options.noise ? (hash(x, y, Math.round(view.x * 1e4) + 77) - 0.5) * 2 * options.noise : 0;
    for (let k = 0; k < 3; k++) data[i + k] = color[k]! * gain + n;
    data[i + 3] = 255;
  }
  return { data, width, height };
}
/** 可重复的随机数，-1..1 */
export function random(seed: number): () => number { let i = 0; return () => hash(i++, 7, seed) * 2 - 1; }
