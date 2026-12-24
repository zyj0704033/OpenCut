import { describe, expect, it } from 'vitest';
import { catalog, runQuery, timelineSpeech } from '../src/index.ts';
import { newEditor } from './helpers.ts';

const words = (text: string, startMs: number) => [...text].map((t, i) => ({ text: t, startMs: startMs + i * 200, endMs: startMs + (i + 1) * 200 }));
const setup = () => {
  const e = newEditor(), id = e.asset('video', 10_000);
  e.run('set_asset_analysis', { assetId: id, analysis: { language: 'zh', transcript: [{ startMs: 1000, endMs: 2000, text: '今天天气好。', words: words('今天天气好', 1000) }, { startMs: 4000, endMs: 5000, text: '出去走一走。', words: words('出去走一走', 4000) }] } });
  return { ...e, id, clipId: e.run('add_clip', { assetId: id }).clipId };
};

describe('时间线文稿', () => {
  it('随裁剪和变速换算时间，剪掉的句子不出现，剪断的句子只留剩下的字', () => {
    const e = setup();
    expect(timelineSpeech(e.draft()).lines.map((l) => [l.startMs, l.endMs, l.text])).toEqual([[1000, 2000, '今天天气好。'], [4000, 5000, '出去走一走。']]);
    e.run('delete_ranges', { ranges: [{ startMs: 0, endMs: 1400 }] });
    e.run('set_speed', { clipIds: [e.main()[0]!.id], rate: 2 });
    const { lines } = timelineSpeech(e.draft());
    expect(lines.map((l) => l.text)).toEqual(['天气好', '出去走一走。']);
    expect(lines[0]!.startMs).toBeLessThan(40);
    expect(Math.abs(lines[1]!.startMs - 1300)).toBeLessThan(40);
    e.run('delete_ranges', { ranges: [{ startMs: 1000, endMs: 4300 }] });
    expect(timelineSpeech(e.draft()).lines.map((l) => l.text)).toEqual(['天气好']);
  });
  it('静音的不算；没有文稿的素材列在 missing；查询给出一行一句', () => {
    const e = setup(), other = e.asset('video', 3000, { name: '无稿.mp4' });
    e.run('add_clip', { assetId: other });
    expect(timelineSpeech(e.draft()).missing).toEqual([other]);
    const r = runQuery(e.draft(), 'get_transcript', {}, catalog), text = r.ok ? (typeof r.result === 'string' ? r.result : JSON.stringify(r.result)) : '';
    expect(text).toContain(`1000-2000 ${e.clipId} 今天天气好。`);
    expect(text).toContain(other);
    e.run('set_properties', { clipIds: [e.clipId], properties: { 'audio.muted': true } });
    expect(timelineSpeech(e.draft()).lines).toEqual([]);
  });
});
