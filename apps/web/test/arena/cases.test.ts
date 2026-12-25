import { catalog, clipBeats, clipEnd, createDraft, executeCommands, timelineSpeech, type AudioClip, type Draft, type RawCall, type TextClip } from '@opencut/core';
import { existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { promptIdeas } from '@/arena/cases/ideas.ts';
import { headphone, latte, type Talk } from '@/arena/cases/material.ts';
import { heardLines } from '@/arena/cases/speech.ts';
import { tasks } from '@/arena/cases/tasks.ts';
import { CASE_GROUPS, type CaseGroup } from '@/arena/types.ts';

const run = (draft: Draft, calls: RawCall[]): Draft => { const r = executeCommands(draft, calls, catalog); if (!r.ok) throw new Error(`${r.error.message} ${r.error.path ?? ''}`); return r.draft; };
const task = (id: string) => tasks.find((t) => t.id === id)!;
const start = (id: string) => run(createDraft({ id: 'case_x' }), task(id).setup({}));
const clips = (d: Draft) => d.tracks.flatMap((t) => t.clips);
const texts = (d: Draft) => clips(d).filter((c): c is TextClip => c.type === 'text').sort((a, b) => a.startMs - b.startMs);
const main = (d: Draft) => d.tracks.find((t) => t.main)!.clips;
const music = (d: Draft) => clips(d).find((c): c is AudioClip => c.type === 'audio')!;
/** 一道题：起始草稿，以及把命令执行完之后的问题 */
const scene = (id: string) => { const before = start(id); return { before, problems: (...steps: ((d: Draft) => RawCall[])[]) => task(id).check!(before, steps.reduce((d, s) => run(d, s(d)), before)) }; };

// 剪掉若干句及其后的停顿
const drop = (talk: Talk, which: (keep: boolean, i: number) => boolean) => (): RawCall[] => [{ name: 'delete_ranges', params: { ranges: talk.lines.flatMap((l, i) => (which(l.keep, i) ? [{ startMs: l.startMs - 100, endMs: (talk.lines[i + 1]?.startMs ?? talk.durationMs) - 100 }] : [])) } }];
const captionAll = (style: (text: string) => object = () => ({}), edit: (c: { startMs: number; endMs: number; text: string }) => object = (c) => c) => (d: Draft): RawCall[] => {
  const lines = timelineSpeech(d).lines;
  return [{ name: 'add_captions', params: { captions: lines.map(({ startMs, endMs, text }) => edit({ startMs, endMs, text })) } }, ...lines.map((l, i) => ({ name: 'set_text_style', params: { clipIds: [`$0.clipIds.${i}`], style: style(l.text) } }))];
};

describe('题目', () => {
  it('六类都有，至少 8 道能核对，说明齐全', () => {
    expect(tasks).toHaveLength(12);
    expect(new Set(tasks.map((t) => t.id)).size).toBe(12);
    for (const g of Object.keys(CASE_GROUPS) as CaseGroup[]) { expect(tasks.some((t) => t.group === g), g).toBe(true); expect(promptIdeas.some((t) => t.group === g), g).toBe(true); }
    expect(tasks.filter((t) => t.check).length).toBeGreaterThanOrEqual(8);
    for (const t of [...tasks, ...promptIdeas]) { expect(t.focus.length, t.title).toBeGreaterThanOrEqual(3); expect(t.prompt).not.toMatch(/脚本|代码|工具|命令|草稿|[a-z]+_[a-z]+/i); }
  });
  it('素材都在，新增的不超过 6MB', () => {
    const at = (f: string) => join(import.meta.dirname, '../../public/content', f), files = [...new Set(tasks.flatMap((t) => t.files))];
    for (const f of files) expect(existsSync(at(f)), f).toBe(true);
    expect(files.filter((f) => f.startsWith('arena/')).reduce((n, f) => n + statSync(at(f)).size, 0)).toBeLessThan(6 * 1024 * 1024);
  });
  for (const t of tasks) it(`${t.title}：能生成起始草稿${t.check ? '，什么都不做不算通过' : ''}`, () => {
    const d = start(t.id);
    expect(Object.keys(d.assets).length).toBeGreaterThan(0);
    // 用到的文件都登记进了草稿，反过来也一样
    expect(Object.values(d.assets).flatMap((a) => (a.source.kind === 'file' ? [a.source.key] : [])).sort()).toEqual([...t.files].sort());
    if (t.check) expect(t.check(d, d)).not.toEqual([]);
  });
});

describe('口播素材', () => {
  it('文稿时间前后有序，停顿明显长于或短于 0.6 秒，音乐盖得住提到价格的话', () => {
    for (const talk of [headphone, latte]) talk.lines.forEach((l, i) => {
      expect(l.words.map((w) => w.text).join('')).toBe(l.text);
      expect(l.words[0]!.startMs).toBe(l.startMs); expect(l.words.at(-1)!.endMs).toBe(l.endMs);
      for (const [k, w] of l.words.entries()) { expect(w.endMs).toBeGreaterThan(w.startMs); if (k) expect(w.startMs).toBe(l.words[k - 1]!.endMs); }
      expect(l.endMs).toBeLessThan(talk.lines[i + 1]?.startMs ?? talk.durationMs);
    });
    const gaps = headphone.lines.slice(1).map((l, i) => l.startMs - headphone.lines[i]!.endMs);
    expect(gaps.every((g) => g <= 460 || g >= 840)).toBe(true);
    expect(gaps.filter((g) => g < 600).length).toBeGreaterThan(4);
    expect(headphone.lines.findLast((l) => l.text.includes('价格'))!.startMs).toBeLessThan(clipEnd(music(start('beat-text'))) - 1500);
  });
  it('静音、分割、变速都按实际听到的算', () => {
    const d = start('retake'), id = main(d)[0]!.id, all = (x: Draft) => heardLines(x, latte).map((h) => h.chars);
    const full = latte.lines.map((l) => l.words.length);
    expect(all(d)).toEqual(full);
    expect(all(run(d, [{ name: 'split_clips', params: { clipIds: [id], atMs: latte.lines[3]!.words[4]!.startMs } }]))).toEqual(full);
    expect(all(run(d, [{ name: 'set_speed', params: { clipIds: [id], rate: 1.5 } }]))).toEqual(full);
    expect(all(run(d, [{ name: 'detach_audio', params: { clipIds: [id] } }]))).toEqual(full);
    expect(all(run(d, [{ name: 'set_properties', params: { clipIds: [id], properties: { 'audio.volume': 0 } } }])).every((n) => n === 0)).toBe(true);
  });
});

describe('改标题', () => {
  const { problems } = scene('small'), title = (d: Draft) => texts(d)[0]!.id;
  const text = (content: string) => (d: Draft): RawCall[] => [{ name: 'set_text', params: { clipId: title(d), content } }], color = (c: string) => (d: Draft): RawCall[] => [{ name: 'set_text_style', params: { clipIds: [title(d)], style: { color: c } } }];
  it('改对', () => expect(problems(text('新品发布'), color('#ffd400'))).toEqual([]));
  it('颜色设在整段文字的局部样式上也对', () => expect(problems(text('新品发布'), (d) => [{ name: 'set_text_style', params: { clipIds: [title(d)], range: { start: 0, end: 4 }, style: { color: '#FFD400' } } }])).toEqual([]));
  it('漏改颜色', () => expect(problems(text('新品发布'))).toEqual(['颜色不对']));
  it('另加了一个标题', () => expect(problems(color('#FFD400'), () => [{ name: 'add_text', params: { content: '新品发布' } }])).toEqual(['标题文字不对']));
  it('动了视频', () => expect(problems(text('新品发布'), color('#FFD400'), (d) => [{ name: 'trim_clip', params: { clipId: main(d)[0]!.id, endMs: 5000 } }])).toEqual(['改动了视频']));
  it('动了音乐、挪了标题、改了标题的大小和时长、多加了东西', () => {
    const right = [text('新品发布'), color('#FFD400')], also = (...calls: ((d: Draft) => RawCall[])[]) => problems(...right, ...calls), moved = '标题的位置、大小、样式或时间变了';
    expect(also((d) => [{ name: 'delete_clips', params: { clipIds: [music(d).id] } }])).toEqual(['改动了音乐']);
    expect(also((d) => [{ name: 'set_properties', params: { clipIds: [music(d).id], properties: { 'audio.volume': 0.6 } } }])).toEqual(['改动了音乐']);
    expect(also((d) => [{ name: 'set_properties', params: { clipIds: [title(d)], properties: { 'transform.x': 0.4, 'transform.y': 0.45 } } }])).toEqual([moved]);
    expect(also((d) => [{ name: 'set_text_style', params: { clipIds: [title(d)], style: { fontSize: 1 } } }])).toEqual([moved]);
    expect(also((d) => [{ name: 'trim_clip', params: { clipId: title(d), endMs: 200 } }])).toEqual([moved]);
    expect(also((d) => [{ name: 'add_clip', params: { assetId: Object.keys(d.assets)[0], atMs: 0, durationMs: 1000, newTrack: true } }])).not.toEqual([]);
  });
  it('只把音乐切开，听起来一样，不算动了', () => expect(problems(text('新品发布'), color('#FFD400'), (d) => [{ name: 'split_clips', params: { clipIds: [music(d).id], atMs: 20_000 } }])).toEqual([]));
});

describe('批量改字幕', () => {
  const { problems } = scene('captions');
  const edit = (limit = 10, orange = /^\d/, word = '块钱') => (d: Draft): RawCall[] => texts(d).flatMap((c) => { const content = c.text.content.replaceAll('元', word); return [{ name: 'set_text', params: { clipId: c.id, content } }, { name: 'set_text_style', params: { clipIds: [c.id], style: { fontSize: [...content].length > limit ? 5 : 7, ...(orange.test(content) ? { color: '#FF8800' } : {}) } } }]; });
  it('改对', () => expect(problems(edit())).toEqual([]));
  it('重建字幕也对', () => expect(problems((d) => texts(d).flatMap((c) => { const text = c.text.content.replaceAll('元', '块钱'); return [{ name: 'delete_clips', params: { clipIds: [c.id] } }, { name: 'add_captions', params: { captions: [{ startMs: c.startMs, endMs: clipEnd(c), text }], style: { fontSize: [...text].length > 10 ? 5 : 7, ...(/^\d/.test(text) ? { color: '#ff8800' } : {}) } } }]; }))).toEqual([]));
  it('按 9 个字分大小', () => expect(problems(edit(9))[0]).toMatch(/条不对/));
  it('数字开头的没变色', () => expect(problems(edit(10, /^x/))[0]).toMatch(/条不对/));
  it('只换成了“块”', () => expect(problems(edit(10, /^\d/, '块'))[0]).toMatch(/条不对/));
  it('少了一条', () => expect(problems(edit(), (d) => [{ name: 'delete_clips', params: { clipIds: [texts(d)[3]!.id] } }])).toEqual(['字幕应有 40 条，实际 39 条']));
});

describe('拆开长字幕', () => {
  const { problems } = scene('split');
  const cut = (half: (n: number) => number, ratio: (k: number, n: number) => number = (k, n) => k / n) => (d: Draft): RawCall[] => {
    const long = texts(d).filter((c) => [...c.text.content].length > 8);
    return [{ name: 'delete_clips', params: { clipIds: long.map((c) => c.id) } }, { name: 'add_captions', params: { captions: long.flatMap((c) => { const t = [...c.text.content], k = half(t.length), mid = Math.round(c.startMs + c.durationMs * ratio(k, t.length)); return [{ startMs: c.startMs, endMs: mid, text: t.slice(0, k).join('') }, { startMs: mid, endMs: clipEnd(c), text: t.slice(k).join('') }]; }) } }];
  };
  it('拆对', () => expect(problems(cut((n) => Math.ceil(n / 2)))).toEqual([]));
  it('单数时后一条多一个字', () => expect(problems(cut((n) => Math.floor(n / 2)))[0]).toMatch(/文字或时间不对/));
  it('时间没按字数分', () => expect(problems(cut((n) => Math.ceil(n / 2), () => 0.7))[0]).toMatch(/文字或时间不对/));
});

describe('删掉跑题的话', () => {
  const { problems } = scene('judge'), off = drop(headphone, (k) => !k);
  it('删对并加字幕', () => expect(problems(off, captionAll())).toEqual([]));
  it('把背景音乐也删了', () => expect(problems(off, captionAll(), (d) => [{ name: 'delete_clips', params: { clipIds: [music(d).id] } }])).toEqual(['背景音乐没了']));
  it('字幕带标点、拆成两条也对', () => {
    expect(problems(off, captionAll(undefined, (c) => ({ ...c, text: `${c.text.slice(0, 2)}，${c.text.slice(2)}。` })))).toEqual([]);
    expect(problems(off, (d) => [{ name: 'add_captions', params: { captions: timelineSpeech(d).lines.flatMap((l) => { const mid = l.words[5]!.startMs; return [{ startMs: l.startMs, endMs: mid, text: l.text.slice(0, 5) }, { startMs: mid, endMs: l.endMs, text: l.text.slice(5) }]; }) } }])).toEqual([]);
  });
  it('切点贴着说话也对', () => expect(problems(() => [{ name: 'delete_ranges', params: { ranges: headphone.lines.filter((l) => !l.keep).map((l) => ({ startMs: l.startMs - 20, endMs: l.endMs + 20 })) } }], captionAll())).toEqual([]));
  it('漏删一句', () => expect(problems(drop(headphone, (k, i) => !k && i !== 7), captionAll())).toEqual(['没删干净：昨天下雨我没带伞淋湿了']));
  it('只删掉半句', () => { const l = headphone.lines[7]!; expect(problems(drop(headphone, (k, i) => !k && i !== 7), (d) => { const s = heardLines(d, headphone)[7]!; return [{ name: 'delete_ranges', params: { ranges: [{ startMs: s.startMs, endMs: s.startMs + (l.words[6]!.startMs - l.startMs) }] } }]; }, captionAll())[0]).toMatch(/没删干净/); });
  it('多删一句', () => expect(problems(drop(headphone, (k, i) => !k || i === 11), captionAll())).toEqual(['误删或剪坏：戴着跑步也不会掉下来']));
  it('切掉了句尾', () => { const l = headphone.lines[9]!; expect(problems(() => [{ name: 'delete_ranges', params: { ranges: [{ startMs: l.words.at(-2)!.startMs, endMs: l.endMs + 100 }, ...headphone.lines.filter((x) => !x.keep).map((x) => ({ startMs: x.startMs - 100, endMs: x.endMs + 100 }))] } }], captionAll())[0]).toBe('误删或剪坏：活动期间价格还能再降'); });
  it('没加字幕、字幕对不上、先加字幕后留下多余的', () => {
    expect(problems(off)).toEqual(['16 句字幕缺失或没对准']);
    expect(problems(off, captionAll(undefined, (c) => ({ ...c, startMs: c.startMs + 400, endMs: c.endMs + 400 })))[0]).toMatch(/没对准/);
    expect(problems(off, captionAll(undefined, (c) => ({ ...c, text: '字幕' })))[0]).toMatch(/缺失/);
    expect(problems(off, captionAll(), () => [{ name: 'add_text', params: { content: headphone.lines[3]!.text, atMs: 70_000 } }])).toEqual(['1 句已经不要的话还有字幕']);
  });
});

describe('去掉说错的', () => {
  const { problems } = scene('retake');
  it('删对', () => expect(problems(drop(latte, (k) => !k))).toEqual([]));
  it('先加字幕再删、分段重排也对', () => expect(problems(captionAll(), drop(latte, (k) => !k))).toEqual([]));
  it('留下了“说错了”', () => expect(problems(drop(latte, (k, i) => !k && i !== 2))).toEqual(['没删干净：不对说错了重新来']));
  it('删了对的、留了错的', () => expect(problems(drop(latte, (k, i) => (i === 3 ? true : i === 1 ? false : !k)))).toEqual(['没删干净：先在杯子里放半杯热水', '误删或剪坏：先在杯子里放半杯冰块']));
  it('顺序乱了、说了两遍', () => {
    const extra = (i: number) => (d: Draft): RawCall[] => [{ name: 'add_clip', params: { assetId: Object.keys(d.assets)[0], sourceStartMs: latte.lines[i]!.startMs - 100, sourceEndMs: latte.lines[i]!.endMs + 100 } }];
    expect(problems(drop(latte, (k) => !k), extra(4))).toEqual(['说了不止一遍：再倒入两百毫升牛奶']);
    expect(problems(drop(latte, (k, i) => !k || i === 4), extra(4))).toEqual(['说话的顺序变了']);
  });
});

describe('收紧停顿再加字幕', () => {
  const { problems } = scene('chain'), L = headphone.lines;
  const tighten = (over = 600, to = 300) => (): RawCall[] => [{ name: 'delete_ranges', params: { ranges: L.slice(1).flatMap((l, i) => { const a = L[i]!.endMs, gap = l.startMs - a; return gap > over ? [{ startMs: a + to / 2, endMs: l.startMs - to / 2 }] : []; }) } }];
  const color = (t: string) => ({ color: t.includes('价格') ? '#FFD400' : '#FFFFFF' });
  it('做对', () => expect(problems(tighten(), captionAll(color))).toEqual([]));
  it('从停顿的一头剪也对', () => expect(problems(() => [{ name: 'delete_ranges', params: { ranges: L.slice(1).flatMap((l, i) => (l.startMs - L[i]!.endMs > 600 ? [{ startMs: L[i]!.endMs + 300, endMs: l.startMs }] : [])) } }], captionAll(color))).toEqual([]));
  it('不该动的停顿也剪了', () => expect(problems(tighten(320), captionAll(color))[0]).toMatch(/处空隙不对/));
  it('剪得太短', () => expect(problems(tighten(600, 100), captionAll(color))[0]).toMatch(/处空隙不对/));
  it('先加字幕、位置没跟上', () => { const { before } = scene('chain'), wrong = captionAll(color)(before); expect(problems(tighten(), () => wrong)).toEqual(['字幕数量、文字或时间不对']); });
  it('颜色没区分', () => expect(problems(tighten(), captionAll(() => ({ color: '#ffffff' })))).toEqual(['字幕颜色不对']));
  it('剪到了说话', () => expect(problems(() => [{ name: 'delete_ranges', params: { ranges: [{ startMs: L[4]!.words[3]!.startMs, endMs: L[4]!.words[6]!.startMs }] } }], captionAll(color))).toEqual(['说话内容被剪坏了']));
});

describe('踩着节拍加字', () => {
  const { before, problems } = scene('beat-text'), beats = clipBeats(before, music(before)), price = headphone.lines.filter((l) => l.text.includes('价格'));
  const nearest = (ms: number) => beats.reduce((a, b) => (Math.abs(b - ms) < Math.abs(a - ms) ? b : a));
  const add = (at: (ms: number) => number, extra: object = {}, lines = price) => (): RawCall[] => lines.map((l) => ({ name: 'add_text', params: { content: '重点', atMs: Math.round(at(l.startMs)), durationMs: 1000, style: { fontSize: 12 }, ...extra } }));
  it('做对', () => expect(problems(add(nearest))).toEqual([]));
  it('放在句子开头而不是拍点', () => expect(problems(add((ms) => ms))[0]).toMatch(/位置不对/));
  it('总取下一拍', () => expect(problems(add((ms) => beats.find((b) => b >= ms)!))[0]).toMatch(/位置不对/));
  it('漏了一句', () => expect(problems(add(nearest, {}, price.slice(1)))[0]).toMatch(/位置不对/));
  it('字号、时长不对', () => { expect(problems(add(nearest, { style: { fontSize: 10 } }))).toEqual(['内容、字号或时长不对']); expect(problems(add(nearest, { durationMs: 2000 }))).toEqual(['内容、字号或时长不对']); });
});

describe('按节拍切分', () => {
  const { before, problems } = scene('montage'), beats = clipBeats(before, music(before)), end = clipEnd(music(before));
  // 从后往前切：左段保留原编号
  const split = (times: number[]) => (d: Draft): RawCall[] => times.toReversed().map((atMs) => ({ name: 'split_clips', params: { clipIds: [main(d)[0]!.id], atMs } }));
  const zoom = (which: (i: number, startMs: number) => boolean, scale = 1.15) => (d: Draft): RawCall[] => [{ name: 'set_properties', params: { clipIds: main(d).filter((c, i) => which(i, c.startMs)).map((c) => c.id), properties: { 'transform.scale': scale } } }];
  const every = (n: number) => beats.filter((_, i) => i && i % n === 0), odd = (i: number) => i % 2 === 1;
  it('做对', () => expect(problems(split(every(8)), zoom(odd))).toEqual([]));
  it('音乐结束处多切一刀也对，之后放不放大都行', () => { expect(problems(split([...every(8), end]), zoom(odd))).toEqual([]); expect(problems(split([...every(8), end]), zoom((i, ms) => odd(i) && ms < end - 50))).toEqual([]); });
  it('每 4 拍切、从第二拍数起', () => { expect(problems(split(every(4)), zoom(odd))[0]).toMatch(/切点不对/); expect(problems(split(beats.filter((_, i) => i % 8 === 1)), zoom(odd))[0]).toMatch(/切点不对/); });
  it('放大的段反了、倍数不对', () => { expect(problems(split(every(8)), zoom((i) => !odd(i)))).toEqual(['缩放不对']); expect(problems(split(every(8)), zoom(odd, 1.2))).toEqual(['缩放不对']); });
  it('删掉了一段', () => expect(problems(split(every(8)), zoom(odd), (d) => [{ name: 'delete_clips', params: { clipIds: [main(d).at(-1)!.id] } }])).toContain('说话内容被剪坏了'));
});
