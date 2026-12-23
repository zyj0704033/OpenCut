export interface Span { startMs: number; endMs: number }

/** 按短时能量找静音段：门限取底噪与响度之间的相对值，保留前后余量避免切掉气口 */
export function findSilences(samples: Float32Array, sampleRate: number, { minMs = 500, padMs = 120 } = {}): Span[] {
  const size = Math.round(sampleRate * 0.02), levels: number[] = [];
  for (let at = 0; at < samples.length; at += size) { let sum = 0; const end = Math.min(samples.length, at + size); for (let i = at; i < end; i++) sum += samples[i]! ** 2; levels.push(Math.sqrt(sum / (end - at))); }
  if (!levels.length) return [];
  const sorted = [...levels].sort((a, b) => a - b), at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]!;
  // 环境噪声较大时底噪本身就超过响度的 8%，门限需抬到底噪之上
  const loud = at(0.9), floor = at(0.08), gate = Math.max(0.003, loud * 0.08, Math.min(loud * 0.25, floor * 2));
  const quiet = levels.map((v) => v < gate);
  // 不足 80 毫秒的响动（咂嘴、碰麦）不算说话
  for (let i = 0; i < quiet.length;) { let j = i; while (j < quiet.length && quiet[j] === quiet[i]) j++; if (!quiet[i] && j - i < 4 && i > 0 && j < quiet.length) quiet.fill(true, i, j); i = j; }
  const out: Span[] = [];
  for (let i = 0; i < quiet.length;) {
    let j = i; while (j < quiet.length && quiet[j] === quiet[i]) j++;
    const startMs = i * 20 + (i ? padMs : 0), endMs = j * 20 - (j < quiet.length ? padMs : 0);
    if (quiet[i] && endMs - startMs >= minMs) out.push({ startMs, endMs });
    i = j;
  }
  return out;
}

/** 合并重叠及间隔小于 gapMs 的区间 */
export function mergeSpans(spans: readonly Span[], gapMs = 0): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.startMs - b.startMs)) {
    const last = out.at(-1);
    if (last && s.startMs - last.endMs <= gapMs) last.endMs = Math.max(last.endMs, s.endMs); else out.push({ ...s });
  }
  return out;
}

/** 由每 32 毫秒一个的说话概率得到说话段：起止门限不同，避免在临界处来回跳 */
export function speechSpans(probabilities: ArrayLike<number>, stepMs: number, totalMs: number, { on = 0.5, off = 0.35, minSpeechMs = 200, minSilenceMs = 250, padMs = 120 } = {}): Span[] {
  const raw: Span[] = [];
  let start = -1, silence = 0;
  for (let i = 0; i < probabilities.length; i++) {
    const p = probabilities[i]!;
    if (start < 0) { if (p >= on) { start = i; silence = 0; } continue; }
    if (p >= off) { silence = 0; continue; }
    if (++silence * stepMs >= minSilenceMs) { raw.push({ startMs: start * stepMs, endMs: (i + 1 - silence) * stepMs }); start = -1; }
  }
  if (start >= 0) raw.push({ startMs: start * stepMs, endMs: totalMs });
  return mergeSpans(raw.filter((s) => s.endMs - s.startMs >= minSpeechMs).map((s) => ({ startMs: Math.max(0, s.startMs - padMs), endMs: Math.min(totalMs, s.endMs + padMs) })));
}

/** 把说话段装进不超过 maxMs 的窗口，在最长的停顿处分开；单段过长时在能量最低处切 */
export function packSpeech(spans: readonly Span[], maxMs: number, quietest: (fromMs: number, toMs: number) => number): Span[] {
  const pieces = spans.flatMap((s) => {
    const out: Span[] = [];
    let from = s.startMs;
    while (s.endMs - from > maxMs) { const cut = Math.max(from + 1000, quietest(from + maxMs * 0.6, from + maxMs)); out.push({ startMs: from, endMs: cut }); from = cut; }
    out.push({ startMs: from, endMs: s.endMs });
    return out;
  });
  const windows: Span[] = [];
  for (const p of pieces) {
    const last = windows.at(-1);
    // 停顿超过 2 秒就另起一窗：长静音里容易识别出不存在的话
    if (last && p.endMs - last.startMs <= maxMs && p.startMs - last.endMs < 2000) last.endMs = p.endMs; else windows.push({ ...p });
  }
  return windows;
}
