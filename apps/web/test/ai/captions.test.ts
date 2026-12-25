import { describe, expect, it } from 'vitest';
import { alignScript, retimeWords } from '@/ai/lib/align.ts';
import { captionWidth, segmentWords, splitCue, tidyCues } from '@/ai/lib/segment.ts';
import { analyzeSpeech, cutRanges, readableSpeech } from '@/ai/lib/speech-edit.ts';
import { continuesWord, displayWidth, joinWords, type TimedWord } from '@/ai/lib/words.ts';

/** 每个字 200 毫秒；「|」表示一秒停顿 */
function speak(text: string, step = 200): TimedWord[] {
  let at = 0;
  const out: TimedWord[] = [];
  for (const t of text.match(/\||[A-Za-z']+[,.?!]?|[^\sA-Za-z|][，。！？、]?/g) ?? []) { if (t === '|') { at += 1000; continue; } out.push({ text: t, startMs: at, endMs: at + step }); at += step; }
  return out;
}

describe('断句', () => {
  it('在句号和长停顿处断开，去掉句末标点，逐词时间与文字对应', () => {
    const cues = segmentWords(speak('今天天气很好。我们出去走走|晚上再回来，'), { maxWidth: 16 });
    expect(cues.map((c) => c.text)).toEqual(['今天天气很好', '我们出去走走', '晚上再回来']);
    for (const c of cues) { expect(joinWords(c.words!)).toContain(c.text); expect(c.words![0]!.startMs).toBe(c.startMs); expect(c.endMs).toBeGreaterThanOrEqual(c.words!.at(-1)!.endMs); }
  });
  it('过长的句子断成不超宽的几条，不拆开词，不丢字', () => {
    const text = '人工智能正在改变视频剪辑的工作方式让每个人都可以轻松制作出专业水准的作品';
    const cues = segmentWords(speak(text), { maxWidth: 12 });
    expect(cues.map((c) => c.text).join('')).toBe(text);
    expect(Math.max(...cues.map((c) => displayWidth(c.text)))).toBeLessThanOrEqual(12);
    expect(Math.min(...cues.map((c) => c.text.length))).toBeGreaterThan(3);
    for (const word of ['人工智能', '视频', '剪辑', '专业', '作品', '轻松']) expect(cues.some((c) => c.text.includes(word)), word).toBe(true);
  });
  it('英文按词断开并保留空格', () => {
    const cues = segmentWords(speak('And so my fellow Americans, ask not what your country can do for you.'), { maxWidth: 16 });
    expect(cues.map((c) => c.text).join(' ')).toBe('And so my fellow Americans ask not what your country can do for you');
    expect(Math.max(...cues.map((c) => displayWidth(c.text)))).toBeLessThanOrEqual(16);
  });
  it('字幕互不重叠，小空隙补齐，大空隙保留', () => {
    const [a, b, c] = tidyCues([{ startMs: 0, endMs: 900, text: 'a' }, { startMs: 1000, endMs: 2000, text: 'b' }, { startMs: 5000, endMs: 6000, text: 'c' }]);
    expect([a!.endMs, b!.endMs, c!.endMs]).toEqual([1000, 2200, 6200]);
  });
  it('竖屏每行更短', () => {
    expect(captionWidth({ width: 1080, height: 1920 }, 5.5, 0.86)).toBeLessThan(captionWidth({ width: 1920, height: 1080 }, 5.5, 0.86));
  });
  it('按光标位置拆分，时间取词的边界', () => {
    const [a, b] = splitCue({ startMs: 0, endMs: 1200, text: '今天天气很好', words: speak('今天天气很好') }, 2)!;
    expect([a.text, a.endMs, b.text, b.startMs, b.words!.length]).toEqual(['今天', 400, '天气很好', 400, 4]);
    expect(splitCue({ startMs: 0, endMs: 1000, text: '没有词' }, 0)).toBeNull();
    expect(splitCue({ startMs: 0, endMs: 1000, text: '前后各半' }, 2)![0].endMs).toBe(500);
  });
});

describe('文稿匹配', () => {
  const heard = speak('大家好欢迎来到我的频到|今天我们聊聊剪辑|感谢观看');
  it('容忍识别错字，时间取自声音，标点照文稿保留', () => {
    const { cues, score } = alignScript(['大家好，欢迎来到我的频道。', '今天我们来聊聊剪辑！', '感谢观看'], heard);
    expect(cues.map((c) => c.text)).toEqual(['大家好，欢迎来到我的频道。', '今天我们来聊聊剪辑！', '感谢观看']);
    expect(cues[0]!.startMs).toBe(0);
    expect(cues[1]!.startMs).toBe(3200);
    expect(cues[2]!.startMs).toBe(heard.find((w) => w.text === '感')!.startMs);
    expect(score).toBeGreaterThan(0.85);
    for (const c of cues) expect(c.words!.every((w, i, l) => w.endMs > w.startMs && (i === 0 || w.startMs >= l[i - 1]!.startMs))).toBe(true);
  });
  it('没有对应声音的行略过；完全不相干时吻合度很低', () => {
    expect(alignScript(['大家好欢迎来到我的频道', '这一整行根本没有被念出来', '感谢观看'], heard).cues.map((c) => c.text)).toEqual(['大家好欢迎来到我的频道', '感谢观看']);
    expect(alignScript(['完全无关紧要', '另外什么东西'], heard).score).toBeLessThan(0.25);
  });
  it('改错字后未改的字时间不变', () => {
    const words = speak('欢迎来到我的频到'), next = retimeWords('欢迎来到我的频道', words, 0, 1600);
    expect(next.map((w) => w.text).join('')).toBe('欢迎来到我的频道');
    expect(next.slice(0, 7).map((w) => w.startMs)).toEqual(words.slice(0, 7).map((w) => w.startMs));
  });
});

describe('文稿剪辑', () => {
  it('标出语气词、重说和长停顿，不误伤正常用语', () => {
    const words = speak('嗯|我们今天我们今天来讲那个人|谢谢大家慢慢来um okay'), tokens = analyzeSpeech(words, { startMs: 0, endMs: words.at(-1)!.endMs + 2000 });
    const marked = (k: string) => tokens.filter((t) => t.mark === k).map((t) => t.text).join('');
    expect(marked('filler')).toBe('嗯um');
    expect(marked('repeat')).toBe('我们今天');
    expect(tokens.filter((t) => t.kind === 'pause')).toHaveLength(3);
    expect(tokens.find((t) => t.text === '那')!.mark).toBeNull();
  });
  it('相邻删除合并，时间落在词的间隙里', () => {
    const tokens = analyzeSpeech([{ text: '一', startMs: 0, endMs: 180 }, { text: '二', startMs: 220, endMs: 380 }, { text: '三', startMs: 420, endMs: 580 }, { text: '四', startMs: 620, endMs: 800 }], { startMs: 0, endMs: 800 });
    expect(cutRanges(tokens, new Set([1, 2]))).toEqual([{ startMs: 200, endMs: 600 }]);
    expect(cutRanges(tokens, new Set([0, 3]))).toEqual([{ startMs: 0, endMs: 200 }, { startMs: 600, endMs: 800 }]);
    expect(cutRanges(tokens, new Set())).toEqual([]);
  });
  it('给智能体的逐字稿：标出的单独成行，不丢字，时间首尾有序且可直接用来剪', () => {
    const words = speak('嗯|我们今天我们今天来讲那个人。谢谢大家um okay'), tokens = analyzeSpeech(words, { startMs: 0, endMs: words.at(-1)!.endMs }), lines = readableSpeech(tokens, (ms) => ms + 5000);
    expect(lines[0]).toBe('5000-5200 [语气词] 嗯');
    expect(lines[1]).toMatch(/^5300-6100 \[停顿\] /);
    expect(lines).toContain('6200-7000 [重复] 我们今天');
    expect(lines.some((l) => /\[语气词\] um$/.test(l))).toBe(true);
    const spoken = lines.filter((l) => !l.includes('[停顿]')).map((l) => l.replace(/^\d+-\d+ (\[.+?\] )?/, '')).join('').replaceAll(' ', '');
    expect(spoken).toBe(words.map((w) => w.text).join(''));
    const spans = lines.map((l) => /^(\d+)-(\d+) /.exec(l)!.slice(1).map(Number));
    spans.forEach(([a, b], i) => { expect(b).toBeGreaterThan(a!); if (i) expect(a).toBeGreaterThanOrEqual(spans[i - 1]![1]!); });
  });
});

describe('识别结果的词', () => {
  it('没有空格相连的部分算同一个词，标点和中文之后不合并', () => {
    for (const [a, b] of [['10', '%'], ['R', '&D'], ['Cap', 'Cut'], ['$', '10']] as const) expect(continuesWord(a, b), a + b).toBe(true);
    for (const [a, b] of [['10', ' %'], ['yes,', 'no'], ['用', 'AI'], ['AI', '剪'], ['end.', 'Next']] as const) expect(continuesWord(a, b), a + b).toBe(false);
  });
});
