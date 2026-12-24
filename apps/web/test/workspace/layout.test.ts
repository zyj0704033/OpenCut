import { describe, expect, it } from 'vitest';
import { LIMITS, layoutFor } from '@/app/layout.ts';

const auto = { leftWidth: null, rightWidth: null, timelineHeight: null };
describe('编辑器布局', () => {
  it('没调过尺寸时随窗口取比例，任何窗口播放器都有足够空间', () => {
    for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080], [2560, 1440], [1100, 640]] as const) {
      const l = layoutFor({ width, height }, auto);
      expect(width - l.left - l.right - 16, `${width}`).toBeGreaterThanOrEqual(LIMITS.player);
      expect(height - 52 - l.timeline, `${height}`).toBeGreaterThanOrEqual(LIMITS.upper);
      expect(l.left).toBeGreaterThanOrEqual(LIMITS.left); expect(l.right).toBeGreaterThanOrEqual(LIMITS.right);
    }
    expect(layoutFor({ width: 1440, height: 900 }, auto)).toEqual({ left: 400, right: 340, timeline: 330 });
  });
  it('调过的尺寸保留；窗口变小时收到放得下为止，变大后恢复', () => {
    const chosen = { leftWidth: 700, rightWidth: 500, timelineHeight: 800 };
    const small = layoutFor({ width: 1280, height: 720 }, chosen);
    expect(small.left + small.right).toBeLessThanOrEqual(1280 - 16 - LIMITS.player); expect(small.timeline).toBe(720 - 52 - LIMITS.upper);
    expect(layoutFor({ width: 2560, height: 1440 }, chosen)).toEqual({ left: 700, right: 500, timeline: 800 });
  });
});
