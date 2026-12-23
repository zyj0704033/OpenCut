import { describe, expect, it } from 'vitest';
import { alignToFrame, alignedDuration, clipToSourceTime, clipRateAt, formatTimecode, frameToMs, msToFrame, sourceToClipTime, sourceToTimelineDuration, type Speed } from './deps.ts';

describe('帧网格', () => {
  it('每一帧的毫秒值都能还原帧号', () => {
    for (const fps of [24, 25, 29.97, 30, 50, 60]) for (let f = 0; f < 20000; f += 7) {
      expect(msToFrame(frameToMs(f, fps), fps)).toBe(f);
      expect(alignToFrame(frameToMs(f, fps), fps)).toBe(frameToMs(f, fps));
    }
  });
  it('移动后帧数不变，至少一帧', () => {
    expect(alignedDuration(0, 34, 30)).toBe(33);
    expect(alignedDuration(33, 33, 30)).toBe(34);
    expect(alignedDuration(0, 1, 30)).toBe(33);
  });
  it('时间码', () => {
    expect(formatTimecode(0, 30)).toBe('00:00:00:00');
    expect(formatTimecode(3_661_033, 30)).toBe('01:01:01:01');
  });
});

describe('变速映射', () => {
  const curve: Speed = { mode: 'curve', presetId: null, points: [{ sourceMs: 1000, rate: 1 }, { sourceMs: 3000, rate: 5 }, { sourceMs: 5000, rate: 0.3 }, { sourceMs: 6000, rate: 2 }] };
  it('恒定倍速', () => {
    const t = { source: { startMs: 1000, durationMs: 4000 }, speed: { mode: 'constant', rate: 2 } as Speed, reversed: false };
    expect(sourceToTimelineDuration(t.source, t.speed)).toBe(2000);
    expect(clipToSourceTime(t, 500)).toBe(2000);
    expect(clipToSourceTime({ ...t, reversed: true }, 500)).toBe(4000);
  });
  it('曲线变速正反映射互逆，且与数值积分一致', () => {
    const source = { startMs: 800, durationMs: 5600 };
    for (const reversed of [false, true]) {
      const t = { source, speed: curve, reversed };
      const total = sourceToTimelineDuration(source, curve);
      expect(clipToSourceTime(t, 0)).toBeCloseTo(reversed ? 6400 : 800, 5);
      expect(clipToSourceTime(t, total)).toBeCloseTo(reversed ? 800 : 6400, 5);
      for (let ms = -200; ms < total + 200; ms += 37) expect(sourceToClipTime(t, clipToSourceTime(t, ms))).toBeCloseTo(ms, 5);
      // 逐毫秒按速率积分
      let s = clipToSourceTime(t, 0);
      for (let ms = 0; ms < total; ms += 0.5) s += (reversed ? -1 : 1) * clipRateAt(t, ms + 0.25) * 0.5;
      expect(Math.abs(s - clipToSourceTime(t, total))).toBeLessThan(5);
    }
  });
});
