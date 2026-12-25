import { BeautySchema, CropSchema, FACE_PARTS, FACE_POINT_COUNT, buildScene, sourceToPicture, type CommandInput, type CommandName, type Draft, type Face } from '@opencut/core';
import { describe, expect, it, vi } from 'vitest';
import type { MediaFrame } from '@/contracts';
import { facePulls, placeFaces, regionTriangles } from '@/engine/render/beauty.ts';
import { sourceMatrix } from '@/engine/render/geometry.ts';
import { WebglRenderer } from '@/engine/render/renderer.ts';
import { visibleScene } from '@/engine/render/visibility.ts';
import { DraftEditor, createDraft } from '@opencut/core';
import { fakeCanvas } from './fake-gl.ts';
import { clipsOf, drive, fakeDeps, heavyDraft } from './heavy.ts';

describe('防抖取样', () => {
  it('与 core 的 sourceToPicture 严格互逆', () => {
    const size = { width: 1920, height: 1080 }, shift = { x: 0.03, y: -0.02, rotation: 2.5, scale: 1.12 };
    for (const crop of [CropSchema.parse({}), CropSchema.parse({ left: 0.1, top: 0.2, right: 0.05, angle: 11 })]) for (const flip of [{ horizontal: false, vertical: false }, { horizontal: true, vertical: true }]) {
      const m = sourceMatrix(size, crop, flip, 0, shift);
      for (const [u, v] of [[0, 0], [1, 0.3], [0.4, 0.9]] as const) {
        const p = { x: m[0]! * u + m[3]! * v + m[6]!, y: m[1]! * u + m[4]! * v + m[7]! }, q = sourceToPicture(p, { crop, flip }, size, shift);
        expect(q.x + 0.5).toBeCloseTo(u, 6); expect(q.y + 0.5).toBeCloseTo(v, 6);
      }
    }
  });
});

describe('看不见的内容不画', () => {
  const build = (change?: (run: <N extends CommandName>(n: N, p: CommandInput<N>) => unknown, id: string) => void): Draft => {
    const e = new DraftEditor(createDraft({ id: 'v' })), run = <N extends CommandName>(n: N, p: CommandInput<N>) => { const r = e.dispatch(n, p); if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.result; };
    const asset = (name: string) => run('add_asset', { type: 'video', name, source: { kind: 'file', key: name }, width: 1920, height: 1080, durationMs: 9000, fps: 30 }).assetId;
    run('add_clip', { assetId: asset('a') });
    const { clipId } = run('add_clip', { assetId: asset('b'), trackId: 'new', atMs: 0 });
    change?.(run, clipId);
    return e.draft;
  };
  const layers = (d: Draft, hidden?: Set<string>) => visibleScene(buildScene(d, 'root', 500), hidden).items.length;
  it('铺满画布的不透明视频挡住下面的一切；稍有透明或露边就不算', () => {
    const plain = build();
    expect(layers(plain)).toBe(1); expect(layers(plain, new Set([clipsOf(plain)[1]!.id]))).toBe(1);
    const set = (properties: Record<string, number | string>) => build((run, id) => run('set_properties', { clipIds: [id], properties }));
    expect(layers(set({ opacity: 0.9 }))).toBe(2); expect(layers(set({ 'transform.scale': 0.99 }))).toBe(2); expect(layers(set({ 'transform.rotation': 1 }))).toBe(2); expect(layers(set({ blendMode: 'screen' }))).toBe(2); expect(layers(set({ 'transform.scale': 1.3, 'transform.rotation': 5 }))).toBe(1);
    expect(layers(build((run, id) => run('set_mask', { clipIds: [id], mask: { resourceId: 'mask_circle' } })))).toBe(2);
    expect(layers(set({ opacity: 0 }))).toBe(1);
  });
  it('带透明通道的视频不遮挡下面；旧草稿没有标记时，解出画面后补画', async () => {
    const marked = build(), top = marked.assets[Object.keys(marked.assets)[1]!]!;
    expect(layers({ ...marked, assets: { ...marked.assets, [top.id]: { ...top, hasAlpha: true } } })).toBe(2);
    class Frame { readonly format: string; constructor(format: string) { this.format = format; } }
    vi.stubGlobal('VideoFrame', Frame);
    try {
      for (const [format, uploads] of [['I420A', 2], ['I420', 1]] as const) {
        const { canvas, take } = fakeCanvas(), deps = fakeDeps(), with_ = (f: MediaFrame | null, name: string) => f && { ...f, source: new Frame(name === 'b' ? format : 'I420') as unknown as VideoFrame }, { getFrame, peekFrame } = deps.frames;
        deps.frames.getFrame = async (r) => with_(await getFrame(r), r.asset.name); deps.frames.peekFrame = (r) => with_(peekFrame(r), r.asset.name);
        const draft = build(), r = new WebglRenderer(canvas, deps); r.resize(960, 540);
        await r.render(draft, 'root', 500); expect(take(), format).toMatchObject({ draws: uploads, uploads });
        // 播放：第一次发现透明时要求重画，之后两层都画
        const live = new WebglRenderer(canvas, deps); live.resize(960, 540); take();
        live.renderNow(draft, 'root', 500); live.renderNow(draft, 'root', 540); take();
        live.renderNow(draft, 'root', 580); expect(take().draws, format).toBe(uploads);
      }
    } finally { vi.unstubAllGlobals(); }
  });
  it('盖住画面的素材丢失时改画下面的内容', async () => {
    const { canvas, take } = fakeCanvas(), deps = fakeDeps(), get = deps.frames.getFrame, asked: string[] = [];
    deps.frames.getFrame = (r) => { asked.push(r.asset.name); return r.asset.name === 'b' ? Promise.resolve(null) : get(r); };
    const r = new WebglRenderer(canvas, deps); r.resize(960, 540); await r.render(build(), 'root', 500);
    expect(asked).toContain('a'); expect(take().uploads).toBe(1);
  });
});

describe('性能预算', () => {
  it('重负载工程：绘制次数、接口调用、显存分配不超标', () => {
    const { canvas, take } = fakeCanvas(), r = new WebglRenderer(canvas, fakeDeps()), draft = heavyDraft();
    r.resize(1920, 1080);
    for (const [from, draws, calls] of [[600, 27, 180], [2720, 44, 310]] as const) {
      drive(r, draft, 10, from); take(); drive(r, draft, 15, from);
      const s = take();
      expect(s.draws / 15).toBeLessThanOrEqual(draws); expect(s.calls / 15).toBeLessThanOrEqual(calls); expect(s.allocations / 15).toBeLessThan(1);
    }
  });
  it('最常见的画面只画一遍，直接到画布', () => {
    const e = new DraftEditor(createDraft({ id: 's' })), a = e.dispatch('add_asset', { type: 'video', name: 'a', source: { kind: 'file', key: 'a' }, width: 1920, height: 1080, durationMs: 9000, fps: 30 });
    if (!a.ok) throw new Error(); e.dispatch('add_clip', { assetId: a.result.assetId });
    const { canvas, take } = fakeCanvas(), r = new WebglRenderer(canvas, fakeDeps()); r.resize(1920, 1080); drive(r, e.draft, 5); take(); drive(r, e.draft, 1, 700);
    expect(take()).toMatchObject({ draws: 1, uploads: 1 });
  });
});

describe('美颜几何', () => {
  /** 正脸：轮廓为椭圆，其余点按大致位置摆放 */
  const face: Face = { confidence: 1, points: new Float32Array(FACE_POINT_COUNT * 2).fill(0.5) };
  const put = (part: keyof typeof FACE_PARTS, at: (i: number, n: number) => [number, number]) => { const [s, n] = FACE_PARTS[part]; for (let i = 0; i < n; i++) face.points.set(at(i, n), (s + i) * 2); };
  const ring = (cx: number, cy: number, rx: number, ry: number, from = 0) => (i: number, n: number): [number, number] => { const a = from + (i / n) * Math.PI * 2; return [cx + rx * Math.sin(a), cy - ry * Math.cos(a)]; };
  put('oval', ring(0.5, 0.5, 0.15, 0.2)); put('leftEye', ring(0.44, 0.45, 0.025, 0.01)); put('rightEye', ring(0.56, 0.45, 0.025, 0.01)); put('lipsOuter', ring(0.5, 0.61, 0.04, 0.015, -Math.PI / 2)); put('lipsInner', ring(0.5, 0.61, 0.03, 0.006, -Math.PI / 2));
  put('nose', (i) => ([[0.5, 0.45], [0.5, 0.53], [0.5, 0.55], [0.475, 0.545], [0.525, 0.545]] as [number, number][])[i]!);
  const still = { crop: CropSchema.parse({}), flip: { horizontal: false, vertical: false } }, size = { width: 1000, height: 1000 }, [placed] = placeFaces([face], still, size, null, size);
  it('瘦脸把两腮向中轴收，左右对称；拉长下巴向下', () => {
    const pulls = facePulls([placed!], BeautySchema.parse({ slimFace: 1 }));
    expect(pulls.length).toBe(6);
    for (const p of pulls) expect(Math.sign(p.dx)).toBe(Math.sign(500 - p.x));
    expect(pulls.reduce((n, p) => n + p.dx, 0)).toBeCloseTo(0, 3); expect(Math.max(...pulls.map((p) => Math.abs(p.dx)))).toBeLessThan(300 * 0.08);
    expect(facePulls([placed!], BeautySchema.parse({ chin: 1 }))[0]!.dy).toBeGreaterThan(5); expect(facePulls([placed!], BeautySchema.parse({}))).toEqual([]);
  });
  it('把握不足时效果减弱到零；翻转后位置随画面走', () => {
    expect(placeFaces([{ ...face, confidence: 0.4 }], still, size, null, size)).toHaveLength(0);
    const [f] = placeFaces([face], { ...still, flip: { horizontal: true, vertical: false } }, size, { x: 0.1, y: 0, rotation: 0, scale: 1 }, size);
    expect(f!.center.x).toBeCloseTo(400, 0);
  });
  it('区域图每个顶点 6 个数，都在合理范围', () => { const t = regionTriangles([placed!], size); expect(t.length % 18).toBe(0); expect(t.every((v) => v > -0.2 && v < 1.2)).toBe(true); });
});
