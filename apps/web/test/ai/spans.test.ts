import { describe, expect, test } from 'vitest';
import { unheard } from '@/ai/lib/spans.ts';

const span = (startMs: number, endMs: number) => ({ startMs, endMs });
describe('还需要识别的区间', () => {
  test('片段比声音长几毫秒时，再次识别不重做', () => {
    expect(unheard([span(0, 4433)], { spans: [span(0, 4425)], segments: [span(580, 2168), span(2540, 4420)] }, 4425)).toEqual([]);
    expect(unheard([span(0, 4433)], { spans: [span(0, 4400)], segments: [span(2540, 4400)] }, 4425)).toEqual([]);
  });
  test('首次识别覆盖全部，不超出素材', () => {
    expect(unheard([span(1000, 9000)], { spans: [], segments: [] }, 9100)).toEqual([span(700, 9100)]);
  });
  test('延长片段后只补新的部分，边界上已有的整句一起重认', () => {
    const known = { spans: [span(0, 5000)], segments: [span(500, 2000), span(4000, 4950)] };
    expect(unheard([span(0, 8000)], known, 10000)).toEqual([span(4000, 8300)]);
  });
  test('中间空出的一段只补这一段', () => {
    const known = { spans: [span(0, 3000), span(6000, 9000)], segments: [span(500, 1500), span(7000, 8000)] };
    expect(unheard([span(0, 9000)], known, 9000)).toEqual([span(2700, 6300)]);
  });
});
