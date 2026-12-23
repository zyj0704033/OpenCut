import { describe, expect, it } from 'vitest';
import { followSubjects, subjectOf } from '@/ai/features/picture.ts';

/** 每个主体为一段 [左, 右]，占据下半部分 */
const mask = (...people: [number, number][]) => { const m = new Uint8Array(96 * 54); for (const [a, b] of people) for (let y = 20; y < 54; y++) for (let x = Math.round(a * 96); x < b * 96; x++) m[y * 96 + x] = 255; return subjectOf(m, 96, 54, 0)!; };

describe('转比例构图', () => {
  it('没有主体时返回空，单人取中心', () => {
    expect(subjectOf(new Uint8Array(96 * 54), 96, 54, 0)).toBeNull();
    expect(followSubjects([mask([0.6, 0.8])], 0.32)[0]).toBeCloseTo(0.7, 1);
  });
  it('两人分散时对准主要的那个，不停在中间；大小接近时不来回跳', () => {
    const two = mask([0.05, 0.25], [0.6, 0.95]);
    expect(followSubjects([two], 0.32)[0]).toBeCloseTo(0.775, 1);
    expect(followSubjects([two], 1)[0]).toBeCloseTo(two.x, 5);
    const seesaw = [mask([0.05, 0.3], [0.7, 0.93]), mask([0.05, 0.29], [0.7, 0.94]), mask([0.05, 0.28], [0.7, 0.95])];
    expect(followSubjects(seesaw, 0.32).every((c) => c < 0.35)).toBe(true);
  });
});
