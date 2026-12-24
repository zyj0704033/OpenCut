import { describe, expect, it } from 'vitest';
import {
  BLEND_MODES, FACE_PARTS, FACE_POINT_COUNT, MASK_MODES, catalog, combineMasks, diffDrafts, evaluateClip, evaluateProperty, faceFromMesh, facePoint, getPropertyMeta, keyframesOf,
  makeClip, readProperty, resolvePath, summarizeDraft, type Mask, type MaskMode,
} from './deps.ts';
import { newEditor } from './helpers.ts';

function one() {
  const t = newEditor(), id = t.run('add_clip', { assetId: t.asset('video', 5000) }).clipId;
  return { ...t, id, video: () => t.clip<'video'>(id) };
}
const mask = (mode: MaskMode, extra: Partial<Mask> = {}) => ({ id: mode, mode, enabled: true, opacity: 1, ...extra }) as Mask;

describe('多个蒙版', () => {
  it('依次相加、相减、相交、排除', () => {
    const at = (list: [MaskMode, number, Partial<Mask>?][]) => { const masks = list.map(([m, , e], i) => mask(m, { id: String(i), ...e })); return combineMasks(masks, (m) => list[Number(m.id)]![1]); };
    expect(combineMasks([], () => 0)).toBe(1);
    expect([at([['add', 1]]), at([['add', 0]])]).toEqual([1, 0]);
    // 第一个蒙版就是相减或相交时，从整幅画面开始
    expect([at([['subtract', 1]]), at([['subtract', 0]]), at([['intersect', 1]]), at([['intersect', 0]])]).toEqual([0, 1, 1, 0]);
    // 圆环：大圆减小圆
    expect([at([['add', 1], ['subtract', 1]]), at([['add', 1], ['subtract', 0]]), at([['add', 0], ['subtract', 0]])]).toEqual([0, 1, 0]);
    expect([at([['add', 1], ['exclude', 1]]), at([['add', 0], ['exclude', 1]]), at([['add', 1], ['intersect', 0]])]).toEqual([0, 1, 0]);
    expect(at([['add', 0.5], ['add', 0.5]])).toBeCloseTo(0.75);
    // 强度与停用
    expect(at([['add', 1, { opacity: 0.4 }]])).toBeCloseTo(0.4);
    expect(at([['intersect', 0, { opacity: 0.25 }]])).toBeCloseTo(0.75);
    expect(at([['add', 1], ['subtract', 1, { enabled: false }]])).toBe(1);
    expect(at([['add', 0, { enabled: false }]])).toBe(1);
    for (const m of MASK_MODES) for (const n of MASK_MODES) for (const a of [0, 0.3, 1]) for (const b of [0, 0.7, 1]) { const v = at([[m, a], [n, b]]); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); }
  });
  it('添加、调整、排序、移除，关键帧跟着蒙版走', () => {
    const t = one();
    const [a] = t.run('add_mask', { clipIds: [t.id], mask: { resourceId: 'mask_circle', width: 0.8 } }).maskIds, [b] = t.run('add_mask', { clipIds: [t.id], mask: { resourceId: 'mask_rectangle', mode: 'subtract', name: '缺口' } }).maskIds;
    expect(t.video().masks.map((m) => [m.id, m.mode, m.width])).toEqual([[a, 'add', 0.8], [b, 'subtract', 0.5]]);
    t.run('add_keyframes', { clipId: t.id, keyframes: [{ path: 'masks.1.x', timeMs: 0, value: 0 }, { path: `masks.${b}.x`, timeMs: 1000, value: 0.4 }] });
    expect(Object.keys(t.video().keyframes)).toEqual([`masks.${b}.x`]);
    expect(evaluateClip(t.video(), 500).masks[1]!.x).toBeCloseTo(0.2);
    expect(evaluateProperty(t.video(), 'masks.1.x', 500)).toBeCloseTo(0.2);
    t.run('update_mask', { clipId: t.id, maskId: b!, mask: { mode: 'intersect' }, index: 0 });
    expect(t.video().masks.map((m) => m.id)).toEqual([b, a]);
    expect(evaluateClip(t.video(), 500).masks[0]!.x).toBeCloseTo(0.2);
    // 分割、复制、粘贴属性都换新 ID，且关键帧对应
    const right = t.clip<'video'>(t.run('split_clips', { clipIds: [t.id], atMs: 500 }).splits[0]!.rightId);
    expect(right.masks[0]!.id).not.toBe(b);
    expect(Object.keys(right.keyframes)).toEqual([`masks.${right.masks[0]!.id}.x`]);
    expect(evaluateClip(right, 0).masks[0]!.x).toBeCloseTo(0.2);
    const other = t.run('add_clip', { assetId: t.video().assetId, trackId: 'overlay', atMs: 0 }).clipId;
    t.run('copy_attributes', { fromClipId: t.id, toClipIds: [other], groups: ['mask'] });
    const copy = t.clip<'video'>(other);
    expect(copy.masks.map((m) => m.mode)).toEqual(['intersect', 'add']);
    expect(Object.keys(copy.keyframes)).toEqual([`masks.${copy.masks[0]!.id}.x`]);
    t.run('remove_mask', { clipId: other, maskId: copy.masks[0]!.id });
    expect([t.clip<'video'>(other).masks.length, t.clip(other).keyframes]).toEqual([1, {}]);
    expect(t.fail('remove_mask', { clipId: other, maskId: 'mask_9' }).hint).toContain(copy.masks[1]!.id);
  });
  it('set_mask 保持单蒙版用法，mask.x 是第一个蒙版的简写', () => {
    const t = one();
    expect(t.fail('set_properties', { clipIds: [t.id], properties: { 'mask.feather': 0.1 } }).hint).toContain('set_mask');
    const r = t.editor.run([
      { name: 'set_mask', params: { clipIds: [t.id], mask: { resourceId: 'mask_circle', width: 0.2 } } },
      { name: 'add_keyframes', params: { clipId: t.id, keyframes: [{ path: 'mask.width', timeMs: 0 }, { path: 'masks.0.width', timeMs: 1000, value: 1 }] } },
    ]);
    expect(r.ok).toBe(true);
    const first = t.video().masks[0]!;
    expect(keyframesOf(t.video(), 'mask.width')!.map((k) => k.value)).toEqual([0.2, 1]);
    t.run('set_properties', { clipIds: [t.id], properties: { 'mask.feather': 0.3 } });
    expect([readProperty(t.video(), 'mask.feather'), getPropertyMeta(t.video(), 'masks.0.feather')!.path]).toEqual([0.3, `masks.${first.id}.feather`]);
    // 换形状：保留其余参数和 ID
    expect(t.run('set_mask', { clipIds: [t.id], mask: { resourceId: 'mask_heart' } }).maskIds).toEqual([first.id]);
    expect(t.video().masks[0]).toMatchObject({ resourceId: 'mask_heart', feather: 0.3 });
    t.run('add_mask', { clipIds: [t.id], mask: { resourceId: 'mask_star' } });
    t.run('set_mask', { clipIds: [t.id], mask: { resourceId: 'mask_star' } });
    expect(t.video().masks).toHaveLength(1);
    t.run('set_mask', { clipIds: [t.id], mask: null });
    expect([t.video().masks, t.video().keyframes]).toEqual([[], {}]);
    for (let i = 0; i < 8; i++) t.run('add_mask', { clipIds: [t.id], mask: { resourceId: 'mask_star' } });
    expect(t.fail('add_mask', { clipIds: [t.id], mask: { resourceId: 'mask_star' } }).code).toBe('OUT_OF_RANGE');
  });
  it('特效也可用序号引用', () => {
    const t = one();
    t.run('add_effect', { clipIds: [t.id], resourceId: 'effect_blur' });
    const fx = t.video().effects[0]!, key = catalog.get('effect_blur')!.params![0]!.key;
    expect(resolvePath(t.video(), `effects.0.params.${key}`)).toBe(`effects.${fx.id}.params.${key}`);
    t.run('set_properties', { clipIds: [t.id], properties: { [`effects.0.params.${key}`]: 0.33 } });
    expect(t.video().effects[0]!.params[key]).toBe(0.33);
  });
});

describe('美颜', () => {
  it('只改给出的项，可打关键帧、复制与关闭', () => {
    const t = one();
    t.run('set_beauty', { clipIds: [t.id], beauty: { smooth: 0.4, slimFace: 0.3 } });
    t.run('set_beauty', { clipIds: [t.id], beauty: { bigEyes: 0.2 } });
    expect(t.video().beauty).toMatchObject({ smooth: 0.4, slimFace: 0.3, bigEyes: 0.2, chin: 0 });
    t.run('add_keyframes', { clipId: t.id, keyframes: [{ path: 'beauty.slimFace', timeMs: 0, value: 0 }, { path: 'beauty.slimFace', timeMs: 1000, value: 1 }] });
    expect(evaluateClip(t.video(), 500).beauty!.slimFace).toBeCloseTo(0.5);
    expect(summarizeDraft(t.draft())).toContain('美颜:磨皮0.4/瘦脸0.3/大眼0.2');
    expect(t.fail('set_beauty', { clipIds: [t.id], beauty: { smooth: 2 } }).code).toBe('INVALID_PARAMS');
    expect(t.fail('set_properties', { clipIds: [t.id], properties: { 'beauty.chin': -2 } }).code).toBe('OUT_OF_RANGE');
    expect(t.fail('set_beauty', { clipIds: [t.run('add_text', { content: 'x' }).clipId], beauty: { smooth: 1 } }).code).toBe('TYPE_MISMATCH');
    t.run('reset_properties', { clipIds: [t.id], groups: ['beauty'] });
    expect([t.video().beauty, t.video().keyframes]).toEqual([null, {}]);
    // 直接设置单项时自动启用
    t.run('set_properties', { clipIds: [t.id], properties: { 'beauty.brighten': 0.5 } });
    expect(t.video().beauty).toMatchObject({ brighten: 0.5, smooth: 0 });
  });
  it('人脸布局：各部位首尾相接，由网格换算', () => {
    let next = 0;
    for (const [start, count] of Object.values(FACE_PARTS)) { expect(start).toBe(next); next += count; }
    expect(next).toBe(FACE_POINT_COUNT);
    const mesh = Array.from({ length: 478 }, (_, i) => ({ x: i / 1000, y: 0.5 })), face = faceFromMesh(mesh, 0.9), n = (part: Parameters<typeof facePoint>[1], i: number) => Math.round(facePoint(face, part, i).x * 1000);
    // 下巴尖、内外眼角、嘴角、鼻尖、虹膜
    expect([n('oval', 0), n('oval', 18), n('leftEye', 0), n('leftEye', 8), n('rightEye', 0), n('rightEye', 8), n('lipsOuter', 0), n('lipsOuter', 10), n('nose', 1), n('irises', 0), n('irises', 1)]).toEqual([10, 152, 33, 133, 263, 362, 61, 291, 1, 468, 473]);
    expect(new Set(Array.from({ length: 133 }, (_, i) => Math.round(face.points[i * 2]! * 1000))).size).toBe(133);
    expect(facePoint(faceFromMesh(mesh.slice(0, 468)), 'irises', 0).x).toBeCloseTo(0.143, 1);
  });
});

it('变化说明用中文概括', () => {
  const t = one(), before = t.draft();
  t.run('add_mask', { clipIds: [t.id], mask: { resourceId: 'mask_star' } });
  t.run('set_beauty', { clipIds: [t.id], beauty: { smooth: 0.5 } });
  const [change] = diffDrafts(before, t.draft());
  expect(change!.summary).toContain('蒙版'); expect(change!.summary).toContain('美颜');
  expect(BLEND_MODES.length).toBeGreaterThan(0);
  expect(makeClip({ id: 'a', type: 'text', startMs: 0, durationMs: 1 }).follow).toBeNull();
});
