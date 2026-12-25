import { expect, it } from 'vitest';
import { paletteOf } from '@/ai/live/palette.ts';

const image = (width: number, height: number, at: (x: number, y: number) => readonly [number, number, number]) => { const data = new Uint8ClampedArray(width * height * 4); for (let i = 0; i < width * height; i++) data.set([...at(i % width, Math.floor(i / width)), 255], i * 4); return { data, width, height }; };
const hue = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number], max = Math.max(r, g, b), d = max - Math.min(r, g, b); return ((60 * (max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4)) + 360) % 360; };

it('归纳主色、上下明暗，并给出两种强调色', () => {
  const p = paletteOf([image(30, 30, (_, y) => (y < 10 ? [240, 240, 240] : y < 27 ? [20, 40, 90] : [250, 120, 20]))]);
  expect(p.main[0]).toMatchObject({ color: '#14285a', share: 0.57 });
  expect(p.brightness.top).toBeGreaterThan(0.9);
  expect(p.brightness.middle).toBeLessThan(0.2);
  // 画面里最鲜明的是橙色；整体偏蓝，反差色也落在橙黄一侧
  expect(Math.abs(hue(p.accent!.scene) - 30)).toBeLessThan(15);
  expect(p.accent!.contrast).toMatch(/^#[0-9a-f]{6}$/);
});
it('黑白画面不硬给强调色', () => { expect(paletteOf([image(8, 8, (x) => [x * 20, x * 20, x * 20])]).accent).toBeNull(); });
