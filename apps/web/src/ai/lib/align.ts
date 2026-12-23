import { normalizeText, type Cue, type TimedWord } from './words.ts';

/** 逐字时间：把每个词的时长均分给它的字符 */
function timedChars(words: readonly TimedWord[]): { c: string; startMs: number; endMs: number }[] {
  return words.flatMap((w) => {
    const chars = [...normalizeText(w.text)], step = (w.endMs - w.startMs) / (chars.length || 1);
    return chars.map((c, i) => ({ c, startMs: w.startMs + step * i, endMs: w.startMs + step * (i + 1) }));
  });
}

/**
 * 编辑距离对齐：返回 a 中每个字符对应 b 的下标，没有对应为 -1。
 * 方向表按字节存放，几千字的文稿也只占十余兆。
 */
export function alignSequences(a: readonly string[], b: readonly string[]): { map: Int32Array; matches: number } {
  const n = a.length, m = b.length, w = m + 1;
  const direction = new Uint8Array((n + 1) * w);
  let row = Int32Array.from({ length: w }, (_, j) => j);
  for (let j = 1; j <= m; j++) direction[j] = 2;
  for (let i = 1; i <= n; i++) {
    const next = new Int32Array(w);
    next[0] = i; direction[i * w] = 1;
    for (let j = 1; j <= m; j++) {
      const diagonal = row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1), up = row[j]! + 1, left = next[j - 1]! + 1;
      if (diagonal <= up && diagonal <= left) next[j] = diagonal;
      else if (up <= left) { next[j] = up; direction[i * w + j] = 1; } else { next[j] = left; direction[i * w + j] = 2; }
    }
    row = next;
  }
  const map = new Int32Array(n).fill(-1);
  let matches = 0;
  for (let i = n, j = m; i > 0 || j > 0;) {
    const d = direction[i * w + j];
    if (i > 0 && j > 0 && d === 0) { map[i - 1] = j - 1; if (a[i - 1] === b[j - 1]) matches++; i--; j--; } else if (i > 0 && (d === 1 || j === 0)) i--; else j--;
  }
  return { map, matches };
}

const LIMIT = 40_000_000;
/**
 * 文稿匹配：把用户给的每行文字对齐到识别出的逐词时间上，返回带时间的字幕。
 * score 为文稿字符中命中的比例，过低说明文稿与声音对不上。
 */
export function alignScript(lines: readonly string[], words: readonly TimedWord[]): { cues: Cue[]; score: number } {
  const clean = lines.map((l) => l.trim()).filter(Boolean);
  const heard = timedChars(words);
  const script = clean.flatMap((line, k) => [...normalizeText(line)].map((c) => ({ c, line: k })));
  if (!script.length || !heard.length) return { cues: [], score: 0 };
  if (script.length * heard.length > LIMIT) throw new Error('文稿太长，请分段匹配');
  const { map, matches } = alignSequences(script.map((s) => s.c), heard.map((h) => h.c));
  const cues: Cue[] = [];
  let cursor = 0;
  clean.forEach((line, k) => {
    const from = cursor;
    while (cursor < script.length && script[cursor]!.line === k) cursor++;
    const chars = script.slice(from, cursor).map((s, i) => ({ c: s.c, at: map[from + i]! }));
    const hit = chars.filter((x) => x.at >= 0);
    // 整行都没有对应声音（文稿里多写的内容）：略过，不硬塞时间
    if (!hit.length || hit.filter((x) => heard[x.at]!.c === x.c).length < Math.max(1, chars.length * 0.2)) return;
    const startMs = heard[hit[0]!.at]!.startMs, endMs = heard[hit.at(-1)!.at]!.endMs;
    cues.push({ startMs: Math.round(startMs), endMs: Math.round(Math.max(endMs, startMs + 200)), text: line, words: lineWords(line, chars, heard, startMs, endMs) });
  });
  return { cues, score: matches / script.length };
}

/** 原文逐词（保留标点）配上时间，没有对上的字在前后之间插值 */
function lineWords(line: string, chars: { c: string; at: number }[], heard: { startMs: number; endMs: number }[], startMs: number, endMs: number): TimedWord[] {
  const starts = chars.map((x) => (x.at >= 0 ? heard[x.at]!.startMs : NaN));
  for (let i = 0; i < starts.length; i++) {
    if (!Number.isNaN(starts[i])) continue;
    let j = i; while (j < starts.length && Number.isNaN(starts[j])) j++;
    const a = i ? starts[i - 1]! : startMs, b = j < starts.length ? starts[j]! : endMs;
    for (let k = i; k < j; k++) starts[k] = a + ((b - a) * (k - i + 1)) / (j - i + 1);
  }
  const tokens = line.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af][，。！？；：、,.!?;:…”’」』）)]*|[^\s\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]+/g) ?? [];
  let at = 0;
  const out = tokens.map((text) => { const s = starts[Math.min(at, starts.length - 1)] ?? startMs; at += [...normalizeText(text)].length; return { text, startMs: Math.round(s), endMs: 0 }; });
  out.forEach((w, i) => { w.endMs = Math.max(w.startMs + 1, Math.round(out[i + 1]?.startMs ?? endMs)); });
  return out;
}

/**
 * 改字后保留逐词时间：新旧文字对齐，未改的字沿用原时间，新字插值。用于手动改错字与 AI 校对。
 */
export function retimeWords(text: string, words: readonly TimedWord[], startMs: number, endMs: number): TimedWord[] {
  const heard = timedChars(words), chars = [...normalizeText(text)];
  if (!heard.length || !chars.length) return [];
  const { map } = alignSequences(chars, heard.map((h) => h.c));
  return lineWords(text, chars.map((c, i) => ({ c, at: map[i]! })), heard, startMs, endMs);
}
