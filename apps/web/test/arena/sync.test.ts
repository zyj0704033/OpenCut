import { describe, expect, it } from 'vitest';
import { groupState, planSync } from '@/arena/sync.ts';

const f = (timeMs: number, playing = true, durationMs = 10_000) => ({ timeMs, playing, durationMs });
describe('同步播放', () => {
  it('时间以正在听的为准；它播完后跟随还在播的；总长取最长', () => {
    expect(groupState([f(3000), f(3100)], 1)).toEqual({ playing: true, timeMs: 3100, durationMs: 10_000 });
    expect(groupState([f(5000, false, 5000), f(7000)], 0)).toEqual({ playing: true, timeMs: 7000, durationMs: 10_000 });
    expect(groupState([f(5000, false, 5000), f(10_000, false)], 0).timeMs).toBe(10_000);
    expect(groupState([f(3000), f(3100)], -1).timeMs).toBe(3000);
    expect(groupState([], 0).playing).toBe(false);
  });
  it('只纠正偏差过大的，且两次之间留足时间', () => {
    const done = new Map<number, number>();
    expect(planSync([f(3000), f(3150)], 0, done, 0)).toEqual([]);
    expect(planSync([f(3000), f(3400), f(2500)], 0, done, 0)).toEqual([{ index: 1, timeMs: 3000 }, { index: 2, timeMs: 3000 }]);
    expect(planSync([f(3250), f(3000)], 0, done, 250)).toEqual([]);
    expect(planSync([f(8000), f(7000)], 0, done, 5000)).toEqual([{ index: 1, timeMs: 8000 }]);
  });
  it('停在末帧的、超出自己时长的不动', () => {
    expect(planSync([f(6000), f(5000, false, 5000)], 0, new Map(), 0)).toEqual([]);
    expect(planSync([f(6000), f(5000, true, 5500)], 0, new Map(), 0)).toEqual([]);
    expect(planSync([f(6000, false), f(5000, false)], 0, new Map(), 0)).toEqual([]);
  });
});
