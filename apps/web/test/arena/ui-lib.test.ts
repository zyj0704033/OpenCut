import { describe, expect, it } from 'vitest';
import type { Contender, Trial } from '../../src/arena/types.ts';
import { clearlyLeast, differences, formatCost, formatCount, formatSpan, pairsOf, shuffled, tokensOf } from '../../src/arena/ui/lib.ts';

const trial = (id: string, metrics: Partial<Trial['metrics']> | null = null) => ({ id, metrics }) as Trial;
const contender = (patch: Partial<Contender>): Contender => ({ id: 'a', name: '', agent: 'claude', model: '', version: 'current', edit: 'default', ...patch });

describe('盲评次序', () => {
  it('与传入次序无关，每次相同', () => {
    const list = ['trial_1', 'trial_2', 'trial_3'].map((id) => trial(id)), ids = (l: Trial[]) => shuffled(l).map((t) => t.id);
    expect(ids(list)).toEqual(ids([...list].reverse()));
    expect(ids(list).sort()).toEqual(['trial_1', 'trial_2', 'trial_3']);
  });
  it('先建的选手不会总在左边', () => {
    const left = Array.from({ length: 400 }, (_, i) => shuffled([trial(`trial_a${i}`), trial(`trial_b${i}`)])[0]!.id.startsWith('trial_a')).filter(Boolean).length;
    expect(left).toBeGreaterThan(150);
    expect(left).toBeLessThan(250);
  });
});
describe('数据对照', () => {
  it('至少少两成才标出', () => {
    expect(clearlyLeast([100, 60])).toEqual({ index: 1, less: 0.4 });
    expect(clearlyLeast([100, 90])).toBeNull();
    expect(clearlyLeast([0, 3])).toEqual({ index: 0, less: 1 });
  });
  it('没得比或并列时不标', () => {
    expect(clearlyLeast([null, 60])).toBeNull();
    expect(clearlyLeast([0, 0])).toBeNull();
    expect(clearlyLeast([10, 10, 50])).toBeNull();
  });
  it('取不到的显示「—」，不当作 0', () => {
    expect([formatSpan(null), formatCount(null), formatCost(null)]).toEqual(['—', '—', '—']);
    expect(tokensOf(trial('t', { inputTokens: null, outputTokens: null }))).toBeNull();
    expect(tokensOf(trial('t', { inputTokens: 5, outputTokens: null }))).toBe(5);
  });
  it('换算', () => {
    expect([formatSpan(59.6), formatSpan(119.7), formatCount(165_000), formatCost(0.004), formatCost(0)]).toEqual(['1 分 0 秒', '2 分 0 秒', '16.5 万', '不到 $0.01', '$0.00']);
  });
});
it('选手的差别与两两组合', () => {
  expect(differences([contender({}), contender({ name: '新', model: 'opus' })])).toEqual(['model']);
  expect(pairsOf(['a', 'b', 'c'])).toEqual([['a', 'b'], ['a', 'c'], ['b', 'c']]);
});
