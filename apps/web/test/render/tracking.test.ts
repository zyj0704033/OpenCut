import { FACE_POINT_COUNT, type Face } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import { Picture, decode, findFaces, regionOf, squares, steady, type FaceModels } from '@/engine/analysis/lib/faces.ts';
import { assemble, type Sample } from '@/engine/analysis/lib/route.ts';
import { BoxTracker, Frame, WEAK } from '@/engine/analysis/lib/track.ts';
import { random, scenery, shoot, type Thing } from './world.ts';

const W = 400, H = 225;
/** 在晃动的背景上跟踪一个物体，返回每帧误差 */
function follow(count: number, thing: (i: number) => Thing, extra: Thing[] = []) {
  const r = random(4), frame = (i: number) => new Frame(shoot(W, H, { x: r() * 3 - i * 0.8, y: r() * 3, rotation: 0, scale: 1 }, [thing(i), ...extra], { noise: 4 })), t = thing(0);
  const tracker = new BoxTracker(frame(0), { x: t.x, y: t.y, width: t.width, height: t.height, rotation: t.rotation ?? 0 });
  return Array.from({ length: count - 1 }, (_, k) => { const { pose, score } = tracker.push(frame(k + 1)), q = thing(k + 1); return { score, off: Math.hypot(pose.x - q.x, pose.y - q.y), size: Math.abs(pose.width / q.width - 1), turn: Math.abs(pose.rotation - (q.rotation ?? 0)) }; });
}
describe('目标跟踪', { timeout: 40_000 }, () => {
  it('有纹理的物体：位移、放大、旋转都跟得上', () => {
    for (const e of follow(30, (i) => ({ x: 90 + i * 5, y: 110 + 30 * Math.sin(i / 6), width: 56 * (1 + i * 0.015), height: 46 * (1 + i * 0.015), rotation: 18 * Math.sin(i / 9), paint: (u, v) => { const s = scenery(u * 160 + 900, v * 130 + 900, 9); return [s[0] * 0.6 + 80, s[1] * 0.5, s[2] * 0.6]; } }))) {
      expect(e.off).toBeLessThan(0.5); expect(e.size).toBeLessThan(0.02); expect(e.turn).toBeLessThan(1);
    }
  });
  it('没有纹理的纯色圆球', () => { for (const e of follow(30, (i) => ({ x: 70 + i * 6, y: 110 + Math.sin(i / 5) * 40, width: 46, height: 46, paint: (u, v) => (Math.hypot(u, v) < 0.5 ? [240, 130, 30] : null) }))) { expect(e.off).toBeLessThan(0.6); expect(e.size).toBeLessThan(0.03); } });
  it('被挡住时承认看不清，重新出现后找回', () => {
    const pole: Thing = { x: 200, y: 112, width: 60, height: 225, paint: (u, v) => scenery(u * 60, v * 200, 77) }, got = follow(48, (i) => ({ x: 60 + i * 6, y: 112, width: 46, height: 54, paint: (u, v) => { const s = scenery(u * 140 + 400, v * 150 + 1300, 5); return [s[0], s[1] * 0.6, s[2]]; } }), [pole]);
    expect(got[23]!.score).toBeLessThan(WEAK); expect(got.at(-1)!.score).toBeGreaterThan(0.6);
    for (const e of got) if (e.score > 0.6) expect(e.off).toBeLessThan(2);
    expect(got.at(-1)!.off).toBeLessThan(0.5);
  });
});

describe('轨迹整理', () => {
  const sample = (i: number, score = 1): Sample => ({ x: 0.2 + i * 0.01, y: 0.5, width: 0.1, height: 0.1, rotation: 0, score }), range = { origin: 10, first: 0, last: 40, stepMs: 40 };
  const make = (score: (i: number) => number) => new Map(Array.from({ length: 41 }, (_, i) => [i, sample(i, score(i))] as const));
  it('中途遮挡用前后补上，匀速运动不被去抖改变', () => {
    const r = assemble(make((i) => (i > 18 && i < 26 ? 0 : 1)), range)!;
    expect(r.lost).toBeNull(); expect(r.samples).toHaveLength(41);
    r.samples.forEach((s, i) => expect(s.x).toBeCloseTo(0.2 + i * 0.01, 5));
  });
  it('提前结束时说明原因与范围；马上跟丢则返回 null', () => {
    const r = assemble(make((i) => (i > 30 ? 0 : 1)), range)!;
    expect(r.samples).toHaveLength(31); expect(r.lost).toMatchObject({ startMs: 0, endMs: 1240 }); expect(r.lost!.message).toContain('被挡住');
    const edge = new Map([...make((i) => (i > 30 ? 0 : 1))].map(([i, s]) => [i, { ...s, x: s.x + 0.45 }]));
    expect(assemble(edge, range)!.lost!.message).toContain('离开了画面');
    expect(assemble(make((i) => (i === 10 || i === 11 ? 1 : 0)), range)).toBeNull();
  });
});

describe('人脸衔接', () => {
  const face = (x: number, confidence = 1, jitter = 0): Face => ({ confidence, points: Float32Array.from({ length: FACE_POINT_COUNT * 2 }, (_, i) => { const a = ((i >> 1) / 36) * Math.PI * 2; return (i % 2 ? 0.5 - 0.1 * Math.cos(a) : x + 0.1 * Math.sin(a)) + (i % 3 ? jitter : -jitter); }) });
  it('静止时压住抖动，大动作不拖影', () => {
    const calm = steady([face(0.5, 1, 0.0005)], [face(0.5)])[0]!, quick = steady([face(0.55)], [face(0.5)])[0]!;
    expect(Math.abs(calm.points[0]! - face(0.5).points[0]!)).toBeLessThan(0.0002); expect(quick.points[0]).toBeCloseTo(face(0.55).points[0]!, 5);
  });
  it('刚出现和刚消失的脸把握渐变', () => {
    expect(steady([face(0.5)], [])[0]!.confidence).toBeLessThan(0.6);
    const gone = steady([], [face(0.5)]); expect(gone).toHaveLength(1); expect(gone[0]!.confidence).toBeLessThan(0.7);
    expect(steady([], [face(0.5, 0.4)])).toHaveLength(0);
  });
  it('网格模型对倒置也给高分时，由检测得分决定方向；第二轮不像脸的不采用', async () => {
    /** presence：正着、倒着取样时网格模型的两轮把握；detector：两个方向的检测得分 */
    const find = async (presence: { up: [number, number]; down: [number, number] }, detector: { up: number; down: number }) => {
      // 底部涂白的画面：由取样结果就能看出这次是正着还是倒着取的
      const data = new Uint8Array(256 * 256 * 4).fill(255).map((_, i) => (i < 256 * 128 * 4 ? 0 : 255)), side = (image: Float32Array, n: number) => (image[(n * (n - 2) + n / 2) * 3]! > image[(n + n / 2) * 3]! ? 'up' : 'down');
      const turns = { up: 0, down: 0 }, logit = (v: number) => Math.log(v / (1 - v)); let whole = true;
      const models: FaceModels = {
        detect: async (image) => {
          const boxes = new Float32Array(896 * 16), scores = new Float32Array(896).fill(-20), at = 8 * 16 * 2 + 16;
          if (!whole) { scores[at] = detector[side(image, 128)]; return { boxes, scores }; }
          whole = false; scores[at] = 5; boxes.set([-4, -4, 50, 50, -14, -10, 6, -10], at * 16);
          return { boxes, scores };
        },
        mesh: async (image) => {
          const which = side(image, 256), points = new Float32Array(478 * 3), left = new Set([33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246]), right = new Set([263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466]);
          for (let i = 0; i < 478; i++) points.set(left.has(i) ? [95, 105, 0] : right.has(i) ? [161, 105, 0] : [128 + 60 * Math.sin(i), 128 + 75 * Math.cos(i), 0], i * 3);
          return { points, presence: logit(presence[which][Math.min(1, turns[which]++)]!) };
        },
      };
      const [face] = await findFaces(models, new Picture({ data, width: 256, height: 256 }));
      return face ? (Math.cos(regionOf(face, 256, 256).rotation) > 0 ? '正' : '倒') : null;
    };
    expect(await find({ up: [0.99, 0.99], down: [0.99, 0.99] }, { up: 1, down: 1 })).toBe('正');
    expect(await find({ up: [0.8, 0.8], down: [0.99, 0.99] }, { up: 2, down: 1.8 })).toBe('正');
    expect(await find({ up: [0.8, 0.8], down: [0.99, 0.99] }, { up: 0, down: 2 })).toBe('倒');
    expect(await find({ up: [0.86, 0.06], down: [0.2, 0.2] }, { up: 1, down: 1 })).toBeNull();
  });
  it('没有大小的候选框被忽略', () => { expect(decode(new Float32Array(896 * 16), new Float32Array(896).fill(5), { x: 64, y: 64, size: 128, rotation: 0 }, 0.5)).toEqual([]); });
  it('检测方块覆盖整幅画面，取样框随脸摆正', () => {
    for (const [w, h] of [[1024, 576], [576, 1024], [600, 600]] as const) for (const fine of [false, true]) {
      const list = squares(w, h, fine);
      for (let x = 1; x < w; x += 37) for (let y = 1; y < h; y += 37) expect(list.some((s) => Math.abs(x - s.x) <= s.size / 2 + 1 && Math.abs(y - s.y) <= s.size / 2 + 1), `${w}x${h} ${x},${y}`).toBe(true);
    }
    expect(regionOf(face(0.5), 1000, 1000)).toMatchObject({ x: expect.closeTo(500, 0) });
  });
});
