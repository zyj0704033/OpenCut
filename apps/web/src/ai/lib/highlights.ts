import type { Span } from './spans.ts';

export interface Moment extends Span { score: number; text?: string }
/** 口语里常引出重点、结论或笑点的说法 */
const HOOKS: [RegExp, number][] = [
  [/重点|关键|最重要|核心|本质|记住|千万|一定要|秘诀|诀窍|结论|总结|归根/, 0.3], [/没想到|居然|竟然|震惊|哇|天哪|太.{0,4}了|绝了|惊喜/, 0.25], [/但是|其实|事实上|不过|反而|为什么|怎么/, 0.12],
  [/第[一二三四五1-5]|首先|最后/, 0.12], [/\d|百分之|[一二两三四五六七八九十百千万]+(块|元|倍|万|亿|天|年|个月)/, 0.1], [/[!！?？]/, 0.1], [/哈哈|笑/, 0.25], [/important|key|secret|never|amazing|actually|because|first|finally/i, 0.15],
];
export const hookScore = (text: string): number => Math.min(0.6, HOOKS.reduce((n, [re, v]) => n + (re.test(text) ? v : 0), 0));

/** 每 stepMs 一个的响度（RMS） */
export function loudness(samples: Float32Array, sampleRate: number, stepMs = 100): number[] {
  const size = Math.round((sampleRate * stepMs) / 1000), out: number[] = [];
  for (let at = 0; at < samples.length; at += size) { let sum = 0; const end = Math.min(samples.length, at + size); for (let i = at; i < end; i++) sum += samples[i]! ** 2; out.push(Math.sqrt(sum / (end - at))); }
  return out;
}
/** 声音忽然变大、起伏大的地方更有情绪：0..1，按整段内的相对名次 */
export function excitement(levels: readonly number[], stepMs: number, span: Span): number {
  const a = Math.floor(span.startMs / stepMs), b = Math.max(a + 1, Math.ceil(span.endMs / stepMs)), part = levels.slice(a, b);
  if (!part.length) return 0;
  const sorted = [...levels].sort((x, y) => x - y), place = (v: number) => { let lo = 0, hi = sorted.length; while (lo < hi) { const m = (lo + hi) >> 1; if (sorted[m]! < v) lo = m + 1; else hi = m; } return lo / sorted.length; };
  const mean = part.reduce((n, v) => n + v, 0) / part.length, peak = [...part].sort((x, y) => x - y)[Math.floor(part.length * 0.9)]!, spread = Math.sqrt(part.reduce((n, v) => n + (v - mean) ** 2, 0) / part.length) / (mean || 1);
  return 0.5 * place(mean) + 0.35 * place(peak) + 0.15 * Math.min(1, spread);
}

/** 把相邻的小段合成 minMs 到 maxMs 的完整段落，停顿小于 gapMs 视为同一段 */
export function groupSpans<T extends Span & { text?: string }>(spans: readonly T[], { minMs = 3000, maxMs = 12_000, gapMs = 700 } = {}): (Span & { text: string })[] {
  const out: (Span & { text: string })[] = [];
  for (const s of spans) {
    const last = out.at(-1), length = last ? s.endMs - last.startMs : 0;
    if (last && length <= maxMs && (s.startMs - last.endMs < gapMs || last.endMs - last.startMs < minMs) && s.startMs - last.endMs < 1500) { last.endMs = Math.max(last.endMs, s.endMs); last.text += s.text ?? ''; } else out.push({ startMs: s.startMs, endMs: s.endMs, text: s.text ?? '' });
  }
  return out;
}

/**
 * 在总时长内选出最精彩的几段，按时间先后返回。
 * 太集中会显得只剪了一处，因此已选段落附近的得分会降低。
 */
export function pickHighlights(moments: readonly Moment[], targetMs: number): Moment[] {
  const chosen: Moment[] = [], pool = [...moments];
  let total = 0;
  while (pool.length && total < targetMs * 0.92) {
    const whole = Math.max(1, ...moments.map((m) => m.endMs)), value = (m: Moment) => m.score - Math.max(0, ...chosen.map((c) => 0.25 * Math.max(0, 1 - Math.abs(c.startMs - m.startMs) / (whole * 0.12))));
    pool.sort((a, b) => value(b) - value(a));
    // 首选放得下的；都放不下就到此为止
    const index = pool.findIndex((m) => total + m.endMs - m.startMs <= targetMs * 1.12);
    if (index < 0) { if (!chosen.length) { const m = pool[0]!; chosen.push({ ...m, endMs: Math.min(m.endMs, m.startMs + targetMs) }); } break; }
    const [m] = pool.splice(index, 1);
    chosen.push(m!); total += m!.endMs - m!.startMs;
  }
  return chosen.sort((a, b) => a.startMs - b.startMs);
}
