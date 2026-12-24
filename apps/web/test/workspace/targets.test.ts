import { beforeEach, describe, expect, it, vi } from 'vitest';
import { call, clipBox, createDraft, encodeObject, pictureSize, sequenceDuration, type Draft, type TextClip, type VideoClip } from '@opencut/core';

// 布局与任务模块会接触浏览器环境，这里只验证坐标换算与命令内容
vi.stubGlobal('navigator', { platform: 'Win32', language: 'zh-CN' });
vi.mock('@/ui', () => ({ toast: { info() {}, success() {}, error() {} } }));
vi.mock('@/ai/jobs.ts', () => ({ runJob: async () => null }));
const { dispatchAll, editorStore, openDraft } = await import('@/store');
const { boxToSource, canFollow, hostAt, sourceTimeOf, sourceToCorners, trackRange } = await import('@/workspace/lib/targets.ts');
const { shownClip, transformCall } = await import('@/workspace/lib/place.ts');

const STEP = 1000 / 30;
let host = '', text = '', long = '';
const find = <T>(id: string) => editorStore.getState().committed.tracks.flatMap((t) => t.clips).find((c) => c.id === id) as T;
const run = (...calls: Parameters<typeof dispatchAll>[0]) => { const r = dispatchAll(calls); if (!r.ok) throw new Error(r.error.message); return r.results as { clipId: string; motionId: string }[]; };

beforeEach(() => {
  const base = createDraft({ id: 'd' }), video = (id: string, durationMs: number) => ({ id, type: 'video' as const, name: id, source: { kind: 'file' as const, key: id }, mimeType: 'video/mp4', sizeBytes: 1, durationMs, width: 1280, height: 720, fps: 30, hasAudio: false, codec: '', folder: '', addedAtMs: 0 });
  openDraft({ ...base, canvas: { ...base.canvas, ratio: '16:9', width: 1920, height: 1080 }, assets: { asset_1: video('asset_1', 4000), asset_2: video('asset_2', 600_000) } } as Draft);
  const r = run(call('add_clip', { assetId: 'asset_1' }), call('add_text', { content: '甲', atMs: 0, durationMs: 4000 }));
  host = r[0]!.clipId; text = r[1]!.clipId;
});

describe('画布框选 ↔ 素材坐标', () => {
  it('缩放、旋转、翻转、裁剪后框选，换算到素材再画回来位置不变', () => {
    for (const patch of [{}, { 'transform.scale': 0.6, 'transform.x': 0.1 }, { 'transform.rotation': 24, 'flip.horizontal': true }, { 'crop.left': 0.2, 'crop.bottom': 0.1 }]) {
      const r = dispatchAll([call('set_properties', { clipIds: [host], properties: patch as Record<string, number | boolean> })]);
      if (Object.keys(patch).length) expect(r.ok, JSON.stringify(patch)).toBe(true);
      const clip = find<VideoClip>(host), { committed } = editorStore.getState(), box = clipBox(clip, committed.canvas, pictureSize(committed, clip)), rect = { x: box.cx - 60, y: box.cy - 40, width: 120, height: 90 };
      const corners = sourceToCorners(boxToSource(rect, clip, 1000), clip, 1000, 1000), cx = corners.reduce((s, p) => s + p.x, 0) / 4, cy = corners.reduce((s, p) => s + p.y, 0) / 4;
      expect(cx).toBeCloseTo(rect.x + 60, 1); expect(cy).toBeCloseTo(rect.y + 45, 1);
      expect(Math.hypot(corners[1]!.x - corners[0]!.x, corners[1]!.y - corners[0]!.y)).toBeCloseTo(120, 0);
    }
  });
  it('框超出画面时裁到画面以内；空白处与锁在主轨的片段不能跟随', () => {
    const b = boxToSource({ x: -200, y: -100, width: 400, height: 300 }, find(host), 0);
    expect(b.x - b.width / 2).toBeCloseTo(0); expect(b.width).toBeCloseTo(200 / 1920, 3);
    expect(hostAt({ x: 960, y: 540 }, 500, { clipId: text, maskId: null })?.id).toBe(host);
    expect(hostAt({ x: 960, y: 540 }, 9000, { clipId: text, maskId: null })).toBeNull();
    expect(canFollow(find(text))).toBe(true); expect(canFollow(find(host))).toBe(false);
  });
  it('变速片段按素材时间取画面；长素材只跟踪跟随者出现的一段', () => {
    run(call('set_speed', { clipIds: [host], rate: 2 }));
    const { committed } = editorStore.getState();
    expect(sourceTimeOf(committed, find(host), 500)).toBeCloseTo(1000, 0);
    expect(trackRange(committed, find(host), find(text))).toEqual({ startMs: 0, endMs: 4000 });
    long = run(call('add_clip', { assetId: 'asset_2' }))[0]!.clipId;
    const d = editorStore.getState().committed, big = find<VideoClip>(long), r = trackRange(d, big, { startMs: big.startMs + 100_000, durationMs: 3000 });
    expect(r).toEqual({ startMs: 99_000, endMs: 104_000 });
    expect(sequenceDuration(d)).toBeGreaterThan(600_000);
  });
});

describe('跟随中的画布编辑', () => {
  it('拖到哪里就显示在哪里，自身属性由命令换算', () => {
    const samples = Array.from({ length: 120 }, (_, i) => ({ x: 0.3 + i * 0.002, y: 0.4, width: 0.1 + i * 0.0005, height: 0.1 + i * 0.0005, rotation: 0 }));
    run(call('save_motion', { kind: 'object', assetId: 'asset_1', name: '车', ...encodeObject(samples, { startMs: 0, stepMs: STEP }) }), { name: 'set_follow', params: { clipIds: [text], motionId: '$0.motionId', atMs: 0 } });
    const clip = find<TextClip>(text), moved = shownClip(clip, 2000).transform;
    expect(moved.x).toBeGreaterThan(0.05);
    run(transformCall(clip, { x: 0.25, y: -0.1 }, 2000));
    const after = shownClip(find<TextClip>(text), 2000).transform;
    expect(after.x).toBeCloseTo(0.25, 3); expect(after.y).toBeCloseTo(-0.1, 3); expect(after.scale).toBeCloseTo(moved.scale, 4);
    expect(find<TextClip>(text).transform.x).not.toBeCloseTo(0.25, 2);
    run(transformCall(find(text), { scale: 2 }, 2000));
    expect(shownClip(find<TextClip>(text), 2000).transform.scale).toBeCloseTo(2, 3);
  });
});
