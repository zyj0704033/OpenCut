import { describe, expect, it } from 'vitest';
import { catalog, clipRateAt, createDraft, makeClip, DraftEditor, type VideoClip } from '@opencut/core';
import { insertPoint, isLinearCurve, movePoint, sampleCurve } from '@/workspace/lib/curves.ts';
import { curveDuration, curvePoints, insertRatePoint, moveRatePoint, playheadX, rateAtX, rateToY, yToRate, speedScale } from '@/workspace/lib/speed.ts';

describe('颜色曲线', () => {
  it('直线与单调性', () => {
    const line = [{ x: 0, y: 0 }, { x: 1, y: 1 }];
    expect(sampleCurve(line, 0.37)).toBeCloseTo(0.37);
    expect(isLinearCurve(line)).toBe(true);
    const s = [{ x: 0, y: 0 }, { x: 0.3, y: 0.1 }, { x: 0.35, y: 0.8 }, { x: 1, y: 1 }];
    let last = -1;
    for (let i = 0; i <= 100; i++) { const y = sampleCurve(s, i / 100); expect(y).toBeGreaterThanOrEqual(last - 1e-9); last = y; }
    for (const p of s) expect(sampleCurve(s, p.x)).toBeCloseTo(p.y);
  });
  it('插入与移动保持顺序', () => {
    const { points, index } = insertPoint([{ x: 0, y: 0 }, { x: 1, y: 1 }], { x: 0.5, y: 0.7 });
    expect(index).toBe(1);
    const moved = movePoint(points, 1, { x: 3, y: -2 });
    expect(moved[1]!.x).toBeLessThan(1); expect(moved[1]!.y).toBe(0);
    expect(insertPoint(points, { x: 0.505, y: 0.2 })).toEqual({ points, index: 1 });
  });
});

describe('变速曲线', () => {
  const clip = (over = {}): VideoClip => makeClip({ id: 'c', type: 'video', assetId: 'a', startMs: 0, durationMs: 4000, source: { startMs: 1000, durationMs: 4000 }, ...over });
  it('刻度互逆，原速在正中', () => {
    expect(rateToY(1)).toBeCloseTo(0.5); expect(yToRate(0.5)).toBe(1); expect(yToRate(1)).toBe(10); expect(yToRate(0)).toBe(0.1);
    expect(speedScale.toValue(speedScale.toPosition(2))).toBe(2);
  });
  it('命令写入的曲线能原样读回，倒放也成立', () => {
    const base = createDraft({ id: 'd' });
    const draft = { ...base, assets: { a: { id: 'a', type: 'video' as const, name: '', source: { kind: 'url' as const, url: 'x' }, mimeType: '', sizeBytes: 0, durationMs: 9000, width: 10, height: 10, fps: 30, hasAudio: true, codec: '', folder: '', addedAtMs: 0 } } };
    for (const reversed of [false, true]) {
      const editor = new DraftEditor({ ...draft, nextId: 10, tracks: [{ ...base.tracks[0]!, clips: [clip({ reversed })] }] }, { catalog });
      const points = [{ x: 0, rate: 1 }, { x: 0.25, rate: 4 }, { x: 0.8, rate: 0.5 }, { x: 1, rate: 2 }];
      expect(editor.dispatch('set_speed', { clipIds: ['c'], points }).ok).toBe(true);
      const after = editor.draft.tracks[0]!.clips[0] as VideoClip;
      expect(curvePoints(after)).toEqual(points);
      expect(Math.abs(curveDuration(clip(), points) - after.durationMs)).toBeLessThan(34);
      expect(rateAtX(points, playheadX(after, 700)!)).toBeCloseTo(clipRateAt(after, 700), 1);
      // 裁掉一段后，曲线两端取边界处的速率
      editor.dispatch('trim_clip', { clipId: 'c', endMs: Math.round(after.durationMs / 2) });
      const cut = curvePoints(editor.draft.tracks[0]!.clips[0] as VideoClip);
      expect(cut[0]).toEqual({ x: 0, rate: 1 }); expect(cut[cut.length - 1]!.x).toBe(1);
    }
  });
  it('编辑控制点', () => {
    const points = curvePoints(clip());
    expect(points).toEqual([{ x: 0, rate: 1 }, { x: 1, rate: 1 }]);
    const added = insertRatePoint(points, { x: 0.4, rate: 3 })!;
    expect(added.index).toBe(1);
    expect(moveRatePoint(added.points, 0, { x: 0.5, rate: 99 })[0]).toEqual({ x: 0, rate: 10 });
    expect(insertRatePoint(added.points, { x: 0.41, rate: 1 })).toBeNull();
  });
});
