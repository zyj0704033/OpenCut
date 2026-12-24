import type { Span } from './spans.ts';
import { mergeSpans } from './spans.ts';

/**
 * 有人说话时压低配乐的音量关键帧。speech 与 clip 同一时间轴；返回的时刻相对片段开头。
 * 说话前 attackMs 开始下降，停顿短于 holdMs 不回升，避免音乐忽大忽小。
 */
export function duckKeyframes(speech: readonly Span[], clip: Span, { base = 0.5, low = 0.14, attackMs = 250, releaseMs = 600, holdMs = 1500 } = {}): { timeMs: number; value: number }[] {
  const length = clip.endMs - clip.startMs, spans = mergeSpans(speech.filter((s) => s.endMs > clip.startMs && s.startMs < clip.endMs), holdMs + attackMs);
  if (!spans.length) return [];
  const keys: { timeMs: number; value: number }[] = [], put = (timeMs: number, value: number) => { const t = Math.round(timeMs); if (t >= 0 && t < length && t > (keys.at(-1)?.timeMs ?? -1)) keys.push({ timeMs: t, value }); };
  put(0, spans[0]!.startMs - attackMs <= clip.startMs ? low : base);
  for (const s of spans) {
    const a = s.startMs - clip.startMs, b = s.endMs - clip.startMs;
    if (a - attackMs > 0) { put(a - attackMs, base); put(a, low); }
    if (b + releaseMs < length) { put(b, low); put(b + releaseMs, base); }
  }
  put(length - 1, keys.at(-1)!.value);
  return keys;
}
