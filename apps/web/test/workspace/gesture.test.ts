import { describe, expect, it } from 'vitest';
import type { Box } from '@opencut/core';
import { alignDelta, canvasToMask, coverFactor, maskToCanvas, rotateTo, scaleFactor, sideFactor } from '@/workspace/lib/gesture.ts';
import { cropFromFrame, fitFrame, frameForAspect, frameFromCrop, isInside, moveFrame, resizeFrame } from '@/workspace/lib/crop.ts';

const canvas = { width: 1920, height: 1080 };
const box = (o: Partial<Box> = {}): Box => ({ cx: 960, cy: 540, width: 800, height: 400, rotation: 0, ...o });

describe('画布手柄', () => {
  it('角点缩放以中心为基准', () => {
    const r = scaleFactor(box(), { x: 1360, y: 740 }, { x: 1560, y: 840 }, canvas, 0);
    expect(r.factor).toBeCloseTo(1.5);
  });
  it('缩放到画布边缘附近时吸附，并给出两侧参考线', () => {
    const r = scaleFactor(box(), { x: 1360, y: 740 }, { x: 1914, y: 1017 }, canvas, 12);
    expect(r.factor * 400).toBeCloseTo(960);
    expect(r.guides).toEqual([{ axis: 'x', at: 0 }, { axis: 'x', at: 1920 }]);
  });
  it('倾斜时不吸附', () => {
    expect(scaleFactor(box({ rotation: 30 }), { x: 1360, y: 740 }, { x: 1914, y: 1017 }, canvas, 12).guides).toEqual([]);
  });
  it('旋转 90° 的边拖动按元素自身方向计算', () => {
    // 元素右边在旋转后朝下
    expect(sideFactor(box({ rotation: 90 }), 'right', { x: 960, y: 940 }, { x: 960, y: 1140 })).toBeCloseTo(1.5);
  });
  it('旋转可连续越过 180°，并吸附 45° 倍数', () => {
    const c = { x: 0, y: 0 };
    expect(rotateTo(170, c, { x: 1, y: 0 }, { x: Math.cos(0.35), y: Math.sin(0.35) }, false)).toBeCloseTo(190.1, 0);
    expect(rotateTo(0, c, { x: 1, y: 0 }, { x: 1, y: 1.02 }, false)).toBe(45);
    expect(rotateTo(0, c, { x: 1, y: 0 }, { x: 1, y: 0.4 }, true)).toBe(15);
  });
  it('蒙版坐标往返一致（含旋转与拉伸）', () => {
    const frame = { box: box({ rotation: 25, width: 900 }), width: 700, height: 400 }, mask = { x: 0.2, y: -0.1, rotation: 40 };
    const p = maskToCanvas(frame, mask, { x: 55, y: -30 }), q = canvasToMask(frame, mask, p);
    expect(q.x).toBeCloseTo(55); expect(q.y).toBeCloseTo(-30);
  });
  it('对齐与铺满', () => {
    expect(alignDelta({ left: 100, top: 0, right: 500, bottom: 1 }, canvas, 'right').x).toBe(1420);
    expect(alignDelta({ left: 100, top: 0, right: 500, bottom: 1 }, canvas, 'centerX').x).toBe(660);
    expect(coverFactor(box({ width: 1080, height: 1080 }), canvas)).toBeCloseTo(1920 / 1080);
    expect(coverFactor(box({ width: 1080, height: 1920, rotation: 90 }), canvas)).toBeCloseTo(1);
  });
});

describe('裁剪框', () => {
  const source = { width: 1280, height: 720 };
  it('与草稿裁剪值互相换算', () => {
    const crop = { left: 0.2, top: 0.3, right: 0.35, bottom: 0.25, angle: 12 };
    const back = cropFromFrame(frameFromCrop(crop, source), 12, source);
    for (const k of ['left', 'top', 'right', 'bottom', 'angle'] as const) expect(back[k]).toBeCloseTo(crop[k], 3);
  });
  it('旋转后收缩到画面内且保持比例', () => {
    const full = { x: -640, y: -360, width: 1280, height: 720 };
    const f = fitFrame(full, 20, source);
    expect(isInside(f, 20, source)).toBe(true);
    expect(f.width / f.height).toBeCloseTo(16 / 9);
    expect(f.width).toBeLessThan(1000);
    expect(fitFrame(full, 0, source)).toEqual(full);
  });
  it('拖动不越界，对边不动', () => {
    const f = resizeFrame({ x: -100, y: -100, width: 200, height: 200 }, 1, 0, 5000, 0, null, 0, source);
    expect(f.x).toBe(-100); expect(f.x + f.width).toBeCloseTo(640, 0);
    const g = moveFrame({ x: -100, y: -100, width: 200, height: 200 }, 5000, 30, 0, source);
    expect(g.x + g.width).toBeCloseTo(640, 0); expect(g.y).toBe(-70);
  });
  it('锁定比例缩放；任意角度下结果都在画面内', () => {
    for (const angle of [-45, -10, 0, 33]) {
      const start = frameForAspect({ x: -10, y: -10, width: 20, height: 20 }, 9 / 16, angle, source);
      expect(start.width / start.height).toBeCloseTo(9 / 16);
      const f = resizeFrame(start, -1, -1, 80, 90, 9 / 16, angle, source);
      expect(f.width / f.height).toBeCloseTo(9 / 16);
      expect(f.x + f.width).toBeCloseTo(start.x + start.width);
      expect(isInside(f, angle, source)).toBe(true);
      const c = cropFromFrame(f, angle, source);
      expect(c.left + c.right).toBeLessThan(0.99); expect(c.top + c.bottom).toBeLessThan(0.99);
    }
  });
});
