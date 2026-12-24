import { describe, expect, it } from 'vitest';
import { DraftEditor, call, catalog, diffDrafts } from '@opencut/core';
import { compact, measure } from '@/ai/assistant/compact.ts';
import { describeSituation } from '@/ai/assistant/context.ts';
import { reviewChanges } from '@/ai/assistant/review.ts';
import type { Message } from '@/ai/assistant/types.ts';
import { duckKeyframes } from '@/ai/lib/duck.ts';
import { groupSpans, hookScore, pickHighlights } from '@/ai/lib/highlights.ts';
import { measureFrame, pickMusicStart, planMontage, shotsFrom, type Shot } from '@/ai/lib/montage.ts';
import { STYLES, styleResources } from '@/ai/lib/styles.ts';
import { fixtureDraft } from './harness.ts';

describe('成片风格', () => {
  it('引用的资源都存在，文字数量与模板一致，配乐有节拍', () => {
    for (const s of STYLES) {
      for (const id of styleResources(s)) expect(catalog.get(id), `${s.id} ${id}`).toBeTruthy();
      for (const t of [s.title, s.ending]) expect(t.slots.length, `${s.id} ${t.template}`).toBe((catalog.get(t.template) as unknown as { slots: unknown[] }).slots.length);
      expect((catalog.get(s.music) as { bpm?: number }).bpm, s.id).toBeGreaterThan(40);
    }
  });
});

describe('卡点混剪的编排', () => {
  const beats = Array.from({ length: 60 }, (_, i) => i * 500), shot = (assetId: string, score = 0.5, startMs = 0, length = 4000): Shot => ({ assetId, startMs, endMs: startMs + length, score, still: false });
  it('切点都在拍上，首尾相接，总长接近目标，相邻镜头不同源', () => {
    const cuts = planMontage([...'abc'].flatMap((id) => [0, 1, 2, 3].map((k) => shot(id, k / 4, k * 4000))), beats, [4, 2, 2], 10_000);
    cuts.forEach((c, i) => { expect(beats).toContain(c.atMs); if (i) { expect(c.atMs).toBe(cuts[i - 1]!.atMs + cuts[i - 1]!.durationMs); expect(c.assetId).not.toBe(cuts[i - 1]!.assetId); } });
    expect(cuts.at(-1)!.atMs + cuts.at(-1)!.durationMs).toBeGreaterThanOrEqual(10_000);
    expect(cuts.at(-1)!.atMs + cuts.at(-1)!.durationMs).toBeLessThanOrEqual(12_000);
    // 同一素材先用得分最高的部分
    expect(cuts.find((c) => c.assetId === 'a')!.sourceStartMs).toBeGreaterThanOrEqual(12_000);
  });
  it('镜头太短时少占几拍，用完素材就停，不会重复同一段', () => {
    const cuts = planMontage([shot('a', 1, 0, 1100), shot('b', 1, 0, 600)], beats, [4], 20_000);
    expect(cuts.map((c) => c.durationMs)).toEqual([1000, 500]);
    expect(planMontage([], beats, [4], 9000)).toEqual([]);
  });
  it('避开虚焦和甩镜头，不跨越画面切换', () => {
    const looks = Array.from({ length: 20 }, (_, i) => ({ timeMs: i * 500 + 250, sharpness: i < 10 ? 2 : 30, exposure: 1, color: 0.5, change: i >= 16 ? 0.6 : 0.02 }));
    const shots = shotsFrom('a', looks, { startMs: 0, endMs: 10_000 }, [5000], 2000), best = [...shots].sort((a, b) => b.score - a.score)[0]!;
    expect(best.startMs).toBeGreaterThanOrEqual(5000);
    expect(best.endMs).toBeLessThanOrEqual(8100);
    for (const s of shots) expect(s.startMs < 5000 && s.endMs > 5000, `${s.startMs}-${s.endMs}`).toBe(false);
  });
  it('音乐从推向高潮的小节开始，平稳的曲子从头用', () => {
    expect(pickMusicStart([1, 1, 1, 1, 1, 1, 1, 2, 5, 5, 5, 5, 5, 5, 5, 5, 1, 1], 6)).toBe(8);
    expect(pickMusicStart(Array.from({ length: 30 }, () => 3), 8)).toBe(0);
  });
  it('清晰的画面比模糊的得分高，过曝会扣分', () => {
    const px = (f: (x: number, y: number) => number) => { const out = new Uint8ClampedArray(16 * 16 * 4); for (let i = 0; i < 256; i++) out.fill(f(i % 16, i >> 4), i * 4, i * 4 + 3); return out; };
    const sharp = measureFrame(px((x, y) => ((x + y) % 2 ? 200 : 40)), 16, 16), soft = measureFrame(px((x) => 100 + x), 16, 16), white = measureFrame(px(() => 255), 16, 16);
    expect(sharp.sharpness).toBeGreaterThan(soft.sharpness * 5);
    expect(white.exposure).toBe(0);
    expect(soft.exposure).toBe(1);
  });
});

describe('长剪短', () => {
  it('讲重点的话得分高于寒暄', () => { expect(hookScore('重点来了，关键就三个字！')).toBeGreaterThan(hookScore('嗯那我们就先这样') + 0.3); });
  it('相邻短句合成完整段落，停顿太久就分开', () => {
    expect(groupSpans([{ startMs: 0, endMs: 1500, text: '甲' }, { startMs: 1700, endMs: 3200, text: '乙' }, { startMs: 9000, endMs: 12_500, text: '丙' }]).map((g) => [g.startMs, g.endMs, g.text])).toEqual([[0, 3200, '甲乙'], [9000, 12_500, '丙']]);
  });
  it('在时长内挑分高的，按先后排列，且不扎堆', () => {
    const m = (startMs: number, score: number) => ({ startMs, endMs: startMs + 5000, score }), picked = pickHighlights([m(0, 0.2), m(10_000, 0.9), m(15_000, 0.85), m(90_000, 0.8), m(60_000, 0.1)], 10_000);
    expect(picked.map((p) => p.startMs)).toEqual([10_000, 90_000]);
    // 只有一段而且太长时截取开头，不返回空
    expect(pickHighlights([{ startMs: 0, endMs: 60_000, score: 1 }], 10_000)).toEqual([{ startMs: 0, endMs: 10_000, score: 1 }]);
  });
});

describe('人声闪避', () => {
  it('说话前降下来，短停顿不回升，说完恢复，关键帧时刻递增', () => {
    const keys = duckKeyframes([{ startMs: 3000, endMs: 5000 }, { startMs: 5800, endMs: 8000 }], { startMs: 1000, endMs: 21_000 }, { base: 0.5, low: 0.1 }), at = (ms: number) => keys.findLast((k) => k.timeMs <= ms)!.value;
    expect([at(0), at(2000), at(4500), at(9000), at(19_999)]).toEqual([0.5, 0.1, 0.1, 0.5, 0.5]);
    keys.slice(1).forEach((k, i) => expect(k.timeMs).toBeGreaterThan(keys[i]!.timeMs));
    expect(duckKeyframes([{ startMs: 0, endMs: 500 }], { startMs: 1000, endMs: 2000 })).toEqual([]);
  });
});

describe('编辑现场', () => {
  it('写明选中、播放头、画面上有什么、哪些素材还没有文稿', () => {
    const draft = fixtureDraft({ transcript: false }), [talk, sea] = draft.tracks.find((t) => t.main)!.clips, text = describeSituation(draft, { sequenceId: 'root', headMs: 21_000, selectedClipIds: [sea!.id], lastEdit: { label: '分割', byAssistant: false } });
    expect(text).toContain('播放头：21000ms');
    expect(text).toMatch(new RegExp(`选中：${sea!.id}\\(视频 海边空镜.mp4\\) 20000-32000`));
    expect(text).toContain(`播放头处从下到上：${sea!.id}`);
    expect(text).toMatch(/还没有逐字稿的素材：asset_\d+（/);
    expect(text).toContain('最近一次操作：分割（用户）');
    expect(describeSituation(fixtureDraft(), { sequenceId: 'root', headMs: 0, selectedClipIds: [talk!.id] })).not.toContain('还没有逐字稿的素材');
  });
});

describe('方案清单', () => {
  const review = (edit: (e: DraftEditor, ids: string[]) => void) => { const base = fixtureDraft(), e = new DraftEditor(base); edit(e, base.tracks.find((t) => t.main)!.clips.map((c) => c.id)); return reviewChanges(base, e.draft, diffDrafts(base, e.draft), 'root'); };
  const ok = (e: DraftEditor, ...calls: Parameters<DraftEditor['run']>[0]) => { const r = e.run(calls); if (!r.ok) throw r.error; };
  it('同类合并计数，能定位到时间；剪切用剪掉多少秒表示', () => {
    const r = review((e) => ok(e, call('add_captions', { captions: [0, 1, 2].map((i) => ({ startMs: i * 1000, endMs: i * 1000 + 800, text: `第${i}句` })) }), call('delete_ranges', { ranges: [{ startMs: 5000, endMs: 8000 }] })));
    expect(r.before.durationMs - r.after.durationMs).toBe(3000);
    expect(r.items.map((i) => i.text)).toEqual(['剪掉 3.0 秒', '新增 3 条字幕「第0句」「第1句」「第2句」']);
    expect(r.items[1]).toMatchObject({ group: 'text', kind: 'added', timeMs: 0 });
    expect(r.moments.every((t) => t >= 0 && t < r.after.durationMs)).toBe(true);
  });
  it('剪开重排同一素材只算重新剪切，不说成删除', () => {
    const r = review((e, [a]) => { const { assetId } = e.draft.tracks.find((t) => t.main)!.clips[0] as { assetId: string }; ok(e, call('delete_clips', { clipIds: [a!] }), call('add_clip', { assetId, sourceStartMs: 7000, durationMs: 3000, index: 0 })); });
    expect(r.items.map((i) => i.text)).toEqual(['剪掉 17.0 秒']);
  });
  it('单处修改写明对象和资源名称', () => {
    const r = review((e, [a]) => ok(e, call('set_speed', { clipIds: [a!], rate: 2 }), call('add_transition', { all: true, resourceId: 'transition_dissolve' }), call('set_canvas', { ratio: '9:16' })));
    const text = r.items.map((i) => i.text).join('\n');
    expect(text).toContain('变速 2x');
    expect(text).toContain('转场「叠化」');
    expect(text).toContain('画布 9:16');
    expect(r.items[0]!.group).toBe('cut');
  });
});

describe('对话压缩', () => {
  const user = (t: string): Message => ({ role: 'user', text: `<草稿状态>\n${'x'.repeat(5000)}\n</草稿状态>\n${t}` });
  it('保留用户原话、做过的修改和失败原因，丢掉旧时间线；可以反复压缩', () => {
    const history: Message[] = [user('加标题'), { role: 'assistant', text: '好', raw: null, calls: [{ id: '1', name: 'apply_edits', args: '{"label":"标题"}' }, { id: '2', name: 'set', args: '{}' }] }, { role: 'tool', results: [{ id: '1', name: 'apply_edits', content: '{"changes":["新增文字「甲」"]}', isError: false }, { id: '2', name: 'set', content: '{"error":{"message":"没有这个工具"}}', isError: true }] }, user('再加转场')];
    const first = compact(history, 'STATE');
    for (const t of ['用户：加标题', '用户：再加转场', '「标题」：新增文字「甲」', '没有这个工具', 'STATE', '接着完成']) expect(first.text).toContain(t);
    expect(first.text).not.toContain('xxxx');
    expect(measure([first])).toBeLessThan(measure(history) / 5);
    const again = compact([first, { role: 'assistant', text: '转场加好了', calls: [], raw: null }, user('调小声')], 'NEW');
    for (const t of ['用户：加标题', '用户：再加转场', '助手：转场加好了', '用户：调小声', 'NEW']) expect(again.text).toContain(t);
    expect(again.text.match(/<此前对话>/g)).toHaveLength(1);
    expect(again.text).not.toContain('STATE');
  });
  it('过程记录先于用户的话被舍弃', () => {
    const history = Array.from({ length: 40 }, (_, i): Message[] => [user(`要求${i}`), { role: 'assistant', text: `说明${i}`.repeat(60), calls: [], raw: null }]).flat(), { text } = compact(history, '', 3000);
    expect(text.length).toBeLessThan(4500);
    expect(text).toContain('用户：要求0');
    expect(text).not.toContain('说明0说明0');
  });
});
