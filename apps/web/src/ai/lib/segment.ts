import { displayWidth, endsClause, endsSentence, isCjk, joinWords, stripTrailing, type Cue, type Segment, type TimedWord } from './words.ts';

export interface SegmentOptions {
  /** 每条最大显示宽度（全角字数） */
  maxWidth: number;
  /** 停顿超过它就另起一条 */
  gapMs?: number;
  maxDurationMs?: number;
  /** 去掉句末逗号句号 */
  stripPunctuation?: boolean;
}

/** 中文按字给出时间；把字合并为词再断行，避免把一个词拆到两行 */
function wordStarts(words: readonly TimedWord[]): Set<number> {
  const starts = new Set<number>([0]);
  const text = words.map((w) => w.text).join('');
  if (!isCjk(text)) { words.forEach((_, i) => starts.add(i)); return starts; }
  const boundary = new Set([...new Intl.Segmenter('zh', { granularity: 'word' }).segment(text)].map((s) => s.index));
  let at = 0;
  words.forEach((w, i) => { if (boundary.has(at)) starts.add(i); at += w.text.length; });
  return starts;
}

/** 把一段连续的词切成长度合适的字幕条：先按句号和停顿，再在逗号、停顿、词边界中选最均衡的位置 */
export function segmentWords(words: readonly TimedWord[], options: SegmentOptions): Cue[] {
  const { maxWidth, gapMs = 600, maxDurationMs = 6000, stripPunctuation = true } = options;
  const list = words.filter((w) => w.text.trim());
  const groups: TimedWord[][] = [];
  let current: TimedWord[] = [];
  list.forEach((w, i) => {
    current.push(w);
    const next = list[i + 1];
    if (!next || endsSentence(w.text) || next.startMs - w.endMs > gapMs) { groups.push(current); current = []; }
  });
  const width = (ws: readonly TimedWord[]) => displayWidth(stripPunctuation ? stripTrailing(joinWords(ws)) : joinWords(ws));
  const fits = (ws: readonly TimedWord[]) => width(ws) <= maxWidth && ws.at(-1)!.endMs - ws[0]!.startMs <= maxDurationMs;
  const split = (ws: TimedWord[]): TimedWord[][] => {
    if (ws.length < 2) return [ws];
    // 较长的句子优先在逗号处分开，读起来更自然
    const clause = ws.findIndex((w, i) => i < ws.length - 1 && endsClause(w.text));
    if (fits(ws) && (clause < 0 || width(ws) <= maxWidth * 0.6)) return [ws];
    const starts = wordStarts(ws), total = width(ws);
    const target = Math.min(maxWidth, total / Math.ceil(total / maxWidth));
    let best = -1, bestScore = -Infinity;
    for (let i = 1; i < ws.length; i++) {
      const left = width(ws.slice(0, i));
      if (left > maxWidth && best > 0) break;
      const pause = ws[i]!.startMs - ws[i - 1]!.endMs;
      const score = (endsClause(ws[i - 1]!.text) ? 6 : 0) + Math.min(4, pause / 80) + (starts.has(i) ? 0 : -8) - (Math.abs(left - target) / maxWidth) * 8 - (left < 2 || total - left < 2 ? 5 : 0);
      if (score > bestScore) { best = i; bestScore = score; }
    }
    return [...split(ws.slice(0, best)), ...split(ws.slice(best))];
  };
  const cues = groups.flatMap(split).map((ws): Cue => {
    const text = joinWords(ws);
    return { startMs: ws[0]!.startMs, endMs: Math.max(ws.at(-1)!.endMs, ws[0]!.startMs + 200), text: stripPunctuation ? stripTrailing(text) : text, words: ws.map((w, i) => ({ ...w, text: stripPunctuation && i === ws.length - 1 ? stripTrailing(w.text) || w.text : w.text })) };
  }).filter((c) => c.text);
  return tidyCues(cues);
}

/** 相邻字幕间的小空隙并入前一条避免闪烁；最后留一点尾音；不重叠 */
export function tidyCues(cues: readonly Cue[], closeGapMs = 350, tailMs = 200): Cue[] {
  const sorted = [...cues].sort((a, b) => a.startMs - b.startMs);
  return sorted.map((c, i) => {
    const next = sorted[i + 1];
    let endMs = c.endMs;
    if (!next) endMs += tailMs;
    else if (next.startMs - endMs < closeGapMs) endMs = next.startMs;
    else endMs += tailMs;
    return { ...c, endMs: Math.max(c.startMs + 1, endMs) };
  });
}

/** 某行字能放多宽：由画布宽高比、字号（短边百分比）和换行宽度推出 */
export function captionWidth(canvas: { width: number; height: number }, fontSize: number, maxWidth: number | null): number {
  const em = (Math.min(canvas.width, canvas.height) * fontSize) / 100;
  return Math.max(6, Math.min(22, Math.floor((canvas.width * (maxWidth ?? 0.9)) / em) - 1));
}

export const segmentsToWords = (segments: readonly Segment[]): TimedWord[] => segments.flatMap((s) => (s.words.length ? s.words : [{ text: s.text, startMs: s.startMs, endMs: s.endMs }]));

/** 拆分一条字幕：在文字下标处切开，时间按逐词时间，缺少时按字数比例 */
export function splitCue(cue: Cue, at: number): [Cue, Cue] | null {
  const left = cue.text.slice(0, at).trimEnd(), right = cue.text.slice(at).trimStart();
  if (!left || !right) return null;
  const words = cue.words ?? [];
  const key = (s: string) => s.replace(/\s+/g, '');
  const wanted = key(left).length;
  let count = 0, index = words.length;
  for (let i = 0; i < words.length; i++) { if (count >= wanted) { index = i; break; } count += key(words[i]!.text).length; }
  const timed = words.length > 1 && index > 0 && index < words.length;
  const cut = timed ? Math.round((words[index - 1]!.endMs + words[index]!.startMs) / 2) : Math.round(cue.startMs + (cue.endMs - cue.startMs) * (wanted / key(cue.text).length));
  return [
    { startMs: cue.startMs, endMs: cut, text: left, ...(timed ? { words: words.slice(0, index) } : {}) },
    { startMs: cut, endMs: cue.endMs, text: right, ...(timed ? { words: words.slice(index) } : {}) },
  ];
}
