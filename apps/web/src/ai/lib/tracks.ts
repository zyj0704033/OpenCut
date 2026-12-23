/** 随时间变化的一维轨迹 */
export interface Sample { timeMs: number; value: number }

/** 高斯平滑，时间间隔不必均匀 */
export function smooth(samples: readonly Sample[], sigmaMs: number): Sample[] {
  return samples.map((s) => {
    let sum = 0, weight = 0;
    for (const o of samples) { const d = (o.timeMs - s.timeMs) / sigmaMs; if (Math.abs(d) > 3) continue; const w = Math.exp(-0.5 * d * d); sum += o.value * w; weight += w; }
    return { timeMs: s.timeMs, value: sum / weight };
  });
}
/** 中值滤波，去掉个别误检 */
export function median(samples: readonly Sample[], radius = 2): Sample[] {
  return samples.map((s, i) => { const w = samples.slice(Math.max(0, i - radius), i + radius + 1).map((x) => x.value).sort((a, b) => a - b); return { ...s, value: w[Math.floor(w.length / 2)]! }; });
}
/** 稳机位：主体没有离开当前构图中心 deadZone 以外就不动镜头 */
export function steady(samples: readonly Sample[], deadZone: number): Sample[] {
  let held = samples[0]?.value ?? 0;
  return samples.map((s) => { if (Math.abs(s.value - held) > deadZone) held = s.value - Math.sign(s.value - held) * deadZone; return { ...s, value: held }; });
}
/** 折线化简：用尽量少的关键帧表达轨迹，误差不超过 tolerance */
export function simplify(samples: readonly Sample[], tolerance: number): Sample[] {
  if (samples.length < 3) return [...samples];
  const keep = new Set([0, samples.length - 1]);
  const walk = (a: number, b: number) => {
    let worst = tolerance, at = -1;
    const p = samples[a]!, q = samples[b]!;
    for (let i = a + 1; i < b; i++) { const s = samples[i]!, line = p.value + ((q.value - p.value) * (s.timeMs - p.timeMs)) / (q.timeMs - p.timeMs), e = Math.abs(s.value - line); if (e > worst) { worst = e; at = i; } }
    if (at > 0) { keep.add(at); walk(a, at); walk(at, b); }
  };
  walk(0, samples.length - 1);
  return samples.filter((_, i) => keep.has(i));
}
