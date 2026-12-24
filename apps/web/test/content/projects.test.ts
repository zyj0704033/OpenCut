import './canvas-stub.ts';
import { audioAssetOf, call, catalog, clipEnd, createDraft, DraftEditor, mainTrack, type Asset, type Draft } from '@opencut/core';
import { describe, expect, it } from 'vitest';
import { beatMs, buildProjectCalls, templateDurationMs } from '@/content/projects/build.ts';
import { songs } from '@/content/audio/studio/songs.ts';
import { projectTemplates, type ProjectTemplate } from '@/content/projects/templates.ts';

type Kind = 'image' | 'video' | 'short';
const asset = (id: string, kind: Kind) => call('add_asset', { type: kind === 'image' ? 'image' : 'video', name: id, source: { kind: 'file', key: id }, width: 1600, height: 1200, ...(kind === 'image' ? {} : { durationMs: kind === 'short' ? 900 : 60_000, hasAudio: true, fps: 30 }) });
function apply(t: ProjectTemplate, kind: (i: number) => Kind = () => 'image', editor = new DraftEditor(createDraft({ id: 'd' }))) {
  const added = editor.run(t.slots.map((_, i) => asset(`m${i}`, kind(i))));
  if (!added.ok) throw new Error(added.error.message);
  const media = added.results.map((r) => editor.draft.assets[(r as { assetId: string }).assetId]!) as Asset[];
  const r = editor.run(buildProjectCalls(t, editor.draft, media), { label: t.name });
  if (!r.ok) throw new Error(`${t.id}: ${r.error.message} ${r.error.path ?? ''}`);
  return editor;
}
const all = (d: Draft) => d.tracks.flatMap((t) => t.clips);

describe('成片模板', () => {
  it('登记在内容目录，可以搜索', () => {
    expect(projectTemplates.map((t) => t.id)).toEqual(catalog.list('projectTemplate').map((t) => t.id));
    expect(catalog.search({ kind: 'projectTemplate', text: '旅行' }).map((t) => t.id)).toContain('project_travel');
  });
  it('一拍的短字留出看清的时间', () => {
    const words = all(apply(projectTemplates.find((t) => t.id === 'project_beat')!).draft).filter((c) => c.type === 'text' && c.durationMs < 900);
    expect(words.length).toBeGreaterThanOrEqual(4);
    for (const c of words) if (c.type === 'text') expect(c.animations.in!.durationMs).toBeLessThan(c.durationMs * 0.4);
  });
  it('强调点落在配乐的段落起点', () => {
    // 预告片的片名、卡点的爆发都要踩在音乐推起的那一拍
    const starts = (id: string) => { const song = songs.find((s) => `music_${s.id}` === id)!; let bar = 0; return song.form.map((s) => { const at = bar * (song.steps ?? 16) / 4; bar += s.bars; return at; }); };
    const trailer = projectTemplates.find((t) => t.id === 'project_trailer')!;
    expect(starts(trailer.music)).toContain((trailer.musicBeat ?? 0) + 32);
  });
  it('数量与引用', () => {
    expect(projectTemplates.length).toBeGreaterThanOrEqual(8);
    expect(new Set(projectTemplates.map((t) => t.id)).size).toBe(projectTemplates.length);
    for (const t of projectTemplates) for (const x of t.texts) if (x.template) expect(x.slots!.length, `${t.id} ${x.template}`).toBeLessThanOrEqual(catalog.getOf('textTemplate', x.template)!.slots.length);
  });
  it.each(projectTemplates.map((t) => [t.name, t] as const))('%s 能完整展开', (_name, t) => {
    const { draft } = apply(t), main = mainTrack(draft), total = templateDurationMs(t);
    expect(draft.canvas.ratio).toBe(t.ratio);
    expect(main.clips.length).toBe(t.slots.length);
    expect(Math.abs(clipEnd(main.clips.at(-1)!) - total)).toBeLessThan(40);
    // 文字、贴纸、特效都在成片范围内；音效允许留尾音
    for (const c of all(draft)) if (c.type !== 'audio') expect(clipEnd(c), `${t.id} ${c.type} ${c.id}`).toBeLessThanOrEqual(total + 40);
    // 剪切点落在配乐的拍上，误差不超过一帧
    let beats = 0;
    for (const [i, c] of main.clips.entries()) { expect(Math.abs(c.startMs - beats * beatMs(t)), `${t.id} 第 ${i} 段`).toBeLessThan(34); beats += t.slots[i]!.beats; }
    const music = all(draft).find((c) => c.type === 'audio' && Math.abs(c.durationMs - total) < 60);
    expect(music, `${t.id} 的配乐应与画面等长`).toBeTruthy();
    expect(draft.assets[(music as { assetId: string }).assetId]!.analysis?.beatsMs?.length).toBeGreaterThan(20);
    expect(main.clips.filter((c) => 'transition' in c && c.transition).length).toBe(t.slots.slice(0, -1).filter((s) => s.transition).length);
  });
  it('视频素材过短时放慢填满，卡点不变', () => {
    const t = projectTemplates[0]!, { draft } = apply(t, (i) => (i % 2 ? 'short' : 'video')), main = mainTrack(draft);
    expect(Math.abs(clipEnd(main.clips.at(-1)!) - templateDurationMs(t))).toBeLessThan(120);
  });
  it('一次撤销全部收回', () => { const t = projectTemplates[3]!, editor = apply(t); editor.undo(); expect(all(editor.draft).length).toBe(0); expect(editor.draft.canvas.ratio).toBe(createDraft({ id: 'x' }).canvas.ratio); });
  it('接在已有内容后面时不改画布', () => {
    const editor = apply(projectTemplates[0]!), ratio = editor.draft.canvas.ratio, end = clipEnd(mainTrack(editor.draft).clips.at(-1)!), t = projectTemplates[2]!;
    apply(t, () => 'image', editor);
    expect(editor.draft.canvas.ratio).toBe(ratio);
    expect(mainTrack(editor.draft).clips[projectTemplates[0]!.slots.length]!.startMs).toBe(end);
  });
});
describe('配乐节拍', () => {
  it('节拍点等距且不越界', () => { const a = audioAssetOf(catalog.getOf('music', 'music_edm_drop')!).analysis!, beats = a.beatsMs!; expect(a.bpm).toBe(128); expect(beats[0]).toBe(0); expect(beats[4]).toBe(1875); expect(beats.at(-1)!).toBeLessThan(64_375); });
  it('音效没有节拍', () => { expect(audioAssetOf(catalog.getOf('sfx', 'sfx_pop')!).analysis!.beatsMs).toBeUndefined(); });
});
