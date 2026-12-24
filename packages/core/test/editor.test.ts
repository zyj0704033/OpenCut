import { describe, expect, it } from 'vitest';
import { DraftEditor, buildScene, call, catalog, collectAudio, commandList, createDraft, diffDrafts, encodeCamera, encodeObject, evaluateGain, getToolDefinitions, parseDraft, runQuery, serializeDraft, summarizeDraft, clipBox, snapRange, collectSnapPoints, activeAnimations, checkDraft, type Draft } from './deps.ts';
import { newEditor } from './helpers.ts';

describe('批量、试运行、撤销', () => {
  it('整批原子，引用前面结果，一次撤销', () => {
    const t = newEditor();
    const assetId = t.asset('video', 5000);
    const before = t.draft();
    const bad = t.editor.run([call('add_clip', { assetId }), call('add_clip', { assetId: 'asset_x' })]);
    expect(bad.ok ? null : bad.error).toMatchObject({ code: 'NOT_FOUND', commandIndex: 1, command: 'add_clip', path: 'commands[1].params.assetId' });
    expect(t.draft()).toBe(before);
    const good = t.editor.run([
      call('add_clip', { assetId }), { name: 'set_properties', params: { clipIds: ['$0.clipId'], properties: { opacity: 0.5 } } },
      call('add_text', { content: 'a' }), { name: 'set_properties', params: { clipIds: ['$2.clipId'], properties: { 'transform.y': 0.2 } } },
    ], { origin: 'ai', label: '开场' });
    expect(good.ok).toBe(true);
    expect(t.main()[0]).toMatchObject({ opacity: 0.5 });
    expect(t.editor.history.entries.at(-1)).toMatchObject({ origin: 'ai', label: '开场' });
    t.editor.undo();
    expect(t.draft().tracks).toEqual(before.tracks);
    expect(t.draft().nextId).toBeGreaterThan(before.nextId);
    t.editor.redo();
    expect(t.main()).toHaveLength(1);
    expect(t.editor.canRedo).toBe(false);
  });
  it('同一批次内可继续修改刚复制或分离出来的片段', () => {
    const t = newEditor();
    const assetId = t.asset('video', 5000);
    const r = t.editor.run([
      call('add_clip', { assetId }), { name: 'detach_audio', params: { clipIds: ['$0.clipId'] } },
      { name: 'set_properties', params: { clipIds: ['$1.audioClipIds.0'], properties: { 'audio.volume': 0.3 } } },
      { name: 'duplicate_clips', params: { clipIds: ['$0.clipId'] } }, { name: 'set_properties', params: { clipIds: ['$3.clipIds.0'], properties: { 'transform.x': 0.3 } } },
      { name: 'create_compound', params: { clipIds: ['$0.clipId'] } }, { name: 'set_properties', params: { clipIds: ['$0.clipId'], properties: { 'transform.x': 0.1 } } },
    ]);
    expect(r).toMatchObject({ ok: true });
  });
  it('试运行不提交，给出变化说明', () => {
    const t = newEditor();
    const assetId = t.asset('video', 5000);
    const before = t.draft();
    const r = t.editor.dispatch('add_clip', { assetId }, { dryRun: true });
    expect(t.draft()).toBe(before);
    expect(r.ok && r.changes.map((c) => [c.kind, c.entity])).toEqual([['added', 'clip']]);
    t.run('add_clip', { assetId });
    const x = t.editor.dispatch('set_properties', { clipIds: [t.main()[0]!.id], properties: { 'transform.scale': 1.5 } });
    expect(x.ok && x.changes[0]).toMatchObject({ fields: ['transform.scale'], text: expect.stringContaining('transform.scale 1→1.5'), summary: expect.stringContaining('缩放 100% → 150%') });
  });
  it('mergeKey 合并连续微调', () => {
    let now = 0;
    const t = newEditor({ now: () => now });
    const { clipId } = t.run('add_text', { content: 'a' });
    const n = t.editor.history.position;
    for (let i = 1; i <= 5; i++) { now += 100; t.editor.dispatch('set_properties', { clipIds: [clipId], properties: { opacity: i / 10 } }, { mergeKey: 'op' }); }
    expect(t.editor.history.position).toBe(n + 1);
    now += 5000;
    t.editor.dispatch('set_properties', { clipIds: [clipId], properties: { opacity: 0.9 } }, { mergeKey: 'op' });
    expect(t.editor.history.position).toBe(n + 2);
    t.editor.goTo(n);
    expect(t.clip<'text'>(clipId).opacity).toBe(1);
  });
});

describe('场景求值', () => {
  it('转场取余量、动画进度、特效层级', () => {
    const t = newEditor();
    const a = t.run('add_clip', { assetId: t.asset('video', 5000), sourceEndMs: 3000 }).clipId;
    t.run('add_clip', { assetId: t.asset('video', 6000), sourceStartMs: 1000 });
    t.run('add_transition', { clipIds: [a], resourceId: 'transition_dissolve', durationMs: 1000 });
    t.run('add_effect_clip', { resourceId: 'effect_blur', atMs: 0, durationMs: 5000 });
    const scene = buildScene(t.draft(), 'root', 3200);
    expect(scene.items.map((i) => i.kind)).toEqual(['transition', 'layer']);
    const item = scene.items[0]!;
    if (item.kind !== 'transition') throw new Error();
    expect(item.progress).toBeCloseTo(0.7);
    expect([item.from.sourceMs, item.to.sourceMs]).toEqual([3200, 1200]);
    const early = buildScene(t.draft(), 'root', 2600).items[0]!;
    expect(early.kind === 'transition' && early.to.sourceMs).toBe(600);
    expect(buildScene(t.draft(), 'root', 2400).items[0]!.kind).toBe('layer');
  });
  it('帧时刻换算到素材时刻不丢精度', () => {
    const t = newEditor();
    t.run('add_clip', { assetId: t.asset('video', 5000) });
    const scene = buildScene(t.draft(), 'root', 33);
    expect(scene.items[0]!.kind === 'layer' && scene.items[0]!.layer.sourceMs).toBeCloseTo(33.333, 2);
  });
  it('入出场动画过长时压缩，循环夹在中间', () => {
    const t = newEditor();
    const id = t.run('add_text', { content: 'x', durationMs: 1000 }).clipId;
    t.run('set_animation', { clipIds: [id], slot: 'in', resourceId: 'text_anim_typewriter', durationMs: 1000 });
    t.run('set_animation', { clipIds: [id], slot: 'out', resourceId: 'text_anim_fade_out', durationMs: 1000 });
    expect(activeAnimations(t.clip(id), 250)).toMatchObject([{ slot: 'in', progress: 0.5, durationMs: 500 }]);
    expect(activeAnimations(t.clip(id), 750)).toMatchObject([{ slot: 'out', progress: 0.5 }]);
  });
  it('复合片段递归', () => {
    const t = newEditor();
    const a = t.run('add_clip', { assetId: t.asset('video', 5000) }).clipId;
    const { clipId } = t.run('create_compound', { clipIds: [a] });
    t.run('set_speed', { clipIds: [clipId], rate: 2 });
    const layer = buildScene(t.draft(), 'root', 1000).items[0]!;
    const child = layer.kind === 'layer' ? layer.layer.children!.items[0]! : null;
    expect(child?.kind === 'layer' && child.layer.sourceMs).toBe(2000);
  });
  it('音量包络', () => {
    const t = newEditor();
    const id = t.run('add_clip', { assetId: t.asset('audio', 4000), atMs: 0 }).clipId;
    t.run('set_properties', { clipIds: [id], properties: { 'audio.fadeInMs': 1000, 'audio.volume': 2 } });
    expect([0, 500, 1000, 4000].map((ms) => evaluateGain(t.clip<'audio'>(id), ms))).toEqual([0, 1, 2, 2]);
  });
});

describe('几何与吸附', () => {
  it('裁剪后重新适配画布', () => {
    const t = newEditor();
    const id = t.run('add_clip', { assetId: t.asset('video', 1000) }).clipId;
    t.run('set_properties', { clipIds: [id], properties: { 'crop.left': 0.5, 'transform.x': 0.25 } });
    expect(clipBox(t.clip<'video'>(id), t.draft().canvas, { width: 1920, height: 1080 })).toEqual({ cx: 1440, cy: 540, width: 960, height: 1080, rotation: 0 });
  });
  it('时间吸附', () => {
    const t = newEditor();
    t.run('add_text', { content: 'x', atMs: 2000, durationMs: 1000 });
    const points = collectSnapPoints(t.draft(), { playheadMs: 5000 });
    expect(points.map((p) => p.ms)).toEqual([0, 2000, 3000, 5000]);
    expect(snapRange(1040, 1000, points, 80)).toMatchObject({ startMs: 1000 });
    expect(snapRange(1200, 500, points, 80).snap).toBeNull();
  });
});

describe('面向 AI 的出口', () => {
  it('所有工具都有合法 JSON Schema 和说明', () => {
    const tools = getToolDefinitions();
    expect(tools.length).toBeGreaterThan(60);
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z_]{3,64}$/);
      expect(tool.inputSchema.type).toBe('object');
      expect(tool.description.length).toBeGreaterThan(5);
    }
    expect(new Set(commandList.map((c) => c.name)).size).toBe(commandList.length);
    expect(JSON.stringify(tools).length).toBeLessThan(120_000);
  });
  it('摘要与查询', () => {
    const t = newEditor();
    const id = t.run('add_clip', { assetId: t.asset('video', 5000) }).clipId;
    t.run('set_filter', { clipIds: [id], resourceId: 'filter_mono' });
    const text = summarizeDraft(t.draft(), { catalog });
    expect(text).toContain(`${id} 0-5000 video`);
    expect(text).toContain('filter_mono(黑白)');
    const found = runQuery(t.draft(), 'search_resources', { kind: 'filter', text: '复古胶片感' }, catalog);
    expect(found.ok && (found.result as { id: string }[])[0]!.id).toBe('filter_warm_film');
    expect(runQuery(t.draft(), 'list_properties', { clipId: id, group: 'audio' }, catalog).ok).toBe(true);
  });
});

describe('存取与迁移', () => {
  it('往返一致，拒绝更新版本和损坏数据，旧版本可打开', () => {
    const t = newEditor();
    t.run('add_text', { content: 'x' });
    const json = serializeDraft(t.draft());
    expect(parseDraft(json)).toEqual(t.draft());
    expect(() => parseDraft(json.replace(/"schemaVersion":\d+/, '"schemaVersion":99'))).toThrow('更新的版本');
    expect(() => parseDraft('{')).toThrow('JSON');
    expect(() => parseDraft({ ...t.draft(), tracks: [] })).toThrow('主轨');
    const { schemaVersion: _v, settings: _s, ...old } = t.draft();
    expect(parseDraft(old)).toEqual(t.draft());
  });
});

describe('随机编辑', () => {
  it('任意命令序列后草稿都合法，可完整撤销', () => {
    let seed = 20240607;
    // mulberry32：低位也足够随机，且失败可复现
    const rnd = (n: number) => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % n; };
    for (let round = 0; round < 12; round++) {
      const editor = new DraftEditor(createDraft({ id: 'd', fps: [24, 30, 60][round % 3]! }));
      const add = (type: 'video' | 'audio' | 'image', durationMs: number) => editor.dispatch('add_asset', { type, name: type, source: { kind: 'file', key: type + durationMs }, durationMs, width: 640, height: 360, hasAudio: true });
      add('video', 7321); add('video', 2017); add('audio', 5003); add('image', 0);
      const assets = Object.keys(editor.draft.assets), target = 'motion_7';
      editor.dispatch('save_motion', { kind: 'camera', assetId: assets[0]!, ...encodeCamera(Array.from({ length: 200 }, () => ({ x: rnd(100) / 5000, y: rnd(100) / 5000 - 0.01, rotation: rnd(3) - 1, scale: 1 })), { startMs: 0, stepMs: 33.37 }) });
      expect(editor.dispatch('save_motion', { kind: 'object', assetId: assets[0]!, ...encodeObject(Array.from({ length: 150 }, (_, i) => ({ x: i / 150, y: 0.5, width: 0.1 + i / 500, height: 0.2, rotation: i })), { startMs: 1000, stepMs: 33.37 }) })).toMatchObject({ ok: true, result: { motionId: 'motion_7' } });
      const start = editor.draft, position = editor.history.position;
      let applied = 0;
      for (let i = 0; i < 150; i++) {
        const clips = [...editor.draft.tracks, ...Object.values(editor.draft.compounds).flatMap((c) => c.tracks)].flatMap((k) => k.clips);
        const any = () => clips[rnd(Math.max(1, clips.length))]?.id ?? 'none';
        const at = rnd(15000);
        const track = [undefined, 'main', 'new', 'overlay'][rnd(4)];
        const conflict = (['newTrack', 'push', 'overwrite', 'error'] as const)[rnd(4)]!;
        const calls = [
          () => call('add_clip', { assetId: assets[rnd(4)]!, atMs: at, conflict, ...(track ? { trackId: track } : {}) }),
          () => call('add_text', { content: '文字', atMs: at }),
          () => call('split_clips', { atMs: at }),
          () => call('split_clips', { clipIds: [any()], atMs: at }),
          () => call('trim_clip', { clipId: any(), startMs: at, ripple: rnd(2) === 0 }),
          () => call('trim_clip', { clipId: any(), endMs: at, ripple: rnd(2) === 0 }),
          () => call('move_clips', { moves: [{ clipId: any(), startMs: at, ...(track && track !== 'overlay' ? { trackId: track } : {}) }], conflict }),
          () => call('move_clips', { moves: [{ clipId: any(), startMs: at }, { clipId: any(), startMs: at + 500 }], conflict }),
          () => call('delete_clips', { clipIds: [any()], ripple: rnd(2) === 0 }),
          () => call('delete_ranges', { ranges: [{ startMs: at, endMs: at + 400 }, { startMs: at + 900, endMs: at + 1300 }], audio: rnd(2) ? 'all' : 'linked' }),
          () => call('set_speed', { clipIds: [any()], ...(rnd(2) ? { rate: 0.3 + rnd(40) / 10 } : { presetId: 'speed_hero' }) }),
          () => call('set_reversed', { clipIds: [any()], reversed: rnd(2) === 0 }),
          () => call('freeze_frame', { clipId: any(), atMs: at }),
          () => call('detach_audio', { clipIds: [any()], link: rnd(2) === 0 }),
          () => call('duplicate_clips', { clipIds: [any(), any()] }),
          () => call('create_compound', { clipIds: [any(), any()] }),
          () => call('dissolve_compound', { clipId: any() }),
          () => call('add_transition', { all: true, resourceId: 'transition_dissolve' }),
          () => call('link_clips', { clipIds: [any(), any()] }),
          () => call('set_settings', { mainMagnetic: rnd(3) > 0, linkage: rnd(3) > 0 }),
          () => call('set_canvas', { fps: [24, 25, 30, 60][rnd(4)]! }),
          () => call('add_mask', { clipIds: [any()], mask: { resourceId: 'mask_circle', mode: rnd(2) ? 'add' : 'subtract' } }),
          () => call('add_keyframes', { clipId: any(), keyframes: [{ path: 'masks.0.x', timeMs: 0, value: rnd(3) }] }),
          () => call('set_stabilization', { clipIds: [any()], strength: rnd(11) / 10 }),
          () => call('set_follow', { clipIds: [any()], motionId: target, atMs: at, scale: rnd(2) > 0, rotation: rnd(2) > 0 }),
          () => { const id = any(), masks = clips.find((c) => c.id === id) as { masks?: { id: string }[] } | undefined; return call('set_follow', { clipIds: [id], maskId: masks?.masks?.[0]?.id ?? 'none', motionId: target, place: rnd(2) ? 'cover' : 'keep' }); },
          () => call('copy_attributes', { fromClipId: any(), toClipIds: [any()], groups: ['mask', 'beauty', 'transform'] }),
          () => call('set_animation', { clipIds: [any()], slot: rnd(2) ? 'in' : 'out', resourceId: rnd(2) ? 'anim_fade_in' : 'anim_fade_out' }),
        ][rnd(28)]!();
        const before = editor.draft;
        const r = editor.run([calls]);
        if (r.ok) { applied++; const problem = checkDraft(editor.draft); if (problem) throw new Error(`${JSON.stringify(calls)} → ${problem}`); buildScene(editor.draft, 'root', at); collectAudio(editor.draft, 'root', { crossfade: true }).forEach((s) => { const g = s.gainAt((s.startMs + s.endMs) / 2), f = s.sourceAt(s.startMs); if (!(g >= 0) || !(f > -40)) throw new Error(`${JSON.stringify(calls)} → 声音 ${s.id} 增益 ${g} 起点 ${f}`); }); expect(Array.isArray(r.changes)).toBe(true); }
        else { expect(editor.draft).toBe(before); if (r.error.code === 'INVALID_RESULT') throw new Error(`${JSON.stringify(calls)} → ${r.error.message}`); }
      }
      expect(applied).toBeGreaterThan(30);
      const end = editor.draft;
      expect(parseDraft(serializeDraft(end))).toEqual(end);
      editor.goTo(position);
      expect({ ...editor.draft, nextId: 0 } as Draft).toEqual({ ...start, nextId: 0 });
      editor.goTo(editor.history.entries.length);
      expect(diffDrafts(end, editor.draft)).toEqual([]);
    }
  }, 60_000);
  it('千级片段下单条命令足够快', () => {
    const editor = new DraftEditor(createDraft({ id: 'd' }));
    editor.dispatch('add_asset', { type: 'video', name: 'v', source: { kind: 'file', key: 'k' }, durationMs: 60000 });
    editor.dispatch('add_captions', { captions: Array.from({ length: 1000 }, (_, i) => ({ startMs: i * 1000, endMs: i * 1000 + 900, text: `第${i}句` })) });
    editor.dispatch('add_clip', { assetId: Object.keys(editor.draft.assets)[0]! });
    const id = editor.draft.tracks.find((t) => t.main)!.clips[0]!.id;
    const t0 = Date.now();
    for (let i = 0; i < 30; i++) editor.dispatch('trim_clip', { clipId: id, endMs: 1000 + i * 33 }, { dryRun: true });
    const each = (Date.now() - t0) / 30;
    expect(each, '每次裁剪预览的毫秒数').toBeLessThan(40);
  });
});
