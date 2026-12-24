import { encodeCamera, stabilizeAt, stabilizeTuning, stabilizeZoom, type Clip, type Draft, type Motion } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import { CameraEstimator } from '@/engine/analysis/lib/camera.ts';
import { toGray } from '@/engine/analysis/lib/image.ts';
import { random, shoot, type Thing, type View } from './world.ts';

const W = 480, H = 270;
/** 手持抖动：低频漂移加高频抖动，另有匀速横摇 */
function handheld(count: number, seed = 3): View[] {
  const r = random(seed), views: View[] = [];
  let x = 0, y = 0, a = 0;
  for (let i = 0; i < count; i++) {
    x = x * 0.86 + r() * 5; y = y * 0.86 + r() * 5; a = a * 0.86 + r() * 0.5;
    views.push({ x: x + i * 1.5, y, rotation: a, scale: 1 + 0.01 * Math.sin(i / 6) });
  }
  return views;
}
/** 真值：相邻两帧间内容的移动 */
const between = (a: View, b: View) => {
  const scale = b.scale / a.scale, rotation = b.rotation - a.rotation, r = (rotation * Math.PI) / 180;
  return { x: (b.x - scale * (a.x * Math.cos(r) - a.y * Math.sin(r))) / W, y: (b.y - scale * (a.x * Math.sin(r) + a.y * Math.cos(r))) / H, rotation, scale };
};
const analyze = (frames: ReturnType<typeof shoot>[]) => { const e = new CameraEstimator(); for (const f of frames) e.push(toGray(f)); return e.finish(); };

describe('镜头运动估计', { timeout: 30_000 }, () => {
  const views = handheld(14);
  it('误差远小于一个像素', () => {
    const got = analyze(views.map((v) => shoot(W, H, v, [], { noise: 3 })))!;
    expect(got.cuts).toEqual([]);
    views.slice(1).forEach((v, i) => {
      const truth = between(views[i]!, v), s = got.steps[i + 1]!;
      expect(Math.abs(s.x - truth.x) * W, `第 ${i + 1} 帧横向`).toBeLessThan(0.12);
      expect(Math.abs(s.y - truth.y) * H, `第 ${i + 1} 帧纵向`).toBeLessThan(0.12);
      expect(Math.abs(s.rotation - truth.rotation)).toBeLessThan(0.05);
      expect(Math.abs(s.scale - truth.scale)).toBeLessThan(0.0012);
    });
  });
  it('画面中央走过的大物体不影响结果', () => {
    const person = (i: number): Thing => ({ x: 120 + i * 9, y: 160, width: 150, height: 200, paint: (u, v) => (Math.hypot(u, v) < 0.5 ? [120 + 80 * Math.sin(u * 40), 90 + 60 * Math.cos(v * 30), 60] : null) });
    const got = analyze(views.map((v, i) => shoot(W, H, v, [person(i)])))!;
    views.slice(1).forEach((v, i) => { const truth = between(views[i]!, v); expect(Math.hypot((got.steps[i + 1]!.x - truth.x) * W, (got.steps[i + 1]!.y - truth.y) * H), `第 ${i + 1} 帧`).toBeLessThan(0.3); });
  });
  it('曝光变化不会当成运动；切换镜头处写入切点', () => {
    const calm: View = { x: 0, y: 0, rotation: 0, scale: 1 };
    const got = analyze([...Array.from({ length: 6 }, (_, i) => shoot(W, H, calm, [], { gain: 1 - i * 0.08, noise: 2 })), ...Array.from({ length: 5 }, (_, i) => shoot(W, H, { ...calm, x: i * 2 }, [], { seed: 40 }))])!;
    expect(got.cuts).toEqual([6]);
    for (const s of got.steps.slice(1, 7)) expect(Math.hypot(s.x * W, s.y * H)).toBeLessThan(0.15);
    expect(got.steps[8]!.x * W).toBeCloseTo(2, 1);
  });
  it('纯色画面返回 null', () => { expect(analyze(Array.from({ length: 5 }, () => shoot(W, H, { x: 0, y: 0, rotation: 0, scale: 1 }, [], { background: () => [40, 40, 40], noise: 2 })))).toBeNull(); });
  it('打包后可还原累计路径', () => {
    const got = analyze(views.map((v) => shoot(W, H, v)))!, m = encodeCamera(got.steps, { startMs: 0, stepMs: 33 });
    expect(m.count).toBe(14); expect((m as Pick<Motion, 'data'>).data.length).toBeLessThan(400);
  });
});

describe('晃动超出裁切上限时', () => {
  // 大幅漂移叠加快速抖动，余量不足以全部压平
  const r = random(9), count = 240, path = Array.from({ length: count }, (_, i) => ({ x: 0.22 * Math.sin(i / 22) + r() * 0.012, y: 0.14 * Math.sin(i / 17 + 1) + r() * 0.012 }));
  const steps = path.map((p, i) => ({ x: i ? p.x - path[i - 1]!.x : 0, y: i ? p.y - path[i - 1]!.y : 0, rotation: 0, scale: 1 }));
  // 草稿里的对象都是冻结的，求解结果据此缓存
  const draft = { assets: { a: { width: 1920, height: 1080 } }, motions: { m: Object.freeze({ id: 'm', kind: 'camera', assetId: 'a', name: '', ...encodeCamera(steps, { startMs: 0, stepMs: 40 }) }) } } as unknown as Draft;
  const clip = (strength: number) => ({ type: 'video', assetId: 'a', freezeMs: null, source: { startMs: 0, durationMs: count * 40 }, stabilize: { strength } }) as unknown as Clip;
  /** 修正后残余的快速抖动：相邻两帧位移之差 */
  const shake = (strength: number | null) => {
    const at = path.map((p, i) => { const s = strength === null ? { x: 0, y: 0, scale: 1 } : stabilizeAt(draft, clip(strength), i * 40 + 1)!; return { x: p.x * s.scale + s.x, y: p.y * s.scale + s.y }; });
    return Math.sqrt(at.slice(2).reduce((n, p, i) => n + (p.x - 2 * at[i + 1]!.x + at[i]!.x) ** 2 + (p.y - 2 * at[i + 1]!.y + at[i]!.y) ** 2, 0) / (count - 2));
  };
  it('先放弃压平漂移，快速抖动仍被消除；放大不超过上限', () => {
    for (const strength of [0.5, 1]) {
      expect(shake(strength) / shake(null), `强度 ${strength}`).toBeLessThan(0.35);
      expect(stabilizeZoom(draft, clip(strength))).toBeLessThan(stabilizeTuning(strength).maxZoom * 1.03);
    }
  });
});
