import { describe, expect, it } from 'vitest';
import { call } from '../src/index.ts';
import { copyClips, collectAudio, sequenceDuration, trimBounds, clipToSourceTime, evaluateProperty } from './deps.ts';
import { newEditor } from './helpers.ts';

/** 三段视频 5s/3s/4s 依次在主轨 */
function three() {
  const t = newEditor();
  const [a1, a2, a3] = [t.asset('video', 5000), t.asset('video', 3000), t.asset('video', 4000)];
  const ids = [a1, a2, a3].map((assetId) => t.run('add_clip', { assetId }).clipId) as [string, string, string];
  return { ...t, ids, assets: [a1, a2, a3] as const };
}

describe('添加与主轨磁吸', () => {
  it('视频依次追加，atMs 插入到最近边界', () => {
    const t = three();
    expect(t.times()).toEqual([[0, 5000], [5000, 8000], [8000, 12000]]);
    const id = t.run('add_clip', { assetId: t.assets[1], atMs: 5200 }).clipId;
    expect(t.main().map((c) => c.id)).toEqual([t.ids[0], id, t.ids[1], t.ids[2]]);
    expect(sequenceDuration(t.draft())).toBe(15000);
  });
  it('首个素材决定原始比例画布', () => {
    const t = newEditor();
    t.run('add_clip', { assetId: t.asset('video', 1000, { width: 1080, height: 1920 }) });
    expect(t.draft().canvas).toMatchObject({ width: 1080, height: 1920 });
  });
  it('音频进音频轨且在主轨之下，重叠时换轨；文字在最上层', () => {
    const t = three();
    const a = t.asset('audio', 6000);
    const x = t.run('add_clip', { assetId: a, atMs: 0 }), y = t.run('add_clip', { assetId: a, atMs: 1000 }), z = t.run('add_clip', { assetId: a, atMs: 6000 });
    expect(x.trackId).not.toBe(y.trackId);
    expect(z.trackId).toBe(x.trackId);
    t.run('add_text', { content: '标题' });
    t.run('add_filter_clip', { resourceId: 'filter_mono' });
    expect(t.draft().tracks.map((k) => k.type)).toEqual(['audio', 'audio', 'video', 'filter', 'text']);
  });
  it('画中画', () => {
    const t = three();
    const r = t.run('add_clip', { assetId: t.assets[0], trackId: 'overlay', atMs: 2000 });
    expect(t.draft().tracks.find((k) => k.id === r.trackId)).toMatchObject({ type: 'video', main: false });
    expect(t.clip(r.clipId).startMs).toBe(2000);
  });
});

describe('分割与裁剪', () => {
  it('分割后内容连续，动画与淡入淡出各归一端', () => {
    const t = three();
    const id = t.ids[0];
    t.run('set_animation', { clipIds: [id], slot: 'in', resourceId: 'anim_fade_in' });
    t.run('set_animation', { clipIds: [id], slot: 'out', resourceId: 'anim_fade_out' });
    t.run('set_properties', { clipIds: [id], properties: { 'audio.fadeInMs': 300, 'audio.fadeOutMs': 400 } });
    const { splits } = t.run('split_clips', { clipIds: [id], atMs: 2010 });
    const left = t.clip<'video'>(id), right = t.clip<'video'>(splits[0]!.rightId);
    expect(left.durationMs).toBe(2000);
    expect(left.source).toEqual({ startMs: 0, durationMs: 2000 });
    expect(right.source).toEqual({ startMs: 2000, durationMs: 3000 });
    expect([left.animations.out, right.animations.in]).toEqual([null, null]);
    expect(left.animations.in && right.animations.out).toBeTruthy();
    expect([left.audio.fadeOutMs, right.audio.fadeInMs, right.audio.fadeOutMs]).toEqual([0, 0, 400]);
  });
  it('曲线变速 + 关键帧的片段分割前后逐刻一致（含倒放）', () => {
    for (const reversed of [false, true]) {
      const t = three();
      const id = t.ids[0];
      t.run('set_reversed', { clipIds: [id], reversed });
      t.run('set_speed', { clipIds: [id], presetId: 'speed_montage' });
      t.run('add_keyframes', { clipId: id, keyframes: [{ path: 'transform.scale', timeMs: 0, value: 1, easing: 'easeInOut' }, { path: 'transform.scale', timeMs: 1500, value: 3 }] });
      const whole = t.clip<'video'>(id);
      const right = t.run('split_clips', { clipIds: [id], atMs: 700 }).splits[0]!.rightId;
      const a = t.clip<'video'>(id), b = t.clip<'video'>(right);
      for (let ms = 0; ms < whole.durationMs; ms += 50) {
        const [part, local] = ms < a.durationMs ? [a, ms] as const : [b, ms - a.durationMs] as const;
        expect(Math.abs(clipToSourceTime(part, local) - clipToSourceTime(whole, ms))).toBeLessThan(5);
        expect(evaluateProperty(part, 'transform.scale', local)).toBeCloseTo(evaluateProperty(whole, 'transform.scale', ms), 6);
      }
    }
  });
  it('主轨裁剪自动补位，且可再拉回', () => {
    const t = three();
    const r = t.run('trim_clip', { clipId: t.ids[0], startMs: 1000 });
    expect(r).toMatchObject({ startMs: 1000, endMs: 5000 });
    expect(t.times()).toEqual([[0, 4000], [4000, 7000], [7000, 11000]]);
    expect(t.clip<'video'>(t.ids[0]).source).toEqual({ startMs: 1000, durationMs: 4000 });
    t.run('trim_clip', { clipId: t.ids[0], startMs: -1000 });
    expect(t.clip<'video'>(t.ids[0]).source).toEqual({ startMs: 0, durationMs: 5000 });
    expect(t.run('trim_clip', { clipId: t.ids[1], endMs: 20000 }).limited).toBe(true);
    expect(t.clip(t.ids[1]).durationMs).toBe(3000);
  });
  it('画中画裁剪受相邻片段限制，ripple 时推动后续', () => {
    const t = three();
    const a = t.run('add_clip', { assetId: t.assets[0], trackId: 'overlay', atMs: 0, durationMs: 2000 });
    const b = t.run('add_clip', { assetId: t.assets[1], trackId: a.trackId, atMs: 3000 });
    t.run('trim_clip', { clipId: a.clipId, endMs: 4500 });
    expect(t.clip(a.clipId).durationMs).toBe(3000);
    t.run('trim_clip', { clipId: a.clipId, endMs: 4500, ripple: true });
    expect(t.clip(a.clipId).durationMs).toBe(4500);
    expect(t.clip(b.clipId).startMs).toBe(4500);
    t.run('trim_clip', { clipId: a.clipId, startMs: 500, ripple: true });
    expect([t.clip(a.clipId).startMs, t.clip(b.clipId).startMs]).toEqual([0, 4000]);
  });
  it('trimBounds 与倒放裁剪', () => {
    const t = three();
    const id = t.ids[0];
    t.run('trim_clip', { clipId: id, startMs: 1000, endMs: 3000 });
    t.run('set_reversed', { clipIds: [id], reversed: true });
    expect(trimBounds(t.draft(), t.clip(id))).toEqual([-2000, 3000]);
    t.run('trim_clip', { clipId: id, endMs: 1000 });
    expect(t.clip<'video'>(id).source).toEqual({ startMs: 2000, durationMs: 1000 });
  });
});

describe('移动', () => {
  it('主轨重排', () => {
    const t = three();
    t.run('move_clips', { moves: [{ clipId: t.ids[2], startMs: 0 }] });
    expect(t.main().map((c) => c.id)).toEqual([t.ids[2], t.ids[0], t.ids[1]]);
    t.run('move_clips', { moves: [{ clipId: t.ids[2], index: 1 }] });
    expect(t.main().map((c) => c.id)).toEqual([t.ids[0], t.ids[2], t.ids[1]]);
  });
  it('主轨与画中画之间互移，空轨自动删除', () => {
    const t = three();
    t.run('move_clips', { moves: [{ clipId: t.ids[1], startMs: 1000, trackId: 'new' }] });
    expect(t.times()).toEqual([[0, 5000], [5000, 9000]]);
    expect(t.draft().tracks).toHaveLength(2);
    t.run('move_clips', { moves: [{ clipId: t.ids[1], startMs: 5000, trackId: 'main' }] });
    expect(t.draft().tracks).toHaveLength(1);
    expect(t.main().map((c) => c.id)).toEqual(t.ids);
  });
  it('冲突策略', () => {
    const t = three();
    const a = t.run('add_text', { content: 'A', atMs: 0 }), b = t.run('add_text', { content: 'B', atMs: 4000 });
    expect(a.trackId).toBe(b.trackId);
    expect(t.fail('move_clips', { moves: [{ clipId: b.clipId, startMs: 1000 }], conflict: 'error' })).toMatchObject({ code: 'OVERLAP' });
    t.run('move_clips', { moves: [{ clipId: b.clipId, startMs: 1000 }] });
    expect(t.draft().tracks.filter((k) => k.type === 'text')).toHaveLength(2);
    t.editor.undo();
    t.run('move_clips', { moves: [{ clipId: b.clipId, startMs: 1000 }], conflict: 'push' });
    expect(t.clip(b.clipId).startMs).toBe(3000);
    t.editor.undo();
    t.run('move_clips', { moves: [{ clipId: b.clipId, startMs: 1000 }], conflict: 'overwrite' });
    expect(t.clip(a.clipId).durationMs).toBe(1000);
  });
  it('联动：文字跟随主轨片段，跨片段的背景音乐不动', () => {
    const t = three();
    const music = t.run('add_clip', { assetId: t.asset('audio', 12000), atMs: 0 }).clipId;
    const text = t.run('add_text', { content: 'x', atMs: 5500, durationMs: 1000 }).clipId;
    const sfx = t.run('add_clip', { assetId: t.asset('audio', 500), atMs: 6000 }).clipId;
    t.run('delete_clips', { clipIds: [t.ids[0]] });
    expect([t.clip(text).startMs, t.clip(sfx).startMs, t.clip(music).startMs]).toEqual([500, 1000, 0]);
    t.editor.undo();
    t.run('set_settings', { linkage: false });
    t.run('delete_clips', { clipIds: [t.ids[0]] });
    expect(t.clip(text).startMs).toBe(5500);
  });
  it('锁定轨道与类型不符', () => {
    const t = three();
    const text = t.run('add_text', { content: 'x' });
    expect(t.fail('move_clips', { moves: [{ clipId: text.clipId, trackId: 'main' }] })).toMatchObject({ code: 'TYPE_MISMATCH', path: 'commands[0].params.moves[0].trackId' });
    t.run('update_track', { trackId: text.trackId, locked: true });
    expect(t.fail('delete_clips', { clipIds: [text.clipId] }).code).toBe('LOCKED');
  });
});

describe('删除时间段', () => {
  it('多段一次剪掉，联动音频同步，背景音乐不动，字幕对齐', () => {
    const t = newEditor();
    const v = t.run('add_clip', { assetId: t.asset('video', 10000) }).clipId;
    const [voice] = t.run('detach_audio', { clipIds: [v], link: true }).audioClipIds;
    const music = t.run('add_clip', { assetId: t.asset('audio', 10000), atMs: 0 }).clipId;
    const text = t.run('add_text', { content: '字', atMs: 6000, durationMs: 1000 }).clipId;
    t.run('delete_ranges', { ranges: [{ startMs: 4000, endMs: 5000 }, { startMs: 1000, endMs: 2000 }] });
    expect(t.times()).toEqual([[0, 1000], [1000, 3000], [3000, 8000]]);
    expect(t.main().map((c) => c.type === 'video' && c.source.startMs)).toEqual([0, 2000, 5000]);
    const voices = t.draft().tracks.flatMap((k) => k.clips).filter((c) => c.type === 'audio' && c.id !== music);
    expect(voices.map((c) => c.startMs).sort((a, b) => a - b)).toEqual([0, 1000, 3000]);
    for (const c of voices) expect(t.main().find((m) => m.linkId === c.linkId)?.startMs).toBe(c.startMs);
    expect(t.clip(voice!).linkId).toBe(t.clip(v).linkId);
    expect(t.clip(text).startMs).toBe(4000);
    expect(t.clip(music)).toMatchObject({ startMs: 0, durationMs: 10000 });
  });
  it('点名音频轨时只剪该轨，视频不动', () => {
    const t = three();
    const voice = t.run('add_clip', { assetId: t.asset('audio', 6000), atMs: 0 });
    t.run('delete_ranges', { ranges: [{ startMs: 1000, endMs: 2000 }], trackIds: [voice.trackId] });
    expect(t.times(t.draft().tracks.find((k) => k.id === voice.trackId)!.clips)).toEqual([[0, 1000], [1000, 5000]]);
    expect(t.main()).toHaveLength(3);
  });
});

describe('变速、定格、音频', () => {
  it('变速改变时长且关键帧跟随内容', () => {
    const t = three();
    const id = t.ids[0];
    t.run('add_keyframes', { clipId: id, keyframes: [{ path: 'opacity', timeMs: 2000, value: 0.5 }] });
    t.run('set_speed', { clipIds: [id], rate: 2 });
    expect(t.clip(id).durationMs).toBe(2500);
    expect(t.clip(id).keyframes.opacity![0]!.timeMs).toBe(1000);
    expect(t.main()[1]!.startMs).toBe(2500);
    t.run('set_speed', { clipIds: [id], durationMs: 10000 });
    expect(t.clip(id).durationMs).toBe(10000);
    expect(t.fail('set_speed', { clipIds: [id], rate: 2, durationMs: 3 }).code).toBe('INVALID_PARAMS');
  });
  it('联动音频随视频裁剪和变速保持同步', () => {
    const t = three();
    const [audio] = t.run('detach_audio', { clipIds: [t.ids[1]], link: true }).audioClipIds;
    t.run('trim_clip', { clipId: t.ids[1], startMs: 6000 });
    expect(t.clip(audio!)).toMatchObject({ startMs: 5000, durationMs: 2000, source: { startMs: 1000, durationMs: 2000 } });
    t.run('set_speed', { clipIds: [t.ids[1]], rate: 0.5 });
    expect(t.clip(audio!).durationMs).toBe(4000);
    t.run('move_clips', { moves: [{ clipId: t.ids[1], index: 0 }] });
    expect(t.clip(audio!).startMs).toBe(0);
    t.run('trim_clip', { clipId: t.ids[0], startMs: 5000 });
    expect(t.clip(audio!).startMs).toBe(0);
  });
  it('联动片段只有一端对齐时，裁剪该端仍各自正确', () => {
    const t = three();
    const [audio] = t.run('detach_audio', { clipIds: [t.ids[1]], link: true }).audioClipIds;
    t.run('trim_clip', { clipId: audio!, startMs: 6000, includeLinked: false });
    t.run('trim_clip', { clipId: t.ids[1], endMs: 7000 });
    expect(t.clip(audio!)).toMatchObject({ startMs: 6000, durationMs: 1000, source: { startMs: 1000, durationMs: 1000 } });
    expect(t.clip(t.ids[1])).toMatchObject({ startMs: 5000, durationMs: 2000 });
  });
  it('分离与还原音频', () => {
    const t = three();
    const before = collectAudio(t.draft()).length;
    t.run('detach_audio', { clipIds: [t.ids[0]] });
    expect(collectAudio(t.draft()).map((s) => s.clip.type).sort()).toEqual(['audio', 'video', 'video']);
    expect(collectAudio(t.draft())).toHaveLength(before);
    t.run('restore_audio', { clipIds: [t.ids[0]] });
    expect(t.draft().tracks).toHaveLength(1);
  });
  it('定格', () => {
    const t = three();
    const r = t.run('freeze_frame', { clipId: t.ids[0], atMs: 2000 });
    expect(t.times().slice(0, 3)).toEqual([[0, 2000], [2000, 5000], [5000, 8000]]);
    expect(t.clip<'video'>(r.freezeClipId).freezeMs).toBe(2000);
    expect(t.main()[2]!.id).toBe(r.rightClipId);
    const o = t.run('add_clip', { assetId: t.assets[2], trackId: 'overlay', atMs: 1000 });
    t.run('freeze_frame', { clipId: o.clipId, atMs: 2000, durationMs: 1000 });
    const track = t.draft().tracks.find((k) => k.id === o.trackId)!;
    expect(t.times(track.clips)).toEqual([[1000, 2000], [2000, 3000], [3000, 6000]]);
  });
});

describe('转场', () => {
  it('仅紧邻可加，时长受限，移走后自动清除', () => {
    const t = three();
    expect(t.fail('add_transition', { clipIds: [t.ids[2]], resourceId: 'transition_dissolve' }).code).toBe('TYPE_MISMATCH');
    const r = t.run('add_transition', { all: true, resourceId: 'transition_dissolve', durationMs: 99999 });
    expect(r.transitions.map((x) => x.durationMs)).toEqual([3000, 3000]);
    t.run('trim_clip', { clipId: t.ids[1], endMs: 6000 });
    expect(t.clip<'video'>(t.ids[0]).transition!.durationMs).toBe(1000);
    t.run('delete_clips', { clipIds: [t.ids[2]] });
    expect(t.clip<'video'>(t.ids[1]).transition).toBeNull();
    const right = t.run('split_clips', { clipIds: [t.ids[0]], atMs: 2500 }).splits[0]!.rightId;
    expect([t.clip<'video'>(t.ids[0]).transition, t.clip<'video'>(right).transition?.resourceId]).toEqual([null, 'transition_dissolve']);
  });
});

describe('复合片段', () => {
  it('创建、内部编辑、解除', () => {
    const t = three();
    const text = t.run('add_text', { content: 'x', atMs: 5500, durationMs: 1000 }).clipId;
    const r = t.run('create_compound', { clipIds: [t.ids[1], text] });
    expect(t.times()).toEqual([[0, 5000], [5000, 8000], [8000, 12000]]);
    expect(t.clip(text).startMs).toBe(500);
    t.run('set_text', { clipId: text, content: '改' });
    t.run('add_text', { content: 'y', sequenceId: r.compoundId });
    const audio = collectAudio(t.draft());
    expect(audio.find((s) => s.id === `${r.clipId}/${t.ids[1]}`)).toMatchObject({ startMs: 5000, endMs: 8000 });
    t.run('set_speed', { clipIds: [r.clipId], rate: 2 });
    const inner = collectAudio(t.draft()).find((s) => s.id.startsWith(r.clipId))!;
    expect([inner.startMs, inner.endMs, inner.constantRate, Math.round(inner.sourceAt(6000))]).toEqual([5000, 6500, 2, 2000]);
    expect(t.fail('dissolve_compound', { clipId: r.clipId }).code).toBe('TYPE_MISMATCH');
    t.run('set_speed', { clipIds: [r.clipId], rate: 1 });
    t.run('dissolve_compound', { clipId: r.clipId });
    expect(Object.keys(t.draft().compounds)).toHaveLength(0);
    expect(t.times()).toEqual([[0, 5000], [5000, 8000], [8000, 12000]]);
    expect(t.draft().tracks.filter((k) => k.type === 'text').flatMap((k) => k.clips.map((c) => c.startMs)).sort((a, b) => a - b)).toEqual([5000, 5500]);
  });
  it('复制后内容互相独立', () => {
    const t = three();
    const r = t.run('create_compound', { clipIds: [t.ids[0]] });
    const [copy] = t.run('duplicate_clips', { clipIds: [r.clipId] }).clipIds;
    const c = t.clip<'compound'>(copy!);
    expect(c.compoundId).not.toBe(r.compoundId);
    expect(Object.keys(t.draft().compounds)).toHaveLength(2);
    t.run('delete_clips', { clipIds: [copy!] });
    expect(Object.keys(t.draft().compounds)).toEqual([r.compoundId]);
  });
});

describe('复制粘贴', () => {
  it('跨草稿粘贴带上素材', () => {
    const t = three(), u = newEditor();
    t.run('add_effect', { clipIds: [t.ids[0]], resourceId: 'effect_blur' });
    const fx = t.clip<'video'>(t.ids[0]).effects[0]!.id;
    t.run('add_keyframes', { clipId: t.ids[0], keyframes: [{ path: `effects.${fx}.params.intensity`, timeMs: 0, value: 0.2 }] });
    const text = t.run('add_text', { content: 'T', atMs: 1000 }).clipId;
    const r = u.run('paste_clips', { clipboard: copyClips(t.draft(), [t.ids[0], text])!, atMs: 0 });
    expect(Object.keys(u.draft().assets)).toHaveLength(1);
    const pasted = u.clip<'video'>(r.clipIds[0]!);
    expect(Object.keys(pasted.keyframes)).toEqual([`effects.${pasted.effects[0]!.id}.params.intensity`]);
    expect(u.clip(r.clipIds[1]!).startMs).toBe(1000);
    u.run('paste_clips', { clipboard: copyClips(t.draft(), [t.ids[0]])!, atMs: 9000 });
    expect(Object.keys(u.draft().assets)).toHaveLength(1);
    expect(u.main()).toHaveLength(2);
  });
  it('粘贴属性', () => {
    const t = three();
    t.run('set_filter', { clipIds: [t.ids[0]], resourceId: 'filter_mono', intensity: 0.4 });
    t.run('set_properties', { clipIds: [t.ids[0]], properties: { 'transform.scale': 2, 'color.hsl.red.hue': 30 } });
    t.run('copy_attributes', { fromClipId: t.ids[0], toClipIds: [t.ids[1]], groups: ['filter', 'transform', 'color'] });
    const c = t.clip<'video'>(t.ids[1]);
    expect([c.filter?.intensity, c.transform.scale, c.color?.hsl?.red.hue]).toEqual([0.4, 2, 30]);
    t.run('reset_properties', { clipIds: [t.ids[1]], groups: ['filter', 'transform', 'color'] });
    expect(t.clip<'video'>(t.ids[1])).toMatchObject({ filter: null, color: null, transform: { scale: 1 } });
  });
});

describe('属性与关键帧', () => {
  it('已有关键帧时改值打帧，不给时刻则变回固定值', () => {
    const t = three();
    const id = t.ids[1];
    t.run('add_keyframes', { clipId: id, keyframes: [{ path: 'transform.x', timeMs: 0 }, { path: 'transform.x', timeMs: 1000, value: 0.5 }] });
    t.run('set_properties', { clipIds: [id], properties: { 'transform.x': 0.2 }, atMs: 7000 });
    expect(t.clip(id).keyframes['transform.x']!.map((k) => [k.timeMs, k.value])).toEqual([[0, 0], [1000, 0.5], [2000, 0.2]]);
    t.run('update_keyframes', { clipId: id, keyframes: [{ path: 'transform.x', timeMs: 2000, toMs: 1000 }] });
    expect(t.clip(id).keyframes['transform.x']!.map((k) => k.value)).toEqual([0, 0.2]);
    t.run('set_properties', { clipIds: [id], properties: { 'transform.x': 0.1 } });
    expect(t.clip(id).keyframes).toEqual({});
  });
  it('错误可据以改正', () => {
    const t = three();
    const id = t.ids[0];
    expect(t.fail('set_properties', { clipIds: [id], properties: { 'transform.zoom': 1 } }).hint).toContain('transform.scale');
    expect(t.fail('set_properties', { clipIds: [id], properties: { opacity: 3 } })).toMatchObject({ code: 'OUT_OF_RANGE', path: 'commands[0].params.properties.opacity' });
    expect(t.fail('set_properties', { clipIds: [id], properties: { 'mask.feather': 0.1 } }).hint).toContain('set_mask');
    expect(t.fail('set_filter', { clipIds: [id], resourceId: 'filter_warm' }).hint).toContain('filter_warm_film');
    expect(t.fail('split_clips', { clipIds: ['clip_999'], atMs: 1 })).toMatchObject({ code: 'NOT_FOUND' });
    const bad = t.editor.run([{ name: 'split_clip', params: {} }]);
    expect(bad.ok ? null : bad.error).toMatchObject({ code: 'UNKNOWN_COMMAND', path: 'commands[0].name' });
    expect(bad.ok ? '' : bad.error.hint).toContain('split_clips');
  });
});

describe('文字与字幕', () => {
  it('改字保留局部样式', () => {
    const t = newEditor();
    const id = t.run('add_text', { content: 'hello world', presetId: 'style_yellow_outline', style: { fontSize: 12 } }).clipId;
    expect(t.clip<'text'>(id).text.style).toMatchObject({ color: '#ffd400', fontSize: 12, presetId: 'style_yellow_outline' });
    t.run('set_text_style', { clipIds: [id], range: { start: 6, end: 11 }, style: { color: '#ff0000' } });
    t.run('set_text', { clipId: id, content: 'hello, my world' });
    expect(t.clip<'text'>(id).text.runs).toEqual([{ start: 10, end: 15, style: { color: '#ff0000' } }]);
    t.run('set_text_style', { clipIds: [id], range: { start: 12, end: 14 }, style: { bold: true } });
    expect(t.clip<'text'>(id).text.runs).toHaveLength(3);
    t.run('set_text_style', { clipIds: [id], style: { color: '#00ff00' } });
    expect(t.clip<'text'>(id).text.runs).toEqual([{ start: 12, end: 14, style: { bold: true } }]);
  });
  it('批量字幕、整组改样式、分割与合并', () => {
    const t = newEditor();
    const r = t.run('add_captions', {
      captions: [{ startMs: 0, endMs: 2000, text: '你好世界', words: [{ text: '你好', startMs: 0, endMs: 1000 }, { text: '世界', startMs: 1000, endMs: 2000 }] }, { startMs: 1900, endMs: 3000, text: '第二句' }],
    });
    expect(t.clip(r.clipIds[0]!).durationMs).toBe(1900);
    expect(t.run('set_text_style', { captionGroupId: r.captionGroupId, style: { color: '#ff0000' }, y: 0.3 }).updated).toBe(2);
    const right = t.run('split_clips', { clipIds: [r.clipIds[0]!], atMs: 1000 }).splits[0]!.rightId;
    expect([t.clip<'text'>(r.clipIds[0]!).text.content, t.clip<'text'>(right).text.content]).toEqual(['你好', '世界']);
    expect(t.clip<'text'>(right).caption!.words).toEqual([{ text: '世界', startMs: 0, endMs: 1000 }]);
    t.run('merge_captions', { clipIds: [r.clipIds[0]!, right] });
    expect(t.clip<'text'>(r.clipIds[0]!)).toMatchObject({ durationMs: 1900, text: { content: '你好世界' } });
    t.run('add_captions', { captions: [{ startMs: 0, endMs: 1000, text: '新' }], replaceGroupId: r.captionGroupId });
    expect(t.draft().tracks.filter((k) => k.type === 'text')).toHaveLength(1);
  });
});

describe('改字与逐词时间', () => {
  const words = [{ text: '今天', startMs: 0, endMs: 400 }, { text: '天气', startMs: 500, endMs: 900 }, { text: '很好', startMs: 1200, endMs: 1800 }];
  const edit = (content: string) => {
    const t = newEditor(), r = t.run('add_captions', { captions: [{ startMs: 0, endMs: 2000, text: '今天天气很好', words }] });
    t.run('set_text', { clipId: r.clipIds[0]!, content });
    return t.clip<'text'>(r.clipIds[0]!).caption!.words;
  };
  it('只改中间：首尾的词保留原时间', () => {
    const w = edit('今天空气很好');
    expect([w[0], w.at(-1)]).toEqual([words[0], words[2]]);
    expect(w.slice(1, -1).map((x) => x.text).join('')).toBe('空气');
    expect(w[1]!.startMs).toBe(400); expect(w.at(-2)!.endMs).toBe(1200);
  });
  it('只加标点：逐词时间不变', () => { expect(edit('今天，天气很好。')).toEqual(words); });
  it('全部改掉：按字数均分', () => { const w = edit('你好'); expect(w).toHaveLength(2); expect(w.at(-1)!.endMs).toBe(2000); });
});

describe('素材、画布、标记', () => {
  it('内置配乐直接用资源 ID 添加，自带时长与节拍，重复使用不重复登记', () => {
    const t = newEditor();
    const a = t.run('add_clip', { assetId: 'music_edm_drop' }), b = t.run('add_clip', { assetId: 'music_edm_drop', atMs: 70_000 });
    const [x, y] = [t.clip<'audio'>(a.clipId), t.clip<'audio'>(b.clipId)];
    expect(x.assetId).toBe(y.assetId);
    expect(t.draft().assets[x.assetId]).toMatchObject({ type: 'audio', durationMs: 64375, hasAudio: true, analysis: { bpm: 128 } });
    expect(t.fail('add_clip', { assetId: 'music_nope' }).code).toBe('NOT_FOUND');
  });
  it('参数错误用中文说明', () => { expect(newEditor().fail('add_clip', { assetId: 5 as never }).message).toMatch(/[\u4e00-\u9fff]{4}/); });
  it('删除使用中的素材需要 force', () => {
    const t = three();
    expect(t.fail('remove_asset', { assetIds: [t.assets[0]] }).code).toBe('IN_USE');
    t.run('remove_asset', { assetIds: [t.assets[0]], force: true });
    expect(t.main()).toHaveLength(2);
  });
  it('改帧率后仍合法', () => {
    const t = three();
    t.run('split_clips', { atMs: 1033 });
    for (const fps of [24, 25, 60, 30]) t.run('set_canvas', { fps });
    expect(t.run('set_canvas', { ratio: '9:16' })).toMatchObject({ width: 1080, height: 1920 });
  });
  it('替换素材：视频换图片再换回', () => {
    const t = three();
    const image = t.asset('image', 0);
    t.run('add_keyframes', { clipId: t.ids[0], keyframes: [{ path: 'audio.volume', timeMs: 0, value: 0 }, { path: 'opacity', timeMs: 0, value: 0.5 }] });
    t.run('replace_clip_asset', { clipId: t.ids[0], assetId: image });
    expect(t.clip(t.ids[0])).toMatchObject({ type: 'image', durationMs: 5000 });
    expect(Object.keys(t.clip(t.ids[0]).keyframes)).toEqual(['opacity']);
    t.run('replace_clip_asset', { clipId: t.ids[0], assetId: t.assets[1] });
    expect(t.clip(t.ids[0]).durationMs).toBe(3000);
  });
});

describe('批次内的空轨道', () => {
  it('同一批里新建又被搬空的轨道会清掉，显式新建的空轨道保留', () => {
    const t = newEditor(), image = t.asset('image', 0), place = { assetId: image, trackId: 'new', atMs: 0, durationMs: 1000 };
    const r = t.editor.run([call('add_clip', place), call('add_clip', place), { name: 'create_compound', params: { clipIds: ['$0.clipId', '$1.clipId'], name: '组' } }]);
    expect(r.ok).toBe(true);
    expect(t.draft().tracks.filter((x) => !x.main && !x.clips.length)).toEqual([]);
    t.run('add_track', { type: 'text' });
    expect(t.draft().tracks.filter((x) => x.type === 'text')).toHaveLength(1);
  });
});
