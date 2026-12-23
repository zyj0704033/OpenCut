import { describe, expect, it } from 'vitest';
import { decodeText, formatSubtitles, parseSubtitles } from '@/ai/lib/subtitles.ts';
import type { Cue } from '@/ai/lib/words.ts';

const cues: Cue[] = [
  { startMs: 1000, endMs: 2500, text: '大家好', words: [{ text: '大', startMs: 1000, endMs: 1400 }, { text: '家', startMs: 1400, endMs: 1900 }, { text: '好', startMs: 1900, endMs: 2500 }] },
  { startMs: 2500, endMs: 3725, text: '第二行\n换行' },
  { startMs: 3_661_040, endMs: 3_662_000, text: 'Hello <b> & {x}' },
];
const times = (list: Cue[]) => list.map((c) => [c.startMs, c.endMs]);

describe('字幕格式', () => {
  it('SRT、VTT 往返不丢时间和文字', () => {
    for (const format of ['srt', 'vtt'] as const) {
      const r = parseSubtitles(formatSubtitles(cues.slice(0, 2), format));
      expect(r.format).toBe(format);
      expect(times(r.cues)).toEqual(times(cues.slice(0, 2)));
      expect(r.cues.map((c) => c.text)).toEqual(['大家好', '第二行\n换行']);
    }
    expect(parseSubtitles(formatSubtitles(cues, 'vtt')).cues[2]!.text).toBe('Hello <b> & {x}');
    expect(times(parseSubtitles(formatSubtitles(cues, 'srt')).cues)).toEqual(times(cues));
  });
  it('ASS 保留逐词时间与换行，精度为 10 毫秒', () => {
    const r = parseSubtitles(formatSubtitles(cues.slice(0, 2), 'ass'));
    expect(r.format).toBe('ass');
    expect(r.cues[0]!.words).toEqual(cues[0]!.words);
    expect(r.cues[1]).toMatchObject({ startMs: 2500, endMs: 3730, text: '第二行\n换行' });
  });
  it('LRC 往返保留逐词时间，空行截断上一句', () => {
    const list: Cue[] = [cues[0]!, { startMs: 5000, endMs: 6000, text: '后一句' }], r = parseSubtitles(formatSubtitles(list, 'lrc', { title: '歌' }));
    expect(r.format).toBe('lrc');
    expect(r.cues.map((c) => [c.startMs, c.endMs, c.text])).toEqual([[1000, 2500, '大家好'], [5000, 6000, '后一句']]);
    expect(r.cues[0]!.words?.map((w) => w.startMs)).toEqual([1000, 1400, 1900]);
  });
  it('识别各种不规范写法', () => {
    expect(parseSubtitles('1\r\n00:00:01,5 --> 00:00:02.000 X1:0\r\n<i>你好</i>\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\n没有空行').cues.map((c) => c.text)).toEqual(['你好', '没有空行']);
    expect(parseSubtitles('WEBVTT\n\n01:02.000 --> 01:03.500 align:left\n短时间').cues[0]).toMatchObject({ startMs: 62000, endMs: 63500 });
    expect(parseSubtitles('[offset:500]\n[00:01.50][00:10.50]重复句\n[00:03]下一句').cues.map((c) => [c.startMs, c.text])).toEqual([[1000, '重复句'], [2500, '下一句'], [10000, '重复句']]);
    expect(parseSubtitles('[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.00,0:00:02.00,{\\an8\\b1}逗号, 也保留').cues[0]!.text).toBe('逗号, 也保留');
    expect(() => parseSubtitles('只是普通文字')).toThrow('没有在文件中找到字幕');
  });
  it('按内容判断编码', () => {
    const utf16 = new Uint8Array([0xff, 0xfe, ...new Uint8Array(new Uint16Array([...'你好'].map((c) => c.charCodeAt(0))).buffer)]);
    expect(decodeText(utf16.buffer)).toBe('你好');
    expect(decodeText(new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]).buffer)).toBe('你好');
    expect(decodeText(new TextEncoder().encode('你好').buffer as ArrayBuffer)).toBe('你好');
  });
});
