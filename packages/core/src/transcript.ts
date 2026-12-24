import type { Draft } from './schema/index.ts';
import { ROOT } from './schema/index.ts';
import { collectAudio, type MediaSegment } from './scene.ts';

/** 素材时刻 → 时间线时刻。变速曲线、复合片段嵌套都已包含在 sourceAt 中，它单调，用二分求逆 */
export function sourceToRootTime(s: MediaSegment, sourceMs: number): number {
  let lo = s.startMs, hi = s.endMs;
  const rising = s.sourceAt(hi) >= s.sourceAt(lo);
  for (let i = 0; i < 40 && hi - lo > 0.25; i++) { const mid = (lo + hi) / 2; if (s.sourceAt(mid) < sourceMs === rising) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

export interface SpokenWord { text: string; startMs: number; endMs: number }
export interface SpokenLine extends SpokenWord { clipId: string; assetId: string; words: SpokenWord[] }
/**
 * 时间线上按先后说了什么：由素材的逐字稿换算，裁剪、变速、复合片段都已计入，剪掉的部分不出现。
 * missing 为有声音但还没有逐字稿的素材。
 */
export function timelineSpeech(draft: Draft, sequenceId: string = ROOT, clipIds?: readonly string[]): { lines: SpokenLine[]; missing: string[] } {
  const lines: SpokenLine[] = [], missing = new Set<string>();
  for (const s of collectAudio(draft, sequenceId)) {
    const asset = draft.assets[s.assetId], clipId = s.id.split('/')[0]!;
    if (!asset || s.reversed || (clipIds ? !clipIds.includes(clipId) && !clipIds.includes(s.clip.id) : asset.source.kind === 'resource' || s.gainAt((s.startMs + s.endMs) / 2) <= 0.001)) continue;
    const transcript = asset.analysis?.transcript;
    if (!transcript) { missing.add(asset.id); continue; }
    const [a, b] = [s.sourceAt(s.startMs), s.sourceAt(s.endMs)], from = Math.min(a, b), to = Math.max(a, b), at = (ms: number) => Math.round(sourceToRootTime(s, Math.min(to, Math.max(from, ms))));
    for (const line of transcript) {
      // 整句都在选区里就保留原文；被剪过的句子只留还在的词，没有逐词时间时按是否过半取舍
      const inside = (x: { startMs: number; endMs: number }) => { const mid = (x.startMs + x.endMs) / 2; return mid >= from && mid <= to; };
      const whole = line.startMs >= from - 60 && line.endMs <= to + 60, words = (line.words ?? []).filter(inside);
      if (!whole && (line.words?.length ? !words.length : !inside(line))) continue;
      const span = whole || !words.length ? line : { startMs: words[0]!.startMs, endMs: words.at(-1)!.endMs };
      const text = whole || !words.length ? line.text : words.reduce((out, w) => out + (/[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(w.text) ? ' ' : '') + w.text, '');
      lines.push({ clipId, assetId: asset.id, startMs: at(span.startMs), endMs: at(span.endMs), text, words: words.map((w) => ({ text: w.text, startMs: at(w.startMs), endMs: at(w.endMs) })) });
    }
  }
  return { lines: lines.sort((x, y) => x.startMs - y.startMs), missing: [...missing] };
}
