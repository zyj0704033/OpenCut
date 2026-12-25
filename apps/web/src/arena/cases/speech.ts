import { ROOT, collectAudio, sourceToRootTime, type Draft } from '@opencut/core';
import type { Talk, TalkLine } from './material.ts';

/** 某一句在成片里的情况 */
export interface Heard { line: TalkLine; /** 还听得到几个字 */ chars: number; /** 有的字出现了不止一次 */ twice: boolean; startMs: number; endMs: number }
/** 口播的每一句在成片里还剩多少、在什么时候。按实际发声的片段计算，因此分割、变速、分离音频、复合片段都不影响判断 */
export function heardLines(draft: Draft, talk: Talk): Heard[] {
  const parts = collectAudio(draft, ROOT).filter((s) => draft.assets[s.assetId]?.name === talk.name && !s.reversed && s.gainAt((s.startMs + s.endMs) / 2) > 0.001).map((s) => ({ s, from: s.sourceAt(s.startMs), to: s.sourceAt(s.endMs) }));
  return talk.lines.map((line) => {
    const found = line.words.map((w) => parts.filter((p) => { const mid = (w.startMs + w.endMs) / 2; return mid >= p.from && mid <= p.to; }).map(({ s, from, to }) => ({ startMs: sourceToRootTime(s, Math.max(from, w.startMs)), endMs: sourceToRootTime(s, Math.min(to, w.endMs)) })));
    const times = found.flat();
    return { line, chars: found.filter((f) => f.length).length, twice: found.some((f) => f.length > 1), startMs: Math.round(Math.min(...times.map((t) => t.startMs))), endMs: Math.round(Math.max(...times.map((t) => t.endMs))) };
  });
}
/** 背景音乐在什么时候响、放到了哪里、多大声。接得上的几段算一段，所以切开不影响 */
export function heardMusic(draft: Draft, talk: Talk): { startMs: number; endMs: number; fromMs: number; gain: number }[] {
  const out: ReturnType<typeof heardMusic> = [];
  for (const s of collectAudio(draft, ROOT).filter((x) => draft.assets[x.assetId]?.name !== talk.name).sort((a, b) => a.startMs - b.startMs)) {
    const gain = s.gainAt((s.startMs + s.endMs) / 2), last = out.at(-1), fromMs = s.sourceAt(s.startMs);
    if (gain <= 0.001) continue;
    if (last && Math.abs(last.endMs - s.startMs) < 2 && Math.abs(last.fromMs + s.startMs - last.startMs - fromMs) < 40 && Math.abs(last.gain - gain) < 0.01) last.endMs = s.endMs; else out.push({ startMs: s.startMs, endMs: s.endMs, fromMs, gain });
  }
  return out;
}
export const whole = (h: Heard): boolean => h.chars === h.line.words.length;
/** 切点压到一个字的边缘不算没删干净 */
export const gone = (h: Heard): boolean => h.chars <= 1;
const quote = (list: Heard[]) => list.map((h) => h.line.text).join('、');
/** 该留的完整、按原来的顺序、不重复，该删的删干净 */
export function checkSpeech(lines: Heard[]): string[] {
  const keep = lines.filter((h) => h.line.keep), lost = keep.filter((h) => !whole(h)), left = lines.filter((h) => !h.line.keep && !gone(h)), out: string[] = [];
  if (left.length) out.push(`没删干净：${quote(left)}`);
  if (lost.length) out.push(`误删或剪坏：${quote(lost)}`);
  if (keep.some((h) => h.twice)) out.push(`说了不止一遍：${quote(keep.filter((h) => h.twice))}`);
  else if (!lost.length && keep.some((h, i) => i && h.startMs < keep[i - 1]!.startMs)) out.push('说话的顺序变了');
  return out;
}
