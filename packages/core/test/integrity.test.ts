import { describe, expect, it } from 'vitest';
import { DraftEditor, call, collectAudio, createDraft, parseDraft, serializeDraft, type Draft } from '../src/index.ts';
import { newEditor } from './helpers.ts';

const audible = (d: Draft) => collectAudio(d, 'root').map((s) => [s.startMs, s.endMs, Math.round(s.sourceAt(s.startMs))]).sort((a, b) => a[0]! - b[0]!);

describe('切开并插入时间后，声画字保持同步', () => {
  it('定格：切点之后的字幕、贴纸与联动声音随右半段顺延', () => {
    const t = newEditor(), id = t.run('add_clip', { assetId: t.asset('video', 8000) }).clipId;
    const [early, late] = t.run('add_captions', { captions: [{ startMs: 500, endMs: 1500, text: '前' }, { startMs: 4500, endMs: 5500, text: '后' }] }).clipIds as [string, string];
    const [voice] = t.run('detach_audio', { clipIds: [id], link: true }).audioClipIds as [string];
    t.run('freeze_frame', { clipId: id, atMs: 4000, durationMs: 3000 });
    expect([t.clip(early).startMs, t.clip(late).startMs]).toEqual([500, 7500]);
    expect(t.clip(voice).durationMs).toBe(4000);
    expect(audible(t.draft())).toEqual([[0, 4000, 0], [7000, 11000, 4000]]);
  });
  it('只切开不插入时，其他轨道原地不动', () => {
    const t = newEditor(), id = t.run('add_clip', { assetId: t.asset('video', 8000) }).clipId, text = t.run('add_text', { content: '字', atMs: 5000 }).clipId;
    t.run('split_clips', { clipIds: [id], atMs: 3000 });
    expect(t.clip(text).startMs).toBe(5000);
    // 此后删掉左半段，字幕跟随它所在的右半段
    t.run('delete_clips', { clipIds: [id] });
    expect(t.clip(text).startMs).toBe(2000);
  });
});

describe('剪掉停顿', () => {
  it('跨过剪口的标题、贴纸、滤镜只缩短，不切成两段', () => {
    const t = newEditor();
    t.run('add_clip', { assetId: t.asset('video', 10_000) });
    const title = t.run('add_text', { content: '标题', atMs: 0, durationMs: 4000 }).clipId, filter = t.run('add_filter_clip', { resourceId: 'filter_mono', atMs: 1000, durationMs: 8000 }).clipId;
    t.run('add_keyframes', { clipId: title, keyframes: [{ path: 'opacity', timeMs: 1000, value: 0.2 }, { path: 'opacity', timeMs: 3500, value: 1 }] });
    t.run('delete_ranges', { ranges: [{ startMs: 2000, endMs: 3000 }, { startMs: 5000, endMs: 6000 }] });
    const texts = t.draft().tracks.filter((k) => k.type === 'text').flatMap((k) => k.clips), filters = t.draft().tracks.filter((k) => k.type === 'filter').flatMap((k) => k.clips);
    expect(t.spans(texts)).toEqual([[title, 0, 3000]]);
    expect(t.spans(filters)).toEqual([[filter, 1000, 7000]]);
    expect(t.clip(title).keyframes.opacity!.map((k) => k.timeMs)).toEqual([1000, 2500]);
  });
  it('字幕去掉被剪的词，其余词跟着提前', () => {
    const t = newEditor();
    t.run('add_clip', { assetId: t.asset('video', 10_000) });
    const words = ['大家', '嗯', '你好'].map((text, i) => ({ text, startMs: 1000 + i * 1000, endMs: 1900 + i * 1000 }));
    const [id] = t.run('add_captions', { captions: [{ startMs: 1000, endMs: 4000, text: '大家，嗯，你好', words }] }).clipIds as [string];
    t.run('delete_ranges', { ranges: [{ startMs: 2000, endMs: 3000 }] });
    const caption = t.clip<'text'>(id);
    expect([caption.text.content, caption.startMs, caption.durationMs]).toEqual(['大家，你好', 1000, 2000]);
    expect(caption.caption!.words).toEqual([{ text: '大家', startMs: 0, endMs: 900 }, { text: '你好', startMs: 1000, endMs: 1900 }]);
  });
});

describe('还原音频', () => {
  const split = (link: boolean) => {
    const t = newEditor(), id = t.run('add_clip', { assetId: t.asset('video', 6000) }).clipId;
    t.run('detach_audio', { clipIds: [id], link });
    const { splits } = t.run('split_clips', { atMs: 3000 });
    return { ...t, left: id, right: splits.find((s) => s.leftId === id)!.rightId };
  };
  const whole = [[0, 3000, 0], [3000, 6000, 3000]];
  it.each([false, true])('一起分割后各还各的（联动 %s）', (link) => {
    const a = split(link);
    a.run('restore_audio', { clipIds: [a.left] });
    expect(audible(a.draft())).toEqual(whole);
    a.run('restore_audio', { clipIds: [a.right] });
    expect(audible(a.draft())).toEqual(whole);
    const b = split(link);
    b.run('restore_audio', { clipIds: [b.right] });
    expect(audible(b.draft())).toEqual(whole);
  });
  it('旧草稿中两半声音都记在左段名下时也不丢声音', () => {
    const a = split(false), json = JSON.parse(serializeDraft(a.draft())) as Draft;
    for (const k of json.tracks) for (const c of k.clips) if (c.type === 'audio') c.detachedFrom = a.left;
    for (const side of [a.left, a.right]) {
      const e = new DraftEditor(parseDraft(json));
      expect(e.dispatch('restore_audio', { clipIds: [side] }).ok).toBe(true);
      expect(audible(e.draft)).toEqual(whole);
    }
  });
  it('只切了画面时，收回这一段，其余声音留下', () => {
    const t = newEditor(), id = t.run('add_clip', { assetId: t.asset('video', 6000) }).clipId;
    t.run('detach_audio', { clipIds: [id] });
    t.run('split_clips', { clipIds: [id], atMs: 2000 });
    t.run('restore_audio', { clipIds: [id] });
    expect(audible(t.draft())).toEqual([[0, 2000, 0], [2000, 6000, 2000]]);
  });
});

describe('复合片段', () => {
  it('隔着选中的主轨片段合成后首尾相接，总时长不变', () => {
    const t = newEditor(), ids = [2000, 1000, 3000].map((ms) => t.run('add_clip', { assetId: t.asset('video', ms) }).clipId) as [string, string, string];
    const { clipId, compoundId } = t.run('create_compound', { clipIds: [ids[0], ids[2]] });
    expect(t.clip(clipId).durationMs).toBe(5000);
    expect(t.times(t.draft().compounds[compoundId]!.tracks.find((k) => k.main)!.clips)).toEqual([[0, 2000], [2000, 5000]]);
    expect(t.times()).toEqual([[0, 5000], [5000, 6000]]);
  });
  it('解除后静音与隐藏的轨道保持原样', () => {
    const t = newEditor(), v = t.run('add_clip', { assetId: t.asset('video', 4000) }).clipId, a = t.run('add_clip', { assetId: t.asset('audio', 4000) }), x = t.run('add_text', { content: '隐藏' });
    t.run('update_track', { trackId: a.trackId, muted: true }); t.run('update_track', { trackId: x.trackId, hidden: true });
    const { clipId } = t.run('create_compound', { clipIds: [v, a.clipId, x.clipId] });
    t.run('dissolve_compound', { clipId });
    expect(t.draft().tracks.filter((k) => k.clips.length).map((k) => [k.type, k.muted, k.hidden])).toEqual([['audio', true, false], ['video', false, false], ['text', false, true]]);
    expect(collectAudio(t.draft(), 'root')).toHaveLength(1);
  });
  it('名称过长时返回可纠正的错误，不抛异常', () => {
    const t = newEditor(), id = t.run('add_clip', { assetId: t.asset('video', 1000) }).clipId;
    expect(t.fail('create_compound', { clipIds: [id], name: '长'.repeat(201) }).code).toBe('INVALID_PARAMS');
  });
});

it('滑移内容时，取用同一素材的联动声音一起移动', () => {
  const t = newEditor(), id = t.run('add_clip', { assetId: t.asset('video', 6000), sourceStartMs: 1000, sourceEndMs: 3000 }).clipId;
  const [voice] = t.run('detach_audio', { clipIds: [id], link: true }).audioClipIds as [string];
  t.run('slip_clip', { clipId: id, deltaMs: 700 });
  expect([t.clip<'video'>(id).source.startMs, t.clip<'audio'>(voice).source.startMs]).toEqual([1700, 1700]);
});

it('删除仍在使用的字体要确认，确认后恢复默认字体', () => {
  const t = newEditor(), font = t.run('add_asset', { type: 'font', name: 'f.woff2', source: { kind: 'file', key: 'font' } }).assetId;
  const id = t.run('add_text', { content: '字', style: { fontId: font } }).clipId;
  t.run('set_cover', { timeMs: 0, texts: [{ content: '封面', style: { fontId: font } }] });
  expect(t.fail('remove_asset', { assetIds: [font] }).code).toBe('IN_USE');
  t.run('remove_asset', { assetIds: [font], force: true });
  expect(t.clip<'text'>(id).text.style.fontId).toBe('font_sans');
  expect(t.draft().cover?.overlays).toHaveLength(1);
  expect(serializeDraft(t.draft())).not.toContain(font);
});

describe('打开来路不一的草稿', () => {
  it('nextId 缺失或偏小时补到已用序号之后', () => {
    const t = newEditor(), assetId = t.asset('video', 3000);
    t.run('add_clip', { assetId }); t.run('add_text', { content: '一' });
    const { nextId: _, ...json } = JSON.parse(serializeDraft(t.draft())) as Draft;
    for (const input of [json, { ...json, nextId: 2 }]) {
      const e = new DraftEditor(parseDraft(input));
      expect(e.run([call('add_text', { content: '二' }), call('add_asset', { type: 'image', name: 'i', source: { kind: 'file', key: 'new' } })]).ok).toBe(true);
      expect(Object.keys(e.draft.assets)).toHaveLength(2);
      expect(e.draft.assets[assetId]!.type).toBe('video');
    }
  });
  it('名称过长时截短，而不是打不开', () => {
    expect(parseDraft({ ...createDraft({ id: 'd' }), name: '名'.repeat(300) }).name).toHaveLength(200);
  });
});

it('上千个片段一起删除、移动、复制仍然跟手', () => {
  const editor = new DraftEditor(createDraft({ id: 'd' }));
  editor.dispatch('add_captions', { captions: Array.from({ length: 1500 }, (_, i) => ({ startMs: i * 1500, endMs: i * 1500 + 1400, text: `第${i}句` })) });
  const ids = editor.draft.tracks.flatMap((t) => t.clips.map((c) => c.id));
  const time = (run: () => { ok: boolean }) => { const t0 = Date.now(); expect(run().ok).toBe(true); const ms = Date.now() - t0; editor.undo(); return ms; };
  // 平方级的旧实现分别要 5 秒以上；阈值留足余量，只防退化
  expect(time(() => editor.dispatch('move_clips', { moves: ids.map((clipId, i) => ({ clipId, startMs: i * 1500 + 300 })) }))).toBeLessThan(1500);
  expect(time(() => editor.dispatch('duplicate_clips', { clipIds: ids }))).toBeLessThan(2500);
  expect(time(() => editor.dispatch('delete_clips', { clipIds: ids }))).toBeLessThan(1000);
  expect(time(() => editor.dispatch('delete_clips', { clipIds: ids.filter((_, i) => i % 2), ripple: true }))).toBeLessThan(1500);
});
