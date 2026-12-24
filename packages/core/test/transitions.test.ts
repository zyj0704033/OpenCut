import { describe, expect, it } from 'vitest';
import {
  DraftEditor, buildScene, call, catalog, clipBeats, clipEnd, collectAudio, createDraft, evaluateClip, mainTrack, parseDraft, projectTemplateDuration, replacedAnimations, runQuery, serializeDraft, summarizeDraft,
  type Clip, type RawCall,
} from './deps.ts';
import { newEditor } from './helpers.ts';
import fixture from './fixtures/draft-v1.json';

/** 两段各取素材 1–5 秒，前后各留 1 秒余量 */
function pair(options: { handle?: boolean } = {}) {
  const t = newEditor(), handle = options.handle ?? true, cut = handle ? { sourceStartMs: 1000, sourceEndMs: 5000 } : {};
  const [a, b] = [t.asset('video', handle ? 6000 : 4000), t.asset('video', handle ? 6001 : 4000, handle ? {} : { name: 'b' })].map((assetId) => t.run('add_clip', { assetId, ...cut }).clipId) as [string, string];
  return { ...t, a, b };
}

describe('动画与转场相邻', () => {
  it('紧邻转场的一侧不播放动画，另一侧照常；删除转场后恢复', () => {
    const t = pair();
    for (const id of [t.a, t.b]) { t.run('set_animation', { clipIds: [id], slot: 'in', resourceId: 'anim_fade_in', durationMs: 1000 }); t.run('set_animation', { clipIds: [id], slot: 'out', resourceId: 'anim_fade_out', durationMs: 1000 }); }
    const slots = (timeMs: number) => buildScene(t.draft(), 'root', timeMs).items.flatMap((i) => (i.kind === 'layer' ? [i.layer] : [i.from, i.to])).map((l) => l.animations.map((x) => x.slot).join());
    expect([slots(3900), slots(4100)]).toEqual([['out'], ['in']]);
    t.run('add_transition', { clipIds: [t.a], resourceId: 'transition_dissolve', durationMs: 1000 });
    // 转场中两段画面都完整可见，转场前后也不会突然淡出或重新淡入
    for (const ms of [3200, 3600, 3900, 4100, 4400, 4600]) expect(slots(ms).join(''), `${ms}`).toBe('');
    expect([slots(100), slots(7900)]).toEqual([['in'], ['out']]);
    expect(replacedAnimations(mainTrack(t.draft()).clips, 0)).toEqual({ in: false, out: true });
    expect(t.clip<'video'>(t.a).animations.out).not.toBeNull();
    t.run('remove_transitions', { clipIds: [t.a] });
    expect(slots(3900)).toEqual(['out']);
  });
  it('让位后循环动画补满空出的时间', () => {
    const t = pair(), loop = catalog.list('animation').find((r) => r.slot === 'loop' && r.target === 'picture')!;
    t.run('set_animation', { clipIds: [t.a], slot: 'out', resourceId: 'anim_fade_out', durationMs: 1000 });
    t.run('set_animation', { clipIds: [t.a], slot: 'loop', resourceId: loop.id });
    t.run('add_transition', { clipIds: [t.a], resourceId: 'transition_dissolve', durationMs: 400 });
    const item = buildScene(t.draft(), 'root', 3500).items[0]!;
    expect(item.kind === 'layer' && item.layer.animations.map((x) => x.slot)).toEqual(['loop']);
  });
});

describe('转场中的原声', () => {
  const mix = (t: ReturnType<typeof newEditor>, crossfade = true) => collectAudio(t.draft(), 'root', { crossfade });
  it('两侧都有余量：在整个转场内等响度交叉，素材连续', () => {
    const t = pair();
    t.run('set_properties', { clipIds: [t.a, t.b], properties: { 'audio.fadeInMs': 500, 'audio.fadeOutMs': 500 } });
    t.run('add_transition', { clipIds: [t.a], resourceId: 'transition_dissolve', durationMs: 1000 });
    const [x, y] = mix(t) as [ReturnType<typeof mix>[0], ReturnType<typeof mix>[0]];
    expect([x.startMs, x.endMs, y.startMs, y.endMs]).toEqual([0, 4500, 3500, 8000]);
    expect([x.sourceAt(4500), y.sourceAt(3500)]).toEqual([5500, 500]);
    for (const ms of [3500, 3700, 4000, 4250, 4499]) expect(x.gainAt(ms) ** 2 + y.gainAt(ms) ** 2).toBeCloseTo(1, 6);
    expect([x.gainAt(3400), y.gainAt(4600)]).toEqual([1, 1]);
    // 远离转场的一侧保留自己的淡入淡出
    expect([x.gainAt(250), y.gainAt(7750)]).toEqual([0.5, 0.5]);
    // 分析内容时不延伸
    expect(mix(t, false).map((s) => [s.startMs, s.endMs])).toEqual([[0, 4000], [4000, 8000]]);
    t.run('update_transition', { clipId: t.a, audioCrossfade: false });
    expect(mix(t).map((s) => [s.startMs, s.endMs])).toEqual([[0, 4000], [4000, 8000]]);
    expect(summarizeDraft(t.draft())).toContain('原声直切');
    // 换一种转场时沿用原设置
    t.run('add_transition', { clipIds: [t.a], resourceId: 'transition_whip' });
    expect(t.clip<'video'>(t.a).transition!.audioCrossfade).toBe(false);
  });
  it('没有余量时直接切换；只有一侧有余量时只在余量内淡化', () => {
    const t = pair({ handle: false });
    t.run('add_transition', { clipIds: [t.a], resourceId: 'transition_dissolve', durationMs: 1000 });
    expect(mix(t).map((s) => [s.startMs, s.endMs, s.gainAt(4000)])).toEqual([[0, 4000, 1], [4000, 8000, 1]]);
    t.run('trim_clip', { clipId: t.a, endMs: 3000 });
    const [x, y] = mix(t);
    expect([x!.endMs, y!.startMs]).toEqual([3500, 3000]);
    expect(y!.gainAt(3000)).toBe(0); expect(x!.gainAt(3000)).toBe(1); expect(y!.gainAt(3500)).toBeCloseTo(1);
  });
  it('同一素材刚分割开的两段：叠加后与原声一致', () => {
    const t = newEditor(), a = t.run('add_clip', { assetId: t.asset('video', 8000) }).clipId;
    t.run('set_speed', { clipIds: [a], rate: 1.5 });
    t.run('split_clips', { clipIds: [a], atMs: 2500 });
    t.run('add_transition', { clipIds: [a], resourceId: 'transition_dissolve', durationMs: 1000 });
    const [x, y] = mix(t);
    expect([x!.endMs, y!.startMs]).toEqual([3000, 2000]);
    for (const ms of [2000, 2300, 2500, 2900]) { expect(x!.gainAt(ms) + y!.gainAt(ms)).toBeCloseTo(1, 6); expect(Math.abs(x!.sourceAt(ms) - y!.sourceAt(ms))).toBeLessThan(2); }
  });
  it('变速、倒放、单侧无声、复合片段', () => {
    const t = pair();
    t.run('set_speed', { clipIds: [t.a], rate: 2 });
    t.run('set_reversed', { clipIds: [t.b], reversed: true });
    t.run('add_transition', { clipIds: [t.a], resourceId: 'transition_dissolve', durationMs: 800 });
    let [x, y] = mix(t);
    // 前段 2 倍速：余量 1 秒素材只够 0.5 秒；后段倒放：开头之前的余量来自素材末尾
    expect([x!.endMs, x!.sourceAt(x!.endMs), y!.startMs, y!.sourceAt(1600)]).toEqual([2400, 5800, 1600, 5400]);
    t.run('set_properties', { clipIds: [t.b], properties: { 'audio.muted': true } });
    x = mix(t).find((s) => s.clip.id === t.a); y = undefined;
    expect(x!.gainAt(1600)).toBe(1); expect(x!.gainAt(2399)).toBeLessThan(0.01);
    const u = pair(); u.run('add_transition', { clipIds: [u.a], resourceId: 'transition_dissolve', durationMs: 1000 });
    const compound = u.run('create_compound', { clipIds: [u.a, u.b] }).clipId;
    u.run('set_speed', { clipIds: [compound], rate: 2 });
    expect(mix(u).map((s) => [s.startMs, s.endMs])).toEqual([[0, 2250], [1750, 4000]]);
  });
});

describe('旧草稿', () => {
  const v1 = fixture as Record<string, any>;
  it('第 1 版示例工程可打开，内容不丢', () => {
    expect(v1.schemaVersion).toBe(1);
    const draft = parseDraft(v1), old = v1.tracks.flatMap((t: { clips: object[] }) => t.clips) as Record<string, any>[], now = draft.tracks.flatMap((t) => t.clips);
    expect(draft.schemaVersion).toBe(2);
    expect(now.map((c) => [c.id, c.startMs, c.durationMs])).toEqual(old.map((c) => [c.id, c.startMs, c.durationMs]));
    const masked = old.filter((c) => c.mask);
    expect(masked.length).toBe(2);
    for (const c of masked) {
      const next = now.find((x) => x.id === c.id) as Extract<Clip, { type: 'video' }>, [m] = next.masks;
      expect(m).toMatchObject({ ...c.mask, mode: 'add', enabled: true, opacity: 1, follow: null });
      expect(Object.keys(c.keyframes).filter((k) => k.startsWith('mask.')).length).toBeGreaterThan(0);
      for (const path of Object.keys(c.keyframes)) expect(next.keyframes[path.replace(/^mask\./, `masks.${m!.id}.`)]).toEqual(c.keyframes[path]);
      expect(evaluateClip(next, 300).masks[0]).not.toEqual(m);
    }
    // 新 ID 不与已有的冲突，声音与原来一致
    expect(draft.nextId).toBe(v1.nextId + 2);
    expect(now.filter((c) => 'transition' in c && c.transition).every((c) => 'transition' in c && c.transition!.audioCrossfade === false)).toBe(true);
    expect(collectAudio(draft, 'root', { crossfade: true }).map((s) => [s.startMs, s.endMs])).toEqual(collectAudio(draft).map((s) => [s.startMs, s.endMs]));
    expect(parseDraft(serializeDraft(draft))).toEqual(draft);
    const editor = new DraftEditor(draft);
    expect(editor.dispatch('add_mask', { clipIds: [masked[0]!.id], mask: { resourceId: 'mask_star' } }).ok).toBe(true);
  });
});

describe('配乐节拍', () => {
  const beatsOf = (t: ReturnType<typeof newEditor>) => Object.values(t.draft().assets).filter((a) => a.source.kind === 'resource').map((a) => a.analysis?.beatsMs?.length ?? 0);
  it('不论从哪条命令加入都带节拍；缺失的会补上', () => {
    const source = { kind: 'resource', resourceId: 'music_edm_drop' } as const;
    const a = newEditor(); a.run('add_clip', { assetId: 'music_edm_drop' });
    const b = newEditor(); b.run('add_asset', { type: 'audio', name: '随便', source });
    const c = newEditor(), voice = c.run('add_clip', { assetId: c.asset('audio', 9000) }).clipId; c.run('replace_clip_asset', { clipId: voice, assetId: 'music_edm_drop' });
    const d = newEditor(); d.run('paste_clips', { clipboard: JSON.parse(JSON.stringify({ items: [{ clip: a.draft().tracks[0]!.clips[0], main: false, trackType: 'audio', trackOrder: 0 }], assets: a.draft().assets, compounds: {} })), atMs: 0 });
    const expected = beatsOf(a);
    expect(expected[0]).toBeGreaterThan(100);
    for (const t of [b, c, d]) expect(beatsOf(t)).toEqual(expected);
    // 旧草稿里没有节拍的同一首配乐
    const json = JSON.parse(serializeDraft(a.draft())); for (const asset of Object.values(json.assets) as { analysis?: unknown }[]) delete asset.analysis;
    const editor = new DraftEditor(parseDraft(json));
    editor.dispatch('add_clip', { assetId: 'music_edm_drop', atMs: 70_000 });
    expect(Object.values(editor.draft.assets)[0]!.analysis?.beatsMs).toHaveLength(expected[0]!);
    expect(summarizeDraft(a.draft())).toContain(`128BPM ${expected[0]}拍`);
  });
  it('踩点缺省用自带节拍，返回时间线时刻', () => {
    const t = newEditor(), id = t.run('add_clip', { assetId: 'music_edm_drop', atMs: 1000, sourceStartMs: 1875, durationMs: 4000 }).clipId;
    expect(clipBeats(t.draft(), t.clip<'audio'>(id)).slice(0, 3)).toEqual([1000, 1469, 1938]);
    expect(t.run('set_beats', { clipId: id, every: 4 }).atMs).toEqual([1000, 2875, 4750]);
    t.run('set_beats', { clipId: id, beatsMs: [] });
    expect(t.clip<'audio'>(id).beatsMs).toEqual([]);
    const voice = t.run('add_clip', { assetId: t.asset('audio', 5000) }).clipId;
    expect(t.fail('set_beats', { clipId: voice }).hint).toContain('mark_beats');
  });
});

describe('成片模板', () => {
  it('可搜索，每个都能用一条命令套用，一次撤销', () => {
    const found = runQuery(createDraft({ id: 'x' }), 'search_resources', { kind: 'projectTemplate', text: '旅行' }, catalog) as { ok: true; result: { id: string; slots: string[]; durationMs: number }[] };
    expect(found.result[0]).toMatchObject({ id: 'project_travel', ratio: '16:9', music: 'music_acoustic_travel' });
    expect(found.result[0]!.slots.length).toBeGreaterThan(5);
    const list = catalog.list('projectTemplate');
    expect(list.length).toBe(12);
    for (const r of list) {
      const t = newEditor(), images = [t.asset('image', 0), t.asset('image', 0, { name: '2' })], before = t.editor.history.position;
      const out = t.run('apply_project_template', { templateId: r.id });
      expect(out).toEqual({ shots: r.slots.length, durationMs: projectTemplateDuration(r, catalog) });
      const main = t.main();
      expect(main).toHaveLength(r.slots.length);
      expect(Math.abs(clipEnd(main.at(-1)!) - out.durationMs)).toBeLessThan(40);
      expect(main.map((c) => 'assetId' in c && images.indexOf(c.assetId)).slice(0, 3)).toEqual([0, 1, 0]);
      t.editor.undo();
      expect([t.editor.history.position, t.main().length]).toEqual([before, 0]);
    }
  });
  it('可与其他命令同批执行；缺素材时说明原因', () => {
    const t = newEditor();
    expect(t.fail('apply_project_template', { templateId: 'project_travel' }).hint).toContain('add_asset');
    const image = t.asset('image', 0), calls: RawCall[] = [call('add_text', { content: '开头' }), call('apply_project_template', { templateId: 'project_food', assetIds: [image] }), { name: 'set_properties', params: { clipIds: ['$0.clipId'], properties: { opacity: 0.5 } } }];
    const r = t.editor.run(calls);
    expect(r.ok && r.results.length).toBe(3);
    expect(t.fail('apply_project_template', { templateId: 'project_nope' }).hint).toContain('project_travel');
  });
});
