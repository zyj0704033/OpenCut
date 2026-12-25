export type Rgb = readonly [number, number, number];
const hex = (c: Rgb): string => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')}`;
const luma = ([r, g, b]: Rgb): number => (0.299 * r + 0.587 * g + 0.114 * b) / 255;
function toHsl([r, g, b]: Rgb): [number, number, number] {
  const [x, y, z] = [r / 255, g / 255, b / 255], max = Math.max(x, y, z), min = Math.min(x, y, z), d = max - min, l = (max + min) / 2;
  if (!d) return [0, 0, l];
  return [60 * (max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4), d / (1 - Math.abs(2 * l - 1)), l];
}
function fromHsl(h: number, s: number, l: number): Rgb {
  const f = (n: number) => { const k = (n + h / 30) % 12; return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))); };
  return [f(0), f(8), f(4)];
}

export interface Palette {
  /** 画面里的主要颜色及所占比例，从多到少 */
  main: { color: string; share: number }[];
  /** 上、中、下三段的明暗，0 黑 1 白，据此决定文字用深色还是浅色 */
  brightness: { top: number; middle: number; bottom: number };
  /** 可用作强调色：scene 取自画面里最鲜明的颜色，contrast 与画面整体反差最大。画面没有明显色彩时为 null */
  accent: { scene: string; contrast: string } | null;
}
/** 从一帧或几帧缩小的画面（RGBA）里归纳配色 */
export function paletteOf(images: readonly { data: Uint8ClampedArray; width: number; height: number }[]): Palette {
  const bins = new Map<number, { n: number; sum: [number, number, number] }>(), hues = new Float64Array(24), vivid = new Float64Array(24), zones = [0, 0, 0], counts = [0, 0, 0];
  let total = 0, colored = 0;
  for (const { data, width, height } of images) for (let i = 0; i < width * height; i++) {
    const c: Rgb = [data[i * 4]!, data[i * 4 + 1]!, data[i * 4 + 2]!], key = ((c[0] >> 5) << 6) | ((c[1] >> 5) << 3) | (c[2] >> 5), bin = bins.get(key) ?? { n: 0, sum: [0, 0, 0] };
    bin.n++; for (let k = 0; k < 3; k++) bin.sum[k]! += c[k]!;
    bins.set(key, bin);
    const zone = Math.min(2, Math.floor((Math.floor(i / width) / height) * 3)), [h, s, l] = toHsl(c), strength = s * (1 - Math.abs(2 * l - 1));
    zones[zone]! += luma(c); counts[zone]!++; total++;
    // 灰暗的像素谈不上色相
    if (strength > 0.12) { const b = Math.floor(h / 15) % 24; hues[b]! += strength; vivid[b]! += strength ** 3; colored++; }
  }
  const mean = (b: { n: number; sum: number[] }): Rgb => [b.sum[0]! / b.n, b.sum[1]! / b.n, b.sum[2]! / b.n], picked: { c: Rgb; n: number }[] = [];
  for (const b of [...bins.values()].sort((x, y) => y.n - x.n)) {
    const c = mean(b), near = picked.find((p) => Math.hypot(p.c[0] - c[0], p.c[1] - c[1], p.c[2] - c[2]) < 60);
    if (near) near.n += b.n; else if (picked.length < 5) picked.push({ c, n: b.n });
  }
  const round = (v: number) => Math.round(v * 100) / 100, zone = (i: number) => round(zones[i]! / Math.max(1, counts[i]!));
  const peak = (a: Float64Array) => { let best = 0; for (let i = 1; i < 24; i++) if (a[i]! > a[best]!) best = i; return best * 15 + 7.5; };
  const dark = (zones[0]! + zones[1]! + zones[2]!) / Math.max(1, total) < 0.55, light = dark ? 0.6 : 0.42;
  return {
    main: picked.sort((a, b) => b.n - a.n).map((p) => ({ color: hex(p.c), share: round(p.n / Math.max(1, total)) })),
    brightness: { top: zone(0), middle: zone(1), bottom: zone(2) },
    accent: colored / Math.max(1, total) < 0.04 ? null : { scene: hex(fromHsl(peak(vivid), 0.85, light)), contrast: hex(fromHsl((peak(hues) + 180) % 360, 0.9, light)) },
  };
}
