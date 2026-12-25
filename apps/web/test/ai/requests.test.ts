import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DraftEditor, ROOT, catalog, clipBox, clipEnd, combineMasks, resolveClip, timelineSpeech, type AudioClip, type Clip, type Draft, type ImageClip, type TextClip, type VideoClip } from '@opencut/core';
import { runTool } from '@/ai/assistant/tools.ts';
import { ProviderError, edit, fixtureDraft, installServices, runRequest, transcriptSegments, type Outcome } from './harness.ts';

/**
 * 用脚本模型走一遍真实的剪辑请求。脚本只决定「模型说什么」，查询、命令、智能工具、出错改正、
 * 方案合并都是真实代码，最后检查得到的草稿。它验证工具是否够用、返回的信息能否支撑下一步，不衡量某个大模型聪不聪明。
 */
vi.mock('@/app/capture.ts', () => ({ captureFrames: async (_: unknown, times: number[]) => times.map(() => new Blob(['jpeg'])) }));
vi.mock('@/ai/worker/client.ts', () => ({
  callAi: async (method: string, p: { samples: Float32Array }) => { if (method !== 'transcribe') throw new Error(method); return { language: 'zh', segments: transcriptSegments(0, (p.samples.length / 16000) * 1000 + 1) }; }, modelHosts: () => [],
}));
vi.mock('@/ai/features/footage.ts', async (load) => ({
  ...(await load<object>()),
  scanLooks: async (_: unknown, r: { startMs: number; endMs: number }) => Array.from({ length: Math.ceil((r.endMs - r.startMs) / 500) }, (_x, i) => ({ timeMs: r.startMs + i * 500 + 250, sharpness: 10 + (i % 5), exposure: 0.9, color: 0.5, change: 0.03 })),
  cutsOf: async () => [], contactSheet: async (_d: unknown, _a: string, _j: unknown, o: { count: number }) => ({ blob: new Blob(['jpeg']), timesMs: Array.from({ length: o.count }, (_x, i) => i * 1000) }),
}));
beforeAll(() => { installServices(); });
afterAll(() => vi.unstubAllGlobals());

const of = <T extends Clip['type']>(r: Outcome, type: T) => r.clips.filter((c): c is Extract<Clip, { type: T }> => c.type === type);
const track = (d: Draft, id: string) => d.tracks.find((t) => t.clips.some((c) => c.id === id))!;
const spoken = (d: Draft) => timelineSpeech(d).lines.map((l) => l.text).join('');
const covers = (d: Draft, c: VideoClip | ImageClip) => { const a = d.assets[c.assetId]!, b = clipBox(resolveClip(d, 'root', c, c.startMs + c.durationMs / 2), d.canvas, a); return b.width >= d.canvas.width - 1 && b.height >= d.canvas.height - 1; };
const resource = (kind: Parameters<typeof catalog.search>[0]['kind'], text: string) => ({ name: 'search_resources', args: { kind, text, limit: 5 } });

describe('常见剪辑请求', () => {
  it('「开头加个醒目的标题：秋天的第一杯咖啡，再来个音效」', async () => {
    const r = await runRequest({ say: '开头加个醒目的标题：秋天的第一杯咖啡，再来个音效', draft: fixtureDraft(), steps: [
      () => ({ text: '我找一个醒目的标题模板。', calls: [resource('textTemplate', '标题'), resource('sfx', '出现')] }),
      ({ json }) => ({ calls: [edit('片头标题', { name: 'add_text', params: { templateId: json(0)[0].id, templateSlots: ['秋天的第一杯咖啡'], atMs: 0, durationMs: 3000 } }, { name: 'add_clip', params: { assetId: json(1)[0]?.id ?? 'sfx_pop', atMs: 0 } })] }),
      () => ({ text: '已加上标题和音效。' }),
    ] });
    expect(r.failures).toEqual([]);
    expect(r.texts[0]).toContain('秋天的第一杯咖啡');
    expect(of(r, 'audio')[0]).toMatchObject({ startMs: 0 });
  });

  it('「只留下讲价格的部分」：先识别文稿，再按句子剪', async () => {
    const r = await runRequest({ say: '只留下讲价格的部分，其他都不要', draft: fixtureDraft({ transcript: false }), steps: [
      ({ state, asset }) => { expect(state).toContain('还没有逐字稿的素材'); return { calls: [{ name: 'analyze_assets', args: { assetIds: [asset('口播')], kinds: ['transcript'] } }] }; },
      () => ({ calls: [{ name: 'get_transcript', args: {} }] }),
      ({ results, state }) => {
        const lines = results[0]!.content.split('\n').flatMap((l) => { const m = /^(\d+)-(\d+) clip_\d+ (.+)$/.exec(l); return m ? [{ from: +m[1]!, to: +m[2]!, text: m[3]! }] : []; }), keep = lines.filter((l) => l.text.includes('价格')), total = Number(/全长 (\d+)ms/.exec(state)![1]);
        expect(lines).toHaveLength(5);
        return { calls: [edit('只留价格', { name: 'delete_ranges', params: { ranges: [{ startMs: 0, endMs: keep[0]!.from - 100 }, { startMs: keep.at(-1)!.to + 100, endMs: total }] } })] };
      },
      () => ({ text: '只保留了讲价格的两句。' }),
    ] });
    expect(spoken(r.draft)).toBe('重点来了，价格只要三千块。这个价格买到全画幅很划算。');
    expect(r.totalMs).toBeLessThan(7500);
    expect(r.main[0]!.startMs).toBe(0);
  });

  it('「剪掉停顿，节奏紧一点」：字幕跟着一起移动', async () => {
    const r = await runRequest({ say: '剪掉停顿，节奏紧一点', draft: fixtureDraft(), steps: [
      () => ({ calls: [{ name: 'auto_captions', args: {} }] }),
      ({ clip }) => ({ calls: [{ name: 'remove_silence', args: { clipIds: [clip('口播')], minSilenceMs: 400 } }] }),
      () => ({ text: '停顿剪掉了。' }),
    ] });
    expect(r.totalMs).toBeLessThan(r.before.tracks.find((t) => t.main)!.clips.reduce((n, c) => n + c.durationMs, 0) - 3000);
    // 每条字幕仍落在说这句话的时间里
    const lines = timelineSpeech(r.draft).lines;
    for (const c of of(r, 'text')) { const mid = c.startMs + c.durationMs / 2, line = lines.find((l) => l.startMs - 250 <= mid && l.endMs + 250 >= mid); expect(line?.text.replace(/[，。]/g, ''), c.text.content).toContain(c.text.content.replace(/[，。]/g, '').slice(0, 3)); }
  });

  it('「加上字幕，重点词标黄」', async () => {
    const r = await runRequest({ say: '加上字幕，把「三千块」标黄', draft: fixtureDraft(), steps: [
      () => ({ calls: [{ name: 'auto_captions', args: { highlight: 'none' } }] }),
      () => ({ calls: [{ name: 'get_timeline', args: {} }] }),
      ({ results }) => { const m = [...results[0]!.content.matchAll(/(clip_\d+) \d+-\d+ caption\(\w+\) "([^"]+)"/g)].find((x) => x[2]!.includes('三千块'))!, start = m[2]!.indexOf('三千块'); return { calls: [edit('重点标黄', { name: 'set_text_style', params: { clipIds: [m[1]], range: { start, end: start + 3 }, style: { color: 'yellow' } } })] }; },
      ({ json, results }) => { expect(json().error.path).toContain('color'); expect(results[0]!.isError).toBe(true); return { calls: [{ name: 'get_timeline', args: {} }] }; },
      ({ results }) => { const m = [...results[0]!.content.matchAll(/(clip_\d+) \d+-\d+ caption\(\w+\) "([^"]+)"/g)].find((x) => x[2]!.includes('三千块'))!, start = m[2]!.indexOf('三千块'); return { calls: [edit('重点标黄', { name: 'set_text_style', params: { clipIds: [m[1]], range: { start, end: start + 3 }, style: { color: '#ffd400' } } })] }; },
      () => ({ text: '字幕好了，三千块标成黄色。' }),
    ] });
    expect(r.failures).toHaveLength(1);
    const c = of(r, 'text').find((x) => x.text.content.includes('三千块'))!;
    expect(c.caption).not.toBeNull();
    expect(c.text.runs).toEqual([expect.objectContaining({ style: expect.objectContaining({ color: '#ffd400' }) })]);
    expect(c.text.content.slice(c.text.runs[0]!.start, c.text.runs[0]!.end)).toBe('三千块');
  });

  it('「配一首轻快的音乐，说话的时候小声点」', async () => {
    const r = await runRequest({ say: '配一首轻快的音乐，说话的时候小声点', draft: fixtureDraft(), steps: [
      () => ({ calls: [resource('music', '轻快')] }),
      ({ json, state }) => ({ calls: [edit('配乐', { name: 'add_clip', params: { assetId: json()[0].id, atMs: 0, durationMs: Number(/全长 (\d+)ms/.exec(state)![1]) } }, { name: 'set_properties', params: { clipIds: ['$0.clipId'], properties: { 'audio.volume': 0.5, 'audio.fadeOutMs': 1500 } } })] }),
      () => ({ calls: [{ name: 'duck_music', args: {} }] }), () => ({ text: '配乐加好了，说话时会自动变小。' }),
    ] });
    const music = of(r, 'audio')[0] as AudioClip, keys = music.keyframes['audio.volume']!, at = (ms: number) => keys.findLast((k) => k.timeMs <= ms)!.value as number;
    expect(catalog.get(r.draft.assets[music.assetId]!.source.kind === 'resource' ? (r.draft.assets[music.assetId]!.source as { resourceId: string }).resourceId : '')!.tags).toContain('轻快');
    expect(at(8000)).toBeCloseTo(0.14);
    // 口播 20 秒结束之后恢复
    expect(at(25_000)).toBeCloseTo(0.5);
    expect(clipEnd(music)).toBeLessThanOrEqual(r.totalMs);
  });

  it('「改成竖屏，画面不要留黑边」', async () => {
    const r = await runRequest({ say: '改成竖屏发抖音，画面不要留黑边', draft: fixtureDraft(), steps: [
      ({ clip }) => ({ calls: [edit('竖屏', { name: 'set_canvas', params: { ratio: '9:16' } }, { name: 'set_properties', params: { clipIds: [clip('口播'), clip('海边空镜')], properties: { 'transform.scale': 3.17 } } })] }),
      () => ({ calls: [{ name: 'view_frames', args: { timesMs: [1000, 25000] } }] }),
      ({ results }) => { expect(results[0]!.images).toHaveLength(2); return { text: '已改成 9:16 并铺满。' }; },
    ] });
    expect([r.draft.canvas.width, r.draft.canvas.height]).toEqual([1080, 1920]);
    for (const c of r.main) expect(covers(r.draft, c as VideoClip)).toBe(true);
  });

  it('「每个衔接处加叠化，短一点」', async () => {
    const r = await runRequest({ say: '每个衔接处都加叠化，短一点', draft: fixtureDraft({ photosOnly: true }), steps: [
      () => ({ calls: [resource('transition', '叠化')] }), ({ json }) => ({ calls: [edit('叠化', { name: 'add_transition', params: { all: true, resourceId: json()[0].id, durationMs: 400 } })] }), () => ({ text: '加好了。' }),
    ] });
    expect(r.main.map((c) => (c as ImageClip).transition?.resourceId ?? null)).toEqual(['transition_dissolve', 'transition_dissolve', null]);
    expect(r.totalMs).toBe(12_000);
  });

  it('「把选中的这段放慢一半，后面再倒放一遍」：记错 ID 后按提示改正', async () => {
    const draft = fixtureDraft(), target = draft.tracks.find((t) => t.main)!.clips[1]!.id;
    const r = await runRequest({ say: '把这段放慢一半，后面再倒放一遍', draft, selected: [target], headMs: 21_000, steps: [
      () => ({ calls: [edit('慢放', { name: 'set_speed', params: { clipIds: ['clip_99'], rate: 0.5 } })] }),
      ({ json, state }) => { expect(json().error.code).toBe('NOT_FOUND'); const id = /选中：(clip_\d+)/.exec(state)![1]!; return { calls: [edit('慢放加倒放', { name: 'set_speed', params: { clipIds: [id], rate: 0.5 } }, { name: 'duplicate_clips', params: { clipIds: [id] } }, { name: 'set_reversed', params: { clipIds: ['$1.clipIds.0'], reversed: true } })] }; },
      () => ({ text: '好了。' }),
    ] });
    expect(r.failures).toHaveLength(1);
    expect(r.main.map((c) => [c.durationMs, 'reversed' in c && c.reversed])).toEqual([[20_000, false], [24_000, false], [24_000, true]]);
  });

  it('「海边那张照片放右上角做圆形画中画」', async () => {
    const r = await runRequest({ say: '从第2秒开始，把海边那张照片放右上角做个圆形的画中画，5秒', draft: fixtureDraft(), steps: [
      ({ asset }) => ({ calls: [edit('画中画', { name: 'add_clip', params: { assetId: asset('海边照片'), atMs: 2000, durationMs: 5000, trackId: 'overlay' } }, { name: 'set_properties', params: { clipIds: ['$0.clipId'], properties: { 'transform.scale': 0.35, 'transform.x': 0.33, 'transform.y': -0.27 } } }, { name: 'set_mask', params: { clipIds: ['$0.clipId'], mask: { resourceId: 'mask_circle', width: 0.75, height: 1 } } })] }),
      () => ({ calls: [{ name: 'view_frames', args: { timesMs: [3000] } }] }), () => ({ text: '放好了。' }),
    ] });
    const pip = of(r, 'image')[0]!, box = clipBox(pip, r.draft.canvas, r.draft.assets[pip.assetId]!);
    expect(track(r.draft, pip.id).main).toBe(false);
    expect([pip.startMs, pip.durationMs, pip.masks[0]!.resourceId]).toEqual([2000, 5000, 'mask_circle']);
    expect(box.cx + box.width / 2).toBeLessThanOrEqual(r.draft.canvas.width);
    expect(box.cy - box.height / 2).toBeGreaterThanOrEqual(0);
    expect(box.cx).toBeGreaterThan(r.draft.canvas.width * 0.7);
  });

  it('「让『我在这里』跟着画面里的人走」', async () => {
    const r = await runRequest({ say: '在他头上写「我在这里」，跟着他走', draft: fixtureDraft(), headMs: 1000, steps: [
      () => ({ calls: [edit('加文字', { name: 'add_text', params: { content: '我在这里', atMs: 0, durationMs: 8000, y: -0.25 } }), { name: 'view_frames', args: { timesMs: [1000] } }] }),
      ({ json }) => ({ calls: [{ name: 'track_object', args: { atMs: 1000, name: '主播', box: { x: -0.17, y: 0, width: 0.2, height: 0.4 }, follow: { clipIds: [json(0).results[0].clipId], place: 'center', offset: { x: 0, y: -0.28 } } } }] }),
      () => ({ text: '文字会跟着他移动。' }),
    ] });
    expect(r.failures).toEqual([]);
    const text = of(r, 'text')[0]!, a = resolveClip(r.draft, 'root', text, 500).transform, b = resolveClip(r.draft, 'root', text, 7500).transform;
    expect(b.x - a.x).toBeGreaterThan(0.1);
    expect(Object.values(r.draft.motions)[0]).toMatchObject({ kind: 'object', name: '主播' });
  });

  it('「给路过的人脸打码」：马赛克只盖住目标并跟着走', async () => {
    const r = await runRequest({ say: '给左边路人的脸打码', draft: fixtureDraft(), headMs: 1000, steps: [
      () => ({ calls: [{ name: 'track_object', args: { atMs: 1000, name: '路人', box: { x: -0.17, y: 0, width: 0.2, height: 0.4 }, hide: 'mosaic' } }] }), () => ({ text: '已打码。' }),
    ] });
    const cover = of(r, 'video').find((c) => !track(r.draft, c.id).main)!;
    expect(cover.effects.map((e) => e.resourceId)).toEqual(['effect_mosaic']);
    expect(cover.audio.muted).toBe(true);
    const x = (ms: number) => resolveClip(r.draft, 'root', cover, ms).masks[0]!.x;
    expect(cover.masks[0]!.follow).not.toBeNull();
    expect(x(15_000) - x(1000)).toBeGreaterThan(0.2);
  });

  it('「画面太抖了，再给人磨皮美白，自然点」', async () => {
    const r = await runRequest({ say: '画面太抖了稳一下，再给人磨皮美白，自然点', draft: fixtureDraft(), steps: [
      ({ clip }) => ({ calls: [{ name: 'stabilize_video', args: { clipIds: [clip('口播')], strength: 0.5 } }, edit('美颜', { name: 'set_beauty', params: { clipIds: [clip('口播')], beauty: { smooth: 0.35, brighten: 0.25 } } })] }), () => ({ text: '好了。' }),
    ] });
    const c = r.main[0] as VideoClip;
    expect(c.stabilize?.strength).toBe(0.5);
    expect(c.beauty).toMatchObject({ smooth: 0.35, brighten: 0.25 });
    expect(Object.values(r.draft.motions).map((m) => m.kind)).toEqual(['camera']);
  });

  it('「照片跟着音乐节奏切换」：切点落在拍上', async () => {
    const r = await runRequest({ say: '配上动感音乐，照片跟着节奏切换', draft: fixtureDraft({ photosOnly: true }), steps: [
      () => ({ calls: [resource('music', '动感')] }),
      ({ json }) => ({ calls: [edit('加音乐', { name: 'add_clip', params: { assetId: json()[0].id, atMs: 0 } }, { name: 'set_beats', params: { clipId: '$0.clipId' } })] }),
      ({ json }) => { expect(json().results[1].atMs.length).toBeGreaterThan(20); return { calls: [{ name: 'sync_to_beats', args: { density: 'half' } }] }; }, () => ({ text: '每次切换都踩在拍上。' }),
    ] });
    const music = of(r, 'audio')[0]!, bpm = r.draft.assets[music.assetId]!.analysis!.bpm!, beat = 60_000 / bpm;
    for (const c of r.main.slice(1)) { const n = c.startMs / beat; expect(Math.abs(n - Math.round(n)) * beat, `切点 ${c.startMs}`).toBeLessThan(40); }
  });

  it('「电影感的青橙色调，上下加黑边」', async () => {
    const r = await runRequest({ say: '整体调成电影感的青橙色，上下加黑边', draft: fixtureDraft(), steps: [
      () => ({ calls: [resource('filter', '青橙'), resource('effect', '黑边')] }),
      ({ json, state }) => { const durationMs = Number(/全长 (\d+)ms/.exec(state)![1]); return { calls: [edit('电影感', { name: 'add_filter_clip', params: { resourceId: json(0)[0].id, intensity: 0.8, atMs: 0, durationMs } }, { name: 'add_effect_clip', params: { resourceId: json(1)[0].id, atMs: 0, durationMs } })] }; },
      () => ({ text: '好了。' }),
    ] });
    expect(of(r, 'filter')[0]).toMatchObject({ resourceId: 'filter_teal_orange', startMs: 0, durationMs: 32_000 });
    expect(of(r, 'effect')[0]).toMatchObject({ resourceId: 'effect_letterbox', durationMs: 32_000 });
  });

  it('「第一张和第二张换个位置，最后一张删掉」', async () => {
    const draft = fixtureDraft({ photosOnly: true }), [a, b] = draft.tracks.find((t) => t.main)!.clips;
    const r = await runRequest({ say: '第一张和第二张换个位置，最后一张删掉', draft, steps: [
      ({ clip }) => ({ calls: [edit('调整顺序', { name: 'move_clips', params: { moves: [{ clipId: clip('街景'), index: 0 }] } }, { name: 'delete_clips', params: { clipIds: [clip('咖啡')] } })] }), () => ({ text: '好了。' }),
    ] });
    expect(r.main.map((c) => [c.id, c.startMs])).toEqual([[b!.id, 0], [a!.id, 4000]]);
  });

  it('「做一个圆环形状的遮罩」：两个蒙版相减', async () => {
    const draft = fixtureDraft(), id = draft.tracks.find((t) => t.main)!.clips[1]!.id;
    const r = await runRequest({ say: '给选中的画面做一个圆环形状的遮罩', draft, selected: [id], steps: [
      ({ clip }) => ({ calls: [edit('圆环', { name: 'set_mask', params: { clipIds: [clip('海边空镜')], mask: { resourceId: 'mask_circle', width: 0.5, height: 0.9 } } }, { name: 'add_mask', params: { clipIds: [clip('海边空镜')], mask: { resourceId: 'mask_circle', width: 0.3, height: 0.54, mode: 'subtract' } } })] }), () => ({ text: '好了。' }),
    ] });
    const { masks } = r.main[1] as VideoClip, at = (x: number) => combineMasks(masks, (m) => (Math.abs(x) <= m.width / 2 ? 1 : 0));
    expect([at(0), at(0.2), at(0.4)]).toEqual([0, 1, 0]);
  });

  it('「在这里定格两秒，配个快门声」：用播放头位置', async () => {
    const r = await runRequest({ say: '在这里定格两秒，配个快门声', draft: fixtureDraft(), headMs: 5000, steps: [
      ({ state }) => { const atMs = Number(/播放头：(\d+)ms/.exec(state)![1]), id = /播放头处从下到上：(clip_\d+)/.exec(state)![1]!; return { calls: [edit('定格', { name: 'freeze_frame', params: { clipId: id, atMs, durationMs: 2000 } }, { name: 'add_clip', params: { assetId: 'sfx_shutter', atMs } })] }; }, () => ({ text: '好了。' }),
    ] });
    expect(r.main.map((c) => [c.startMs, c.durationMs, c.type === 'video' && c.freezeMs !== null])).toEqual([[0, 5000, false], [5000, 2000, true], [7000, 15_000, false], [22_000, 12_000, false]]);
    expect(of(r, 'audio')[0]!.startMs).toBe(5000);
  });

  it('「合成一个整体，加上缓慢推拉」', async () => {
    const r = await runRequest({ say: '把这三张合成一个整体，加上缓慢推拉的动画', draft: fixtureDraft({ photosOnly: true }), steps: [
      () => ({ calls: [resource('animation', '缓慢推拉')] }),
      ({ json, clip }) => ({ calls: [edit('合成', { name: 'create_compound', params: { clipIds: [clip('海边照片'), clip('街景'), clip('咖啡')], name: '照片组' } }, { name: 'set_animation', params: { clipIds: ['$0.clipId'], slot: 'loop', resourceId: json()[0].id } })] }), () => ({ text: '好了。' }),
    ] });
    expect(r.main).toHaveLength(1);
    expect(r.main[0]).toMatchObject({ type: 'compound', durationMs: 12_000, animations: { loop: { resourceId: 'anim_push_pull_loop' } } });
  });

  it('「字幕里的『点赞』改成『一键三连』」：批量改字', async () => {
    const base = await runRequest({ say: '加字幕', draft: fixtureDraft(), steps: [() => ({ calls: [{ name: 'auto_captions', args: {} }] }), () => ({ text: '好' })] });
    const r = await runRequest({ say: '字幕里的「点赞」改成「一键三连」', draft: base.draft, steps: [
      ({ state }) => ({ calls: [edit('改字', ...[...state.matchAll(/(clip_\d+) \d+-\d+ caption\(\w+\) "([^"]+)"/g)].filter((m) => m[2]!.includes('点赞')).map((m) => ({ name: 'set_text', params: { clipId: m[1], content: m[2]!.replace('点赞', '一键三连') } })))] }), () => ({ text: '改好了。' }),
    ] });
    expect(r.texts.join()).toContain('一键三连');
    expect(r.texts.join()).not.toContain('点赞');
    expect(r.texts).toHaveLength(base.texts.length);
  });

  it('「这个视频多长，有几段？」：只回答，不动草稿', async () => {
    const r = await runRequest({ say: '这个视频多长，有几段？', draft: fixtureDraft(), steps: [({ state }) => ({ text: `总长 ${Number(/全长 (\d+)ms/.exec(state)![1]) / 1000} 秒，主轨有 2 段。` })] });
    expect(r.answer).toBe('总长 32 秒，主轨有 2 段。');
    expect(r.draft).toBe(r.before);
  });
});

describe('一键流程作为工具', () => {
  it('「用这些素材做条 15 秒的旅行混剪」：先列计划，切点全部在拍上，铺满画面', async () => {
    const r = await runRequest({ say: '用这些素材做条15秒的旅行混剪，叫「去海边」', draft: fixtureDraft({ clips: false }), steps: [
      ({ asset }) => ({ calls: [{ name: 'update_plan', args: { steps: [{ title: '了解素材', status: 'doing' }, { title: '卡点剪接' }, { title: '检查画面' }] } }, { name: 'view_asset', args: { assetId: asset('海边空镜'), count: 8 } }] }),
      ({ results }) => { expect(results[1]!.images).toHaveLength(1); return { calls: [{ name: 'beat_montage', args: { style: 'travel', targetMs: 15_000, title: '去海边' } }] }; },
      () => ({ calls: [{ name: 'update_plan', args: { steps: [{ title: '了解素材', status: 'done' }, { title: '卡点剪接', status: 'done' }, { title: '检查画面', status: 'done' }] } }] }), () => ({ text: '15 秒的旅行混剪好了。' }),
    ] });
    expect(r.failures).toEqual([]);
    expect(r.plan.map((s) => s.status)).toEqual(['done', 'done', 'done']);
    const music = of(r, 'audio').find((c) => c.beatsMs.length)!, beat = 60_000 / r.draft.assets[music.assetId]!.analysis!.bpm!;
    // 音乐从小节线开始取用，切点相对它仍在拍上
    expect(((music.source.startMs / beat) % 4 + 0.05) % 4).toBeLessThan(0.1);
    expect(r.main.length).toBeGreaterThanOrEqual(6);
    for (const c of r.main) { const n = c.startMs / beat; expect(Math.abs(n - Math.round(n)) * beat).toBeLessThan(42); expect(covers(r.draft, c as ImageClip)).toBe(true); }
    expect(Math.abs(clipEnd(r.main.at(-1)!) - 15_000)).toBeLessThan(beat * 4);
    // 五个素材都用上，相邻镜头来自不同素材
    expect(new Set(r.main.map((c) => (c as ImageClip).assetId)).size).toBe(5);
    r.main.slice(1).forEach((c, i) => expect((c as ImageClip).assetId).not.toBe((r.main[i] as ImageClip).assetId));
    expect(r.texts[0]).toContain('去海边');
    expect(clipEnd(music)).toBe(clipEnd(r.main.at(-1)!));
  });

  it('「剪成 8 秒精华」：留下讲重点的句子，不从句子中间切开', async () => {
    const draft = fixtureDraft(), talk = draft.tracks.find((t) => t.main)!.clips[0]!.id;
    const r = await runRequest({ say: '把口播剪成8秒左右的精华', draft, steps: [() => ({ calls: [{ name: 'extract_highlights', args: { clipIds: [talk], targetMs: 8000 } }] }), () => ({ text: '剪好了。' })] });
    const text = spoken(r.draft);
    expect(text).toContain('重点来了，价格只要三千块');
    for (const line of timelineSpeech(r.draft).lines) expect(transcriptSegments().some((s) => s.text === line.text), line.text).toBe(true);
    const kept = r.main.filter((c) => (c as VideoClip).assetId === (draft.tracks.find((t) => t.main)!.clips[0] as VideoClip).assetId).reduce((n, c) => n + c.durationMs, 0);
    expect(kept).toBeGreaterThan(4000);
    expect(kept).toBeLessThan(9500);
  });

  it('只要建议：给出依据和打算怎么剪，草稿不变', async () => {
    const editor = new DraftEditor(fixtureDraft()), before = editor.draft, talk = before.tracks.find((t) => t.main)!.clips[0]!.id;
    const ask = async (name: string, params: object) => JSON.parse((await runTool({ id: '', name, args: JSON.stringify(params) }, { scratch: editor, sequenceId: ROOT, signal: new AbortController().signal, onBatch: () => { throw new Error('不应提交'); }, suggest: true })).outcome.content);
    const clean = await ask('clean_speech', { clipIds: [talk] });
    expect(clean).toMatchObject({ ok: true, suggestion: true });
    expect(clean.commands.map((c: { name: string }) => c.name)).toEqual(['delete_ranges']);
    expect(clean.data.transcript.join('\n')).toMatch(/\[停顿\]/);
    expect(clean.data.transcript.join('').replace(/\s/g, '')).toContain('价格只要三千块');
    const best = await ask('extract_highlights', { clipIds: [talk], targetMs: 8000 });
    expect(best.data.moments.some((m: { keep: boolean; text: string }) => m.keep && m.text.includes('价格只要三千块'))).toBe(true);
    expect(best.data.moments.some((m: { keep: boolean }) => !m.keep)).toBe(true);
    expect(editor.draft).toBe(before);
  });

  it('「口播一键精剪」：停顿没了、有字幕、人声处理、跳切有推近', async () => {
    const r = await runRequest({ say: '帮我把口播一键精剪', draft: fixtureDraft({ transcript: false }), steps: [() => ({ calls: [{ name: 'talking_head', args: { music: true } }] }), () => ({ text: '好了。' })] });
    expect(r.failures).toEqual([]);
    const talk = r.main.filter((c) => c.type === 'video' && r.draft.assets[c.assetId]!.hasAudio) as VideoClip[];
    expect(talk.reduce((n, c) => n + c.durationMs, 0)).toBeLessThan(17_500);
    expect(talk.every((c) => c.audio.denoise && c.audio.normalize)).toBe(true);
    expect(new Set(talk.map((c) => c.transform.scale)).size).toBe(2);
    const captions = of(r, 'text') as TextClip[];
    expect(captions.length).toBeGreaterThanOrEqual(5);
    expect(captions.every((c) => c.caption?.highlight)).toBe(true);
    expect(of(r, 'audio').some((c) => c.keyframes['audio.volume'])).toBe(true);
  });

  it('「包装一下，叫『相机测评』」：标题、滤镜、转场、配乐、片尾，剪辑不变', async () => {
    const r = await runRequest({ say: '帮我包装一下，片名叫相机测评，商务一点', draft: fixtureDraft(), steps: [() => ({ calls: [{ name: 'auto_package', args: { title: '相机测评', style: 'business' } }] }), () => ({ text: '好了。' })] });
    expect(r.main.map((c) => [c.id, c.startMs, c.durationMs])).toEqual(r.before.tracks.find((t) => t.main)!.clips.map((c) => [c.id, c.startMs, c.durationMs]));
    expect(r.texts[0]).toContain('相机测评');
    expect(r.texts).toHaveLength(2);
    expect(r.main.every((c) => (c as VideoClip).filter?.resourceId === 'filter_clear')).toBe(true);
    expect((r.main[0] as VideoClip).transition?.resourceId).toBe('transition_dissolve');
    expect(r.totalMs).toBe(32_000);
  });

  it('「套个旅行模板」', async () => {
    const r = await runRequest({ say: '套个旅行模板，标题改成去海边', draft: fixtureDraft({ clips: false }), steps: [
      () => ({ calls: [resource('projectTemplate', '旅行')] }), ({ json }) => ({ calls: [edit('套用模板', { name: 'apply_project_template', params: { templateId: json()[0].id } })] }),
      () => ({ calls: [{ name: 'get_timeline', args: {} }] }), ({ results }) => { const m = /(clip_\d+) 0-\d+ text/.exec(results[0]!.content) ?? /(clip_\d+) \d+-\d+ text/.exec(results[0]!.content)!; return { calls: [{ name: 'get_clip', args: { clipId: m[1] } }] }; },
      ({ json }) => { const { clip } = json(); return { calls: [edit('改标题', { name: 'set_text', params: clip.text.template ? { clipId: clip.id, templateSlots: ['去海边', ...clip.text.template.slots.slice(1)] } : { clipId: clip.id, content: '去海边' } })] }; }, () => ({ text: '好了。' }),
    ] });
    expect(r.main.length).toBeGreaterThan(4);
    expect(r.texts.join()).toContain('去海边');
  });
});

describe('不顺利的时候', () => {
  const add = (content: string) => edit(content, { name: 'add_text', params: { content, atMs: 0, durationMs: 1000 } });
  it('对话超出模型上限：压缩后接着做，已完成的修改不丢、不重复', async () => {
    const long = Array.from({ length: 30 }, (_, i) => [{ role: 'user' as const, text: `<草稿状态>\n${'旧时间线 '.repeat(200)}\n</草稿状态>\n第${i}个要求` }, { role: 'assistant' as const, text: `做完了第${i}个`, calls: [], raw: null }]).flat();
    const r = await runRequest({ say: '再加上甲和乙', draft: fixtureDraft(), history: long, steps: [
      () => ({ calls: [add('甲')] }), new ProviderError('请求被拒绝', 400, { detail: "This model's maximum context length is 65536 tokens" }),
      ({ request, state }) => { expect(request).toContain('<此前对话>'); expect(request).toContain('用户：再加上甲和乙'); expect(request).toContain('apply_edits 「甲」'); expect(request).not.toContain('旧时间线'); expect(state).toContain('"甲"'); return { calls: [add('乙')] }; }, () => ({ text: '都加上了。' }),
    ] });
    expect(r.texts.sort()).toEqual(['乙', '甲'].sort());
    expect(r.notices).toHaveLength(1);
    expect(r.model.turns.at(-1)!.messages.length).toBeLessThan(5);
  });
  it('对话过长时提前压缩', async () => {
    const history = Array.from({ length: 6 }, (_, i) => [{ role: 'user' as const, text: `要求${i} ${'很长的话'.repeat(800)}` }, { role: 'assistant' as const, text: '好', calls: [], raw: null }]).flat();
    const r = await runRequest({ say: '加甲', draft: fixtureDraft(), history, compactAt: 9000, steps: [() => ({ calls: [add('甲')] }), () => ({ text: '好了' })] });
    expect(r.notices[0]).toContain('概要');
    expect(r.model.turns[0]!.messages).toHaveLength(1);
    expect(r.texts).toEqual(['甲']);
  });
  it('回复中途断开：整轮重来', async () => {
    const r = await runRequest({ say: '加甲', draft: fixtureDraft(), steps: [new ProviderError('断开', 0, { interrupted: true }), () => ({ calls: [add('甲')] }), new ProviderError('断开', 0, { interrupted: true }), () => ({ text: '好了' })] });
    expect(r.texts).toEqual(['甲']);
    expect(r.notices).toEqual(['连接中断，正在重试', '连接中断，正在重试']);
  });
  it('一批里有一条出错时整批不生效，改正后重来', async () => {
    const r = await runRequest({ say: '加标题和转场', draft: fixtureDraft(), steps: [
      () => ({ calls: [edit('标题和转场', { name: 'add_text', params: { content: '标题', atMs: 0 } }, { name: 'add_transition', params: { all: true, resourceId: 'transition_fade' } })] }),
      ({ json }) => { expect(json().error).toMatchObject({ path: expect.stringContaining('commands[1]') }); expect(json().error.hint).toBeTruthy(); return { calls: [resource('transition', '叠化')] }; },
      ({ json }) => ({ calls: [edit('标题和转场', { name: 'add_text', params: { content: '标题', atMs: 0 } }, { name: 'add_transition', params: { all: true, resourceId: json()[0].id } })] }), () => ({ text: '好了' }),
    ] });
    expect(r.texts).toEqual(['标题']);
    expect(r.failures).toHaveLength(1);
  });
});
