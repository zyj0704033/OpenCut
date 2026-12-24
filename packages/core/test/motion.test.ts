import { describe, expect, it } from 'vitest';
import {
  buildScene, catalog, clipBox, copyClips, decodeMotion, diffDrafts, encodeCamera, encodeObject, followMask, followTransform, motionIndex, objectAt, ownMask, ownTransform, parseDraft, resolveClip, runQuery, serializeDraft,
  sourceToPicture, stabilizeAt, stabilizeCoverage, stabilizeZoom, summarizeDraft, targetOnCanvas, CropSchema, TransformSchema, MotionSchema,
  type CameraStep, type Motion, type ObjectSample, type TextClip,
} from './deps.ts';
import { newEditor } from './helpers.ts';

const FPS = 30, STEP = 1000 / FPS;
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff - 0.5; };
/** 手持晃动 + 可选的匀速平移 */
const shaky = (n: number, amount: number, pan = 0): CameraStep[] => { let px = 0, py = 0, pr = 0; return Array.from({ length: n }, (_, i) => { const x = rnd() * amount, y = rnd() * amount, r = rnd() * amount * 60, s = { x: i ? x - px + pan : 0, y: i ? y - py : 0, rotation: i ? r - pr : 0, scale: 1 }; px = x; py = y; pr = r; return s; }); };
const box = (x: number, y: number, extra: Partial<ObjectSample> = {}): ObjectSample => ({ x, y, width: 0.1, height: 0.2, rotation: 0, ...extra });

function scene(ms = 4000) {
  const t = newEditor(), assetId = t.asset('video', ms), id = t.run('add_clip', { assetId }).clipId;
  const track = (samples: ObjectSample[], name = '小车') => t.run('save_motion', { kind: 'object', assetId, name, ...encodeObject(samples, { startMs: 0, stepMs: STEP }) }).motionId;
  const camera = (steps: CameraStep[], cutsMs: number[] = []) => t.run('save_motion', { kind: 'camera', assetId, ...encodeCamera(steps, { startMs: 0, stepMs: STEP, cutsMs }) }).motionId;
  const shown = (clipId: string, timeMs: number) => { const layer = buildScene(t.draft(), 'root', timeMs).items.flatMap((i) => (i.kind === 'layer' ? [i.layer] : [i.from, i.to])).find((l) => l.clip.id === clipId)!; return layer.clip as TextClip; };
  return { ...t, assetId, id, track, camera, shown };
}

describe('紧凑编码', () => {
  it('往返误差极小，长素材也不漂移', () => {
    const steps = shaky(9000, 0.01, 0.002), m = MotionSchema.parse({ id: 'm', kind: 'camera', assetId: 'a', ...encodeCamera(steps, { startMs: 0, stepMs: STEP }) }), [x, , r] = decodeMotion(m)!;
    let sx = 0, sr = 0, worst = 0, turn = 0;
    steps.forEach((s, i) => { sx += s.x; sr += s.rotation; worst = Math.max(worst, Math.abs(sx - x![i]!)); turn = Math.max(turn, Math.abs(sr - r![i]!)); });
    expect(worst).toBeLessThan(2e-5); expect(turn).toBeLessThan(1e-3);
    // 5 分钟素材不超过 100KB
    expect(m.data.length).toBeLessThan(100_000);
  });
  it('目标轨迹按正在显示的帧取值，角度不突跳，坏数据可识别', () => {
    const samples = [box(0.1, 0.2, { rotation: 170 }), box(0.2, 0.3, { rotation: -170 }), box(0.9, 0.4, { rotation: -160 })];
    const m = { id: 'm', kind: 'object', assetId: 'a', name: '', ...encodeObject(samples, { startMs: 100, stepMs: STEP }) } as Motion;
    expect(objectAt(m, 0)!.x).toBeCloseTo(0.1, 4);
    expect(objectAt(m, 100 + STEP * 1.9)!.x).toBeCloseTo(0.2, 4);
    // 素材入点取整造成的亚毫秒误差不应取到上一帧
    expect([motionIndex(m, 133), motionIndex(m, 132)]).toEqual([1, 0]);
    expect(objectAt(m, 99_999)).toMatchObject({ rotation: 200 });
    expect(decodeMotion({ ...m, data: m.data.slice(0, 4) })).toBeNull();
    expect(decodeMotion({ ...m, data: '**' })).toBeNull();
  });
});

describe('防抖', () => {
  const size = { width: 1920, height: 1080 };
  /** 修正后画面中心附近一点逐帧的位移幅度 */
  const wobble = (t: ReturnType<typeof scene>, steps: CameraStep[]) => {
    let x = 0, y = 0; const raw: number[] = [], fixed: number[] = [];
    steps.forEach((s, i) => { x += s.x; y += s.y; const f = stabilizeAt(t.draft(), t.clip(t.id), i * STEP)!; raw.push(x); fixed.push(x + f.x / f.scale); });
    const jitter = (v: number[]) => Math.sqrt(v.slice(2).reduce((n, q, i) => n + (q - 2 * v[i + 1]! + v[i]!) ** 2, 0) / v.length);
    return { raw: jitter(raw), fixed: jitter(fixed), y };
  };
  it('明显变稳，平移镜头照常平移，画面始终铺满', () => {
    const t = scene(), steps = shaky(120, 0.01, 0.004);
    expect(t.fail('set_stabilization', { clipIds: [t.id], strength: 0.5 }).hint).toContain('stabilize_video');
    t.camera(steps);
    const [r] = t.run('set_stabilization', { clipIds: [t.id], strength: 0.5 }).clips;
    expect(r!.coverage).toBe(1); expect(r!.zoom).toBeGreaterThan(1); expect(r!.zoom).toBeLessThan(1.25);
    const w = wobble(t, steps);
    expect(w.fixed).toBeLessThan(w.raw * 0.12);
    // 匀速平移不会把修正量推到上限：首尾没有额外偏移
    for (const at of [0, 60, 119]) expect(Math.abs(stabilizeAt(t.draft(), t.clip(t.id), at * STEP)!.x)).toBeLessThan(0.02);
    for (let i = 0; i < 120; i++) {
      const f = stabilizeAt(t.draft(), t.clip(t.id), i * STEP)!, flat = { crop: CropSchema.parse({}), flip: { horizontal: false, vertical: false } };
      // 素材四角都落在画面之外或边上
      const [a, b, c, d] = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => sourceToPicture({ x: x!, y: y! }, flat, size, f)) as { x: number; y: number }[];
      for (const [px, py] of [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]) for (const [p, q] of [[a, b], [b, c], [c, d], [d, a]] as const) expect((q!.x - p!.x) * (py! - p!.y) - (q!.y - p!.y) * (px! - p!.x)).toBeGreaterThan(-2e-3);
    }
    expect(buildScene(t.draft(), 'root', 1000).items[0]).toMatchObject({ layer: { stabilize: { scale: expect.any(Number) } } });
  });
  it('强度越大越稳；晃动过大时裁切有上限', () => {
    const t = scene(), steps = shaky(120, 0.02);
    t.camera(steps);
    const at = (strength: number) => { t.run('set_stabilization', { clipIds: [t.id], strength }); return wobble(t, steps).fixed; };
    const [low, high] = [at(0), at(1)];
    expect(high).toBeLessThan(low);
    const wild = scene(); wild.camera(shaky(120, 0.6));
    expect(wild.run('set_stabilization', { clipIds: [wild.id], strength: 1 }).clips[0]!.zoom).toBeLessThanOrEqual(1.4);
  });
  it('平滑不跨越镜头切换；分割后放大倍数不变；重新分析会替换旧数据', () => {
    const t = scene(), steps = Array.from({ length: 120 }, (_, i): CameraStep => ({ x: i > 0 && i < 60 ? 0.01 : 0, y: 0, rotation: 0, scale: 1 }));
    const first = t.camera(steps, [2000]);
    t.run('set_stabilization', { clipIds: [t.id], strength: 1 });
    for (const i of [0, 30, 59, 60, 119]) expect(stabilizeAt(t.draft(), t.clip(t.id), i * STEP + 0.2)!.x).toBeCloseTo(0, 3);
    const second = t.camera(shaky(120, 0.02));
    expect(Object.keys(t.draft().motions)).toEqual([second]);
    expect(second).not.toBe(first);
    const right = t.run('split_clips', { clipIds: [t.id], atMs: 1500 }).splits[0]!.rightId, zoom = stabilizeZoom(t.draft(), t.clip(t.id));
    expect(zoom).toBeGreaterThan(1);
    expect(stabilizeZoom(t.draft(), t.clip(right))).toBe(zoom);
    t.run('set_stabilization', { clipIds: [t.id], strength: null });
    expect(stabilizeAt(t.draft(), t.clip(t.id), 100)).toBeNull();
  });
  it('只分析了一部分时给出覆盖比例', () => {
    const t = scene(); t.camera(shaky(60, 0.01));
    expect(stabilizeCoverage(t.draft(), t.clip(t.id))).toBeCloseTo(0.52, 1);
  });
});

describe('素材坐标换算', () => {
  const flat = { horizontal: false, vertical: false };
  it('裁剪、翻转、裁剪旋转', () => {
    const size = { width: 200, height: 100 }, crop = CropSchema.parse({ left: 0.1, right: 0.4, top: 0.2 });
    const near = (p: { x: number; y: number }, x: number, y: number) => { expect(p.x).toBeCloseTo(x, 6); expect(p.y).toBeCloseTo(y, 6); };
    near(sourceToPicture({ x: 0.1, y: 0.2 }, { crop, flip: flat }, size), -0.5, -0.5);
    near(sourceToPicture({ x: 0.6, y: 1 }, { crop, flip: flat }, size), 0.5, 0.5);
    near(sourceToPicture({ x: 0.1, y: 0.2 }, { crop, flip: { horizontal: true, vertical: false } }, size), 0.5, -0.5);
    // 顺时针 90° 的防抖修正：右侧的点转到下方
    near(sourceToPicture({ x: 0.75, y: 0.5 }, { crop: CropSchema.parse({}), flip: flat }, size, { x: 0, y: 0, rotation: 90, scale: 1 }), 0, 0.5);
  });
});

describe('运动跟踪', () => {
  it('文字贴着目标移动；自身位置与跟随可互逆', () => {
    const t = scene(), samples = Array.from({ length: 120 }, (_, i) => box(0.2 + i * 0.005, 0.5)), motionId = t.track(samples);
    const text = t.run('add_text', { content: '车', atMs: 0, durationMs: 4000, x: -0.3, y: -0.2 }).clipId;
    t.run('set_follow', { clipIds: [text], motionId });
    expect(t.shown(text, 0).transform).toMatchObject({ x: expect.closeTo(-0.3, 5), y: expect.closeTo(-0.2, 5) });
    expect(t.shown(text, 2000).transform.x).toBeCloseTo(0, 4);
    expect(t.clip<'text'>(text).transform.x).toBe(-0.3);
    // 自身的关键帧叠加在跟随之上
    t.run('add_keyframes', { clipId: text, keyframes: [{ path: 'transform.y', timeMs: 0 }, { path: 'transform.y', timeMs: 2000, value: 0.1 }] });
    expect(t.shown(text, 2000).transform).toMatchObject({ x: expect.closeTo(0, 4), y: expect.closeTo(0.1, 5) });
    const anchor = { x: 0.1, y: -0.2, size: 0.2, rotation: 10 }, now = { x: -0.3, y: 0.1, size: 0.5, rotation: -40 }, follow = { motionId, clipId: t.id, anchor, scale: true, rotation: true }, canvas = { width: 1080, height: 1920 };
    const own = TransformSchema.parse({ x: 0.2, y: 0.3, scale: 1.5, rotation: 5 }), back = ownTransform(followTransform(own, follow, now, canvas), follow, now, canvas);
    for (const k of ['x', 'y', 'scale', 'rotation'] as const) expect(back[k]).toBeCloseTo(own[k], 8);
    const m = { x: 0.1, y: 0.2, width: 0.3, height: 0.4, rotation: 9 }, round = ownMask(followMask(m, follow, now, canvas), follow, now, canvas);
    for (const k of ['x', 'y', 'width', 'height', 'rotation'] as const) expect(round[k]).toBeCloseTo(m[k], 8);
  });
  it('随目标缩放和旋转，像刚体一样绕着目标转', () => {
    const t = scene(), motionId = t.track([box(0.5, 0.5), ...Array.from({ length: 119 }, () => box(0.5, 0.5, { width: 0.2, height: 0.4, rotation: 90 }))]);
    const at = (rotation: boolean, scale: boolean) => { const id = t.run('add_text', { content: 'x', atMs: 0, durationMs: 3000, x: 0.1, y: 0 }).clipId; t.run('set_follow', { clipIds: [id], motionId, scale, rotation }); return t.shown(id, 1000).transform; };
    expect(at(false, false)).toMatchObject({ x: expect.closeTo(0.1, 4), y: 0, scale: 1, rotation: 0 });
    expect(at(false, true)).toMatchObject({ x: expect.closeTo(0.2, 3), scale: expect.closeTo(2, 3), rotation: 0 });
    const turned = at(true, false);
    // 右侧 0.1 画宽 = 192px，转到正下方为 192/1080
    expect(turned.x).toBeCloseTo(0, 3); expect(turned.y).toBeCloseTo(192 / 1080, 3); expect(turned.rotation).toBeCloseTo(90, 1);
  });
  it('计入片段自身的变换、裁剪、翻转、变速、倒放', () => {
    const t = scene(), motionId = t.track(Array.from({ length: 120 }, (_, i) => box(0.2 + i * 0.005, 0.25)));
    const target = (timeMs: number) => targetOnCanvas(t.draft(), 'root', { motionId, clipId: t.id }, timeMs)!;
    expect(target(0)).toMatchObject({ x: expect.closeTo(-0.3, 4), y: expect.closeTo(-0.25, 4) });
    // 目标边长 √(192×216)px，画布短边 1080
    expect(target(0).size).toBeCloseTo(Math.sqrt(192 * 216) / 1080, 4);
    t.run('set_properties', { clipIds: [t.id], properties: { 'transform.scale': 2, 'transform.x': 0.1, 'flip.horizontal': true } });
    expect(target(0)).toMatchObject({ x: expect.closeTo(0.3 * 2 + 0.1, 4), y: expect.closeTo(-0.5, 4), rotation: expect.closeTo(0, 4) });
    t.run('set_properties', { clipIds: [t.id], properties: { 'transform.scale': 1, 'transform.x': 0, 'flip.horizontal': false } });
    t.run('set_reversed', { clipIds: [t.id], reversed: true });
    expect(target(0).x).toBeCloseTo(0.2 + 119 * 0.005 - 0.5, 2);
    t.run('set_reversed', { clipIds: [t.id], reversed: false });
    t.run('set_speed', { clipIds: [t.id], rate: 2 });
    expect(target(1000).x).toBeCloseTo(0.2 + 60 * 0.005 - 0.5, 3);
  });
  it('目标片段被分割、移动、删除后仍合理', () => {
    const t = scene(), motionId = t.track(Array.from({ length: 120 }, (_, i) => box(0.2 + i * 0.005, 0.5)));
    const text = t.run('add_text', { content: '车', atMs: 0, durationMs: 4000 }).clipId;
    t.run('set_follow', { clipIds: [text], motionId, place: 'center' });
    const before = t.shown(text, 3000).transform.x, right = t.run('split_clips', { clipIds: [t.id], atMs: 2000 }).splits[0]!.rightId;
    expect(t.shown(text, 3000).transform.x).toBeCloseTo(before, 4);
    // 只移动画面右半段的位置，文字在那一段跟着移动
    t.run('set_properties', { clipIds: [right], properties: { 'transform.x': 0.1 } });
    expect(t.shown(text, 3000).transform.x).toBeCloseTo(before + 0.1, 4);
    t.run('delete_clips', { clipIds: [right] });
    // 之后没有目标可显示，停在最后位置
    expect(t.shown(text, 3000).transform.x).toBeCloseTo(t.shown(text, 1980).transform.x, 2);
    t.run('delete_clips', { clipIds: [t.id] });
    expect(t.shown(text, 1000).transform.x).toBe(t.clip<'text'>(text).transform.x);
  });
  it('蒙版盖住自己画面里的目标并跟随', () => {
    const t = scene(), motionId = t.track(Array.from({ length: 120 }, (_, i) => box(0.2 + i * 0.005, 0.5)));
    const [maskId] = t.run('add_mask', { clipIds: [t.id], mask: { resourceId: 'mask_circle' } }).maskIds;
    t.run('set_follow', { clipIds: [t.id], maskId: maskId!, motionId, place: 'cover' });
    const mask = (timeMs: number) => resolveClip(t.draft(), 'root', t.clip<'video'>(t.id), timeMs).masks[0]!;
    expect(mask(0)).toMatchObject({ x: expect.closeTo(-0.3, 4), y: expect.closeTo(0, 4), width: expect.closeTo(0.125, 3), height: expect.closeTo(0.25, 3) });
    expect(mask(2000).x).toBeCloseTo(0, 3);
    // 画面本身放大移动时，蒙版仍盖住同一处
    t.run('set_properties', { clipIds: [t.id], properties: { 'transform.scale': 1.7, 'transform.rotation': 30, 'transform.x': 0.2 } });
    expect(mask(2000)).toMatchObject({ x: expect.closeTo(0, 3), width: expect.closeTo(0.125, 3), rotation: expect.closeTo(0, 3) });
    const right = t.run('split_clips', { clipIds: [t.id], atMs: 2000 }).splits[0]!.rightId;
    expect(t.clip<'video'>(right).masks[0]!.follow!.clipId).toBe(right);
    expect(resolveClip(t.draft(), 'root', t.clip<'video'>(right), 3000).masks[0]!.x).toBeCloseTo(0.15, 3);
  });
  it('取消跟随时停在当前位置；改绑不跳动；删除目标后全部解除', () => {
    const t = scene(), motionId = t.track(Array.from({ length: 120 }, (_, i) => box(0.2 + i * 0.005, 0.5)));
    const text = t.run('add_text', { content: '车', atMs: 0, durationMs: 4000, x: -0.3 }).clipId;
    t.run('set_follow', { clipIds: [text], motionId });
    t.run('set_follow', { clipIds: [text], motionId, atMs: 2000 });
    expect(t.clip<'text'>(text).transform.x).toBeCloseTo(0, 4);
    expect(t.shown(text, 0).transform.x).toBeCloseTo(-0.3, 4);
    t.run('set_follow', { clipIds: [text], motionId: null, atMs: 1000 });
    expect(t.clip<'text'>(text)).toMatchObject({ follow: null, transform: { x: expect.closeTo(-0.15, 4) } });
    t.run('set_follow', { clipIds: [text], motionId });
    t.run('remove_motions', { motionIds: [motionId] });
    expect([t.clip<'text'>(text).follow, t.draft().motions]).toEqual([null, {}]);
  });
  it('拒绝不合理的绑定，互相跟随不会卡死', () => {
    const t = scene(), motionId = t.track([box(0.5, 0.5)]);
    expect(t.fail('set_follow', { clipIds: [t.id], motionId }).code).toBe('TYPE_MISMATCH');
    const text = t.run('add_text', { content: 'x' }).clipId;
    expect(t.fail('set_follow', { clipIds: [text], motionId: 'motion_99' }).hint).toContain(motionId);
    expect(t.fail('set_follow', { clipIds: [text], motionId, place: 'cover' }).code).toBe('INVALID_PARAMS');
    const other = t.asset('video', 4100), m2 = t.run('save_motion', { kind: 'object', assetId: other, name: 'b', ...encodeObject([box(0.4, 0.4)], { startMs: 0, stepMs: STEP }) }).motionId;
    expect(t.fail('set_follow', { clipIds: [text], motionId: m2 }).message).toContain('没有显示');
    const a = t.run('add_clip', { assetId: t.assetId, trackId: 'overlay', atMs: 0 }).clipId, b = t.run('add_clip', { assetId: other, trackId: 'overlay', atMs: 0 }).clipId;
    t.run('set_follow', { clipIds: [a], motionId: m2 });
    t.run('delete_clips', { clipIds: [t.id] });
    expect(t.fail('set_follow', { clipIds: [b], motionId }).message).toContain('互相跟随');
    // 外部写入的循环引用也能正常出画面
    const json = JSON.parse(serializeDraft(t.draft())), clip = json.tracks.flatMap((k: { clips: { id: string }[] }) => k.clips).find((c: { id: string }) => c.id === b);
    clip.follow = { motionId, clipId: a, anchor: { x: 0, y: 0, size: 0.1, rotation: 0 } };
    expect(buildScene(parseDraft(json), 'root', 0).items.length).toBeGreaterThan(1);
  });
  it('复制到别的草稿时带上数据；数据不进入摘要、变化说明和查询', () => {
    const t = scene(), motionId = t.track(Array.from({ length: 120 }, (_, i) => box(0.2 + i * 0.005, 0.5)), '红色小车'); t.camera(shaky(120, 0.01));
    const text = t.run('add_text', { content: '车', atMs: 0, durationMs: 4000 }).clipId;
    t.run('set_stabilization', { clipIds: [t.id], strength: 0.4 });
    const before = t.draft();
    t.run('set_follow', { clipIds: [text], motionId });
    const board = copyClips(t.draft(), [t.id, text])!, u = newEditor();
    u.asset('image', 0); u.asset('image', 1);
    const ids = u.run('paste_clips', { clipboard: board, atMs: 0 }).clipIds, pasted = u.clip<'text'>(ids[1]!), at = (id: string, d = u.draft()) => resolveClip(d, 'root', u.clip(id), 2000) as TextClip;
    expect(pasted.follow).toMatchObject({ clipId: ids[0] });
    expect(u.draft().motions[pasted.follow!.motionId]!.name).toBe('红色小车');
    expect(at(ids[1]!).transform.x).toBeCloseTo((resolveClip(t.draft(), 'root', t.clip(text), 2000) as TextClip).transform.x, 6);
    expect(stabilizeAt(u.draft(), u.clip(ids[0]!), 1000)).toEqual(stabilizeAt(t.draft(), t.clip(t.id), 1000));
    // 同一草稿内粘贴不重复登记
    t.run('paste_clips', { clipboard: board, atMs: 9000 });
    expect(Object.keys(t.draft().motions)).toHaveLength(2);

    const data = Object.values(t.draft().motions).map((m) => m.data.slice(0, 24)), clean = (text: string) => { for (const d of data) expect(text).not.toContain(d); };
    const summary = summarizeDraft(t.draft(), { catalog });
    expect(summary).toContain(`${motionId} "红色小车" 素材 ${t.assetId} 源0-4000`); expect(summary).toContain(`跟随:${motionId}`); expect(summary).toContain('防抖0.4');
    clean(summary);
    clean(JSON.stringify(diffDrafts(before, t.draft()))); clean(JSON.stringify(diffDrafts(newEditor().draft(), t.draft())));
    for (const [name, params] of [['get_clip', { clipId: text }], ['get_asset', { assetId: t.assetId }], ['list_motions', {}], ['list_motions', { motionId }]] as const) { const r = runQuery(t.draft(), name, params, catalog); expect(r.ok).toBe(true); clean(JSON.stringify(r)); }
    const path = runQuery(t.draft(), 'list_motions', { motionId, samples: 3 }, catalog) as { ok: true; result: { path: { x: number }[]; clips: unknown[] }[] };
    expect(path.result[0]!.path.map((p) => p.x)).toEqual([expect.closeTo(-0.3, 1), expect.closeTo(0, 1), expect.closeTo(0.295, 1)]);
    expect(diffDrafts(before, t.draft()).some((c) => c.entity === 'motion')).toBe(false);
    t.run('remove_asset', { assetIds: [t.assetId], force: true });
    expect([t.draft().motions, t.clip<'text'>(text).follow]).toEqual([{}, null]);
  });
  it('画布外框与换算一致', () => {
    const t = scene(), motionId = t.track([box(1, 1)]), corner = targetOnCanvas(t.draft(), 'root', { motionId, clipId: t.id }, 0)!, b = clipBox(t.clip<'video'>(t.id), t.draft().canvas, { width: 1920, height: 1080 });
    expect((corner.x + 0.5) * 1920).toBeCloseTo(b.cx + b.width / 2, 3);
  });
});
