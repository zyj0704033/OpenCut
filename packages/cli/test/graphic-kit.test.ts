import { describe, expect, it } from 'vitest';
import { bands, scale, ticks } from '../graphic-kit/kit/chart.ts';
import { contrast, inkOn, mix } from '../graphic-kit/kit/color.ts';
import { bounds, overlap, place } from '../graphic-kit/kit/place.ts';
import { smoothTrack, trackAt } from '../graphic-kit/kit/track.ts';

describe('动效辅助代码', () => {
  it('刻度取整齐的数，盖住最大值', () => {
    expect(ticks(0, 137, 4)).toEqual([0, 50, 100, 150]);
    expect(ticks(0, 1, 5)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    const { w, x } = bands(3, 100, 0.5); expect(x(2) + w).toBeCloseTo(100);
    expect(scale([0, 10], [100, 0])(5)).toBe(50); expect(scale([3, 3], [0, 1])(3)).toBe(0);
  });
  it('颜色：对比度与深浅字', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21); expect(inkOn('#ffd400')).toBe('#14110f'); expect(inkOn('#1a2b6b')).toBe('#ffffff'); expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
  });
  it('找位置：不压住目标，让开要避开的地方，不出安全区', () => {
    const within = { x: 100, y: 80, w: 1720, h: 800 }, around = { x: 300, y: 300, w: 200, h: 200 }, size = { w: 500, h: 200 };
    const free = place(size, { around, within, gap: 40 });
    expect(free.side).toBe('right'); expect(overlap(free, around)).toBe(0);
    const face = { x: 520, y: 200, w: 700, h: 500 }, away = place(size, { around, within, gap: 40, avoid: [face] });
    expect(away.side).not.toBe('right'); expect(away.x).toBeGreaterThanOrEqual(within.x); expect(away.y + away.h).toBeLessThanOrEqual(within.y + within.h);
    expect(bounds([{ x: 1, y: 5 }, { x: 4, y: 2 }], 1)).toEqual({ x: 0, y: 1, w: 5, h: 5 });
  });
  it('轨迹：经过每个点，两端停住，抹平抖动但不拖后', () => {
    const line = Array.from({ length: 11 }, (_, i) => ({ ms: i * 100, x: 0.2 + i * 0.05, y: 0.5 + (i % 2 ? 0.01 : -0.01), w: 0.1, h: 0.2 })), canvas = { w: 1000, h: 1000 };
    expect(trackAt(line, 300, canvas).x).toBeCloseTo(350); expect(trackAt(line, -50, canvas).x).toBeCloseTo(200); expect(trackAt(line, 5000, canvas).x).toBeCloseTo(700);
    const smooth = smoothTrack(line); expect(smooth[5]!.x).toBeCloseTo(0.45); expect(Math.abs(smooth[5]!.y - 0.5)).toBeLessThan(0.004);
    expect(trackAt([], 0, canvas)).toEqual({ x: 500, y: 500, w: 0, h: 0 });
  });
});
