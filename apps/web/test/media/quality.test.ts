import { expect, test } from 'vitest';
import { PREVIEW_SCALES, PreviewQuality } from '@/engine/media/quality.ts';

/** 模拟一台机器播放：cost(scale, 时刻) 为画一帧的毫秒数，屏幕按 60Hz 刷新，画不完就推迟到下一次刷新 */
function play(q: PreviewQuality, seconds: number, cost: (scale: number, t: number) => number, fps = 30, from = 0) {
  const tick = 1000 / 60, period = 1000 / fps, shown = new Set<number>(), scales: number[] = [], changes: { t: number; scale: number }[] = [];
  let t = from, last = -1, drawnAt = 0;
  q.restart();
  while (t < from + seconds * 1000) {
    if (drawnAt && q.report(t - drawnAt, period, t)) changes.push({ t: t - from, scale: q.scale });
    drawnAt = 0;
    const frame = Math.floor((t - from) / period + 1e-6);
    let spent = 0;
    if (frame !== last) { last = frame; shown.add(frame); scales.push(q.scale); drawnAt = t; spent = cost(q.scale, t - from); }
    t += Math.max(1, Math.ceil(spent / tick - 1e-6)) * tick;
  }
  return { drops: 1 - shown.size / (seconds * fps), scales, changes, end: t };
}
const heavy = (ms: number) => (scale: number) => ms * scale * scale;

test('机器跟得上时始终保持正常清晰度', () => {
  const r = play(new PreviewQuality(), 20, heavy(10));
  expect(r.changes).toEqual([]);
  expect(r.drops).toBeLessThan(0.01);
});
test('略微吃力时在丢帧之前就降低清晰度', () => {
  // 每帧 28ms：还没有丢帧，但已没有余量
  const r = play(new PreviewQuality(), 6, heavy(28));
  expect(r.changes[0]).toMatchObject({ scale: 0.75 });
  expect(r.changes[0]!.t).toBeLessThan(1500);
  expect(r.drops).toBeLessThan(0.01);
});
test.each([60, 90, 150, 300])('每帧 %i ms：一秒左右降到能跟上的清晰度，之后不再丢帧', (ms) => {
  const q = new PreviewQuality(), first = play(q, 3, heavy(ms)), fixed = play(new PreviewQuality(), 3, () => ms);
  expect(first.changes[0]!.t).toBeLessThan(ms * 6 + 400);
  expect(first.drops).toBeLessThan(fixed.drops);
  // 稳定后：只在偶尔试着升档时丢几帧
  const later = play(q, 60, heavy(ms), 30, first.end);
  expect(later.drops).toBeLessThan(0.03);
  // 不会降得过头：再高一档就跟不上了
  const usual = [...later.scales].sort((a, b) => a - b)[later.scales.length >> 1]!, better = PREVIEW_SCALES[PREVIEW_SCALES.indexOf(usual as 1) - 1];
  if (better) expect(heavy(ms)(better)).toBeGreaterThan(16);
});
test('负担减轻后恢复清晰；反复吃力时尝试越来越少', () => {
  const q = new PreviewQuality(), hard = play(q, 60, heavy(100));
  const raises = hard.changes.filter((c, i) => i > 0 && c.scale > hard.changes[i - 1]!.scale);
  expect(raises.length).toBeGreaterThan(0); expect(raises.length).toBeLessThan(7);
  const easy = play(q, 150, heavy(8), 30, hard.end);
  expect(easy.scales.at(-1)).toBe(1);
});
test('偶发的卡顿不降档；草稿帧率与屏幕相同时也不误判', () => {
  expect(play(new PreviewQuality(), 20, (_, t) => (t % 3000 < 34 ? 200 : 5)).changes).toEqual([]);
  expect(play(new PreviewQuality(), 20, heavy(9), 60).changes).toEqual([]);
});
test('降低清晰度没有用时恢复原样：省电模式限制刷新率，或瓶颈不在画面大小', () => {
  for (const ms of [30, 120]) {
    const q = new PreviewQuality(), r = play(q, 20, () => ms);
    expect(q.scale, `固定 ${ms}ms`).toBe(1);
    expect(r.scales.filter((x) => x < 1).length / r.scales.length).toBeLessThan(0.15);
    // 之后真的变得吃力，仍能及时降低
    expect(play(q, 6, heavy(ms * 4), 30, r.end).scales.at(-1)).toBeLessThan(1);
  }
});
