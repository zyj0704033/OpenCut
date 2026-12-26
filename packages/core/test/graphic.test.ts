import { describe, expect, it } from 'vitest';
import {
  GraphicSchema, catalog, clipEnd, copyClips, createDraft, diffDrafts, graphicProblem, graphicTimings, parseDraft, realignGraphic, refitGraphic, runQuery, serializeDraft, speechAnchor, summarizeDraft,
  type Clip, type Graphic, type GraphicParam,
} from './deps.ts';
import { newEditor } from './helpers.ts';

const SOURCE = 'export default function Title() { return null; } // 源码标记';
const params: GraphicParam[] = [
  { key: 'title', label: '标题', type: 'text' }, { key: 'value', label: '数值', type: 'number', min: 0, max: 100, unit: '%' }, { key: 'hitMs', label: '出现', type: 'time' },
  { key: 'rows', label: '数据', type: 'table', columns: [{ key: 'name', label: '名称', type: 'text' }, { key: 'v', label: '值', type: 'number' }] },
];
const graphic = (props: Graphic['props'] = {}, extra: Partial<Graphic> = {}): Graphic => GraphicSchema.parse({
  engine: 'remotion', files: { 'index.tsx': SOURCE }, props: { title: '增长', value: 30, hitMs: 1000, rows: [{ name: '甲', v: 1 }], ...props }, params, width: 1920, height: 1080, fps: 30, durationMs: 4000, ...extra,
});
type T = ReturnType<typeof newEditor>;
let serial = 0;
const addGraphic = (t: T, g = graphic(), durationMs = g.durationMs) => t.run('add_asset', { type: 'video', name: '标题动效', source: { kind: 'file', key: `g${++serial}` }, durationMs, width: g.width, height: g.height, fps: g.fps, hasAlpha: true, graphic: g }).assetId;
/** 主轨 20 秒口播，第 6 秒说「价格」；动效在 5–9 秒，1000ms 处对着它 */
function setup() {
  const t = newEditor();
  const words = [...'今天先聊聊价格然后再说质量'].map((text, i) => ({ text, startMs: 1000 + i * 1000, endMs: 1900 + i * 1000 }));
  const talk = t.asset('video', 20_000, { analysis: { transcript: [{ startMs: 1000, endMs: 13_900, text: '今天先聊聊价格然后再说质量', words }] } });
  t.run('add_clip', { assetId: talk });
  const g = graphic({}, { params: params.map((p) => (p.key === 'hitMs' ? { ...p, anchor: { assetId: talk, sourceMs: 6000, text: '价格' } } : p)) });
  const assetId = addGraphic(t, g), { clipId } = t.run('add_clip', { assetId, atMs: 5000, trackId: 'overlay' });
  return { ...t, talk, g, assetId, clipId };
}

describe('动效素材', () => {
  it('同一画面但参数不同时各存一份；重复导入原文件仍返回已有的', () => {
    const t = newEditor(), base = { type: 'video' as const, name: 'a', source: { kind: 'file' as const, key: 'same' }, durationMs: 4000, width: 10, height: 10 };
    const a = t.run('add_asset', { ...base, graphic: graphic() }), b = t.run('add_asset', { ...base, graphic: graphic({ title: '改' }) });
    expect(b.assetId).not.toBe(a.assetId);
    expect(t.run('add_asset', { ...base, graphic: graphic() })).toEqual({ assetId: a.assetId, existed: true });
    expect(t.run('add_asset', base).existed).toBe(true);
  });
  it('源码只收文本文件，路径不能离开文件夹', () => {
    for (const path of ['../a.ts', 'a/../b.ts', '.env.ts', 'a.sh', 'x/.y.ts']) expect(GraphicSchema.safeParse({ ...graphic(), files: { 'index.tsx': '', [path]: '' } }).success, path).toBe(false);
    expect(GraphicSchema.safeParse({ ...graphic(), files: { 'a.tsx': '' } }).success).toBe(false);
    expect(GraphicSchema.safeParse({ ...graphic(), files: { 'index.tsx': '', 'parts/bar.tsx': '' } }).success).toBe(true);
  });
  it('渲染前能指出参数与取值的问题', () => {
    expect(graphicProblem(graphic())).toBeNull();
    expect(graphicProblem(graphic({ value: 200 }))).toContain('数值');
    expect(graphicProblem(graphic({ rows: [{ name: '甲', v: 'x' }] }))).toContain('第 1 行');
    expect(graphicProblem({ ...graphic(), params: [...params, params[0]!] })).toContain('重复');
    expect(graphicProblem({ ...graphic(), props: {} })).toContain('title');
  });
  it('没有动效的旧草稿照常打开，版本号不变', () => {
    const { graphic: _, ...old } = { graphic: 0, ...JSON.parse(serializeDraft(createDraft({ id: 'old' }))) as object };
    expect(parseDraft(old).schemaVersion).toBe(2);
  });
});

describe('更新动效', () => {
  it('保留位置、动画、关键帧、变速；撤销回到旧画面', () => {
    const t = setup();
    t.run('set_properties', { clipIds: [t.clipId], properties: { 'transform.scale': 0.5, 'transform.x': 0.2 } });
    t.run('set_animation', { clipIds: [t.clipId], slot: 'in', resourceId: catalog.list('animation').find((a) => a.slot === 'in' && a.target === 'picture')!.id });
    t.run('add_keyframes', { clipId: t.clipId, keyframes: [{ path: 'opacity', timeMs: 500, value: 0.5 }] });
    const before = t.draft(), clip = t.clip(t.clipId);
    const r = t.editor.run([{ name: 'add_asset', params: { type: 'video', name: '标题动效', source: { kind: 'file', key: 'v2' }, durationMs: 4000, width: 1920, height: 1080, graphic: graphic({ title: '新' }) } }, { name: 'replace_graphic', params: { clipId: t.clipId, assetId: '$0.assetId' } }]);
    expect(r.ok).toBe(true);
    const next = t.clip<'video'>(t.clipId);
    expect({ ...next, assetId: '' }).toEqual({ ...clip, assetId: '' });
    expect(t.draft().assets[next.assetId]!.graphic!.props.title).toBe('新');
    expect(t.draft().assets[t.assetId], '没人用的旧版本不留在素材里').toBeUndefined();
    expect(diffDrafts(before, t.draft()).map((c) => c.text).join()).toMatch(/更新动效（.*标题 "增长" → "新"/);
    t.editor.undo();
    expect({ ...t.draft(), nextId: before.nextId }).toEqual(before);
  });
  it('只改被选中的片段，分割出的另一半和副本不变', () => {
    const t = setup(), { rightId } = t.run('split_clips', { clipIds: [t.clipId], atMs: 7000 }).splits[0]!;
    t.run('replace_graphic', { clipId: t.clipId, assetId: addGraphic(t) });
    expect(t.clip<'video'>(rightId).assetId).toBe(t.assetId);
    expect(t.draft().assets[t.assetId]).toBeDefined();
    expect(t.clip<'video'>(t.clipId).source).toEqual({ startMs: 0, durationMs: 2000 });
  });
  it('时长变化：没剪过的随之伸缩，剪过的保持选区，whole 露出全部', () => {
    const t = setup();
    t.run('replace_graphic', { clipId: t.clipId, assetId: addGraphic(t, graphic({}, { durationMs: 6000 })) });
    expect(t.clip(t.clipId)).toMatchObject({ startMs: 5000, durationMs: 6000 });
    t.run('replace_graphic', { clipId: t.clipId, assetId: addGraphic(t, graphic({}, { durationMs: 2000 })) });
    expect(t.clip(t.clipId).durationMs).toBe(2000);
    t.run('trim_clip', { clipId: t.clipId, endMs: 6000 });
    t.run('replace_graphic', { clipId: t.clipId, assetId: addGraphic(t, graphic({}, { durationMs: 5000 })) });
    expect(t.clip(t.clipId).durationMs).toBe(1000);
    t.run('replace_graphic', { clipId: t.clipId, assetId: addGraphic(t, graphic({}, { durationMs: 5000 })), whole: true });
    expect(t.clip(t.clipId).durationMs).toBe(5000);
    t.run('set_speed', { clipIds: [t.clipId], rate: 2 });
    t.run('replace_graphic', { clipId: t.clipId, assetId: addGraphic(t, graphic({}, { durationMs: 8000 })) });
    expect(t.clip(t.clipId).durationMs).toBe(4000);
  });
  it('变长后放不下时换到上方轨道，后面的片段不动', () => {
    const t = setup(), { trackId } = t.run('add_clip', { assetId: addGraphic(t), atMs: 9000, trackId: 'overlay' }) as { trackId: string }, next = t.draft().tracks.find((x) => x.id === trackId)!.clips.at(-1)!;
    expect(next.startMs).toBe(9000);
    const r = t.run('replace_graphic', { clipId: t.clipId, assetId: addGraphic(t, graphic({}, { durationMs: 6000 })) });
    expect(r.trackId).not.toBe(trackId);
    expect(t.clip(t.clipId)).toMatchObject({ startMs: 5000, durationMs: 6000 });
    expect(t.clip(next.id).startMs).toBe(9000);
  });
  it('普通视频和普通素材不能用它', () => {
    const t = setup();
    expect(t.fail('replace_graphic', { clipId: t.main()[0]!.id, assetId: t.assetId }).hint).toContain('replace_clip_asset');
    expect(t.fail('replace_graphic', { clipId: t.clipId, assetId: t.talk }).code).toBe('TYPE_MISMATCH');
  });
  it('剪掉中间几段时动效缩短而不切成几段', () => {
    const t = setup();
    t.run('delete_ranges', { ranges: [{ startMs: 5500, endMs: 5800 }, { startMs: 7000, endMs: 8000 }] });
    const clips = t.draft().tracks.flatMap((x) => x.clips).filter((c) => c.type === 'video' && c.assetId === t.assetId);
    expect(clips.map((c) => [c.id, c.startMs, c.durationMs])).toEqual([[t.clipId, 5000, 2700]]);
    expect((clips[0] as Extract<Clip, { type: 'video' }>).source).toEqual({ startMs: 0, durationMs: 2700 });
  });
});

describe('复制与文件', () => {
  it('同一草稿里的副本共用素材；复制到别的草稿带上源码，时刻对应到那边的同一份口播', () => {
    const t = setup();
    const [copy] = t.run('duplicate_clips', { clipIds: [t.clipId] }).clipIds;
    expect(t.clip<'video'>(copy!).assetId).toBe(t.assetId);
    const board = copyClips(t.draft(), [t.clipId])!, other = newEditor();
    other.asset('image', 0); // 占掉一个编号，两边的素材 ID 不同
    const paste = () => { const [id] = other.run('paste_clips', { clipboard: board, atMs: 0 }).clipIds; return other.draft().assets[other.clip<'video'>(id!).assetId]!; };
    const alone = paste();
    // 去掉或换过对应关系之后仍认得出是同一份，不会越粘越多
    for (let i = 0; i < 2; i++) expect(paste().id).toBe(alone.id);
    expect(alone.graphic!.files).toEqual(t.g.files);
    expect(alone.graphic!.params.find((p) => p.key === 'hitMs')!.anchor, '那边没有这段口播').toBeUndefined();
    const { id: _, ...talk } = t.draft().assets[t.talk]!, third = newEditor();
    third.asset('image', 0);
    const talkId = third.run('add_asset', talk).assetId, [pasted] = third.run('paste_clips', { clipboard: board, atMs: 0 }).clipIds;
    expect(third.draft().assets[third.clip<'video'>(pasted!).assetId]!.graphic!.params.find((p) => p.key === 'hitMs')!.anchor!.assetId).toBe(talkId);
    for (let i = 0; i < 2; i++) third.run('paste_clips', { clipboard: board, atMs: 0 });
    expect(Object.values(third.draft().assets).filter((a) => a.graphic)).toHaveLength(1);
  });
  it('存成 JSON 再打开内容一致', () => {
    const t = setup();
    expect(parseDraft(serializeDraft(t.draft()))).toEqual(t.draft());
  });
});

describe('给模型看的内容', () => {
  it('摘要与查询说明参数和取值，不带源码', () => {
    const t = setup(), text = summarizeDraft(t.draft(), { catalog });
    expect(text).toContain('video(动效)');
    expect(text).toMatch(/title\(标题\)="增长" value\(数值\)=30% hitMs\(出现\)=1000ms/);
    expect(text).toContain('hitMs 对应「价格」，在 6000');
    const seen = [text, ...[['get_clip', { clipId: t.clipId }], ['get_asset', { assetId: t.assetId }]].map(([n, p]) => JSON.stringify(runQuery(t.draft(), n as string, p, catalog)))];
    for (const s of seen) expect(s).not.toContain('源码标记');
    expect(seen[1]).toContain('增长');
    expect(t.draft().assets[t.assetId]!.graphic!.files['index.tsx']).toBe(SOURCE);
  });
});

describe('时刻对齐', () => {
  const change = (t: ReturnType<typeof setup>) => realignGraphic(t.draft(), 'root', t.clip(t.clipId));
  it('没有变动时不提示', () => {
    const t = setup();
    expect(graphicTimings(t.draft(), 'root', t.clip(t.clipId))).toEqual([{ key: 'hitMs', label: '出现', text: '价格', valueMs: 1000, atMs: 6000, spokenMs: 6000 }]);
    expect(change(t)).toBeNull();
  });
  it('话还在片段里：只改时刻', () => {
    const t = setup();
    t.run('move_clips', { moves: [{ clipId: t.clipId, startMs: 4500 }] });
    expect(change(t)).toEqual({ props: { hitMs: 1500 } });
    expect(summarizeDraft(t.draft())).toContain('已错位');
  });
  it('话跑到片段外面：移动片段，画面不用重做', () => {
    const t = setup();
    t.run('move_clips', { moves: [{ clipId: t.clipId, startMs: 12_000 }] });
    expect(change(t)).toEqual({ props: {}, startMs: 5000 });
  });
  it('剪掉片段中间一段：按新长度重做', () => {
    const t = setup();
    t.run('delete_ranges', { ranges: [{ startMs: 5000, endMs: 5500 }] });
    expect(change(t)).toEqual({ props: { hitMs: 500 }, durationMs: 3500, whole: true });
  });
  it('那句话被剪掉：说明而不乱动', () => {
    const t = setup();
    t.run('delete_ranges', { ranges: [{ startMs: 5900, endMs: 6500 }] });
    expect(graphicTimings(t.draft(), 'root', t.clip(t.clipId))[0]!.spokenMs).toBeNull();
    expect(change(t)).toBeNull();
  });
  it('变速和掐头后仍按画面里的时刻换算', () => {
    const t = setup();
    t.run('trim_clip', { clipId: t.clipId, startMs: 5500 });
    expect(graphicTimings(t.draft(), 'root', t.clip(t.clipId))[0]).toMatchObject({ valueMs: 1000, atMs: 6000, spokenMs: 6000 });
    expect(refitGraphic(t.draft(), t.clip(t.clipId))).toEqual({ props: { hitMs: 500 }, durationMs: 3500, whole: true });
    t.run('set_speed', { clipIds: [t.clipId], rate: 2 });
    expect(change(t)!.props.hitMs).toBe(1000);
    expect(clipEnd(t.clip(t.clipId))).toBe(7267);
  });
  it('按播放头取对应的话；没人说话处取不到', () => {
    const t = setup();
    expect(speechAnchor(t.draft(), 'root', 6200)).toMatchObject({ assetId: t.talk, sourceMs: 6200 });
    expect(speechAnchor(t.draft(), 'root', 6200)!.text.startsWith('价格')).toBe(true);
    expect(speechAnchor(t.draft(), 'root', 18_000)).toBeNull();
  });
});
