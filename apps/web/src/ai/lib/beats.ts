import { Fft } from './fft.ts';

export interface BeatResult {
  /** 每一拍，毫秒 */
  beatsMs: number[];
  bpm: number;
  /** 0..1，节奏的规律程度；偏低说明这段声音没有明显节拍 */
  confidence: number;
  /** beatsMs 中第一个重拍的下标，之后每 4 拍一个 */
  downbeat: number;
}

const SIZE = 1024, HOP = 256;
/** 起音强度：各频带对数能量的正向增量，另给出低频部分用来找重拍 */
function onsetEnvelope(samples: Float32Array, rate: number): { flux: Float32Array; low: Float32Array; fps: number } {
  const fft = new Fft(SIZE), window = Float32Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
  const edges: number[] = [];
  for (let k = 0; k <= 32; k++) edges.push(Math.min(SIZE / 2, Math.max(k + 1, Math.round(((30 * (Math.min(9000, rate / 2) / 30) ** (k / 32)) * SIZE) / rate))));
  const frames = Math.max(0, Math.floor(samples.length / HOP));
  const flux = new Float32Array(frames), low = new Float32Array(frames);
  let previous = new Float32Array(32);
  const re = new Float32Array(SIZE), im = new Float32Array(SIZE);
  for (let f = 0; f < frames; f++) {
    // 以 f*HOP 为窗中心
    const from = f * HOP - SIZE / 2;
    for (let i = 0; i < SIZE; i++) { re[i] = (samples[from + i] ?? 0) * window[i]!; im[i] = 0; }
    fft.transform(re, im);
    const bands = new Float32Array(32);
    for (let b = 0; b < 32; b++) {
      let sum = 0;
      for (let k = edges[b]!; k < Math.max(edges[b]! + 1, edges[b + 1]!); k++) sum += re[k]! ** 2 + im[k]! ** 2;
      bands[b] = Math.log10(1e-3 + sum);
      const d = Math.max(0, bands[b]! - previous[b]!);
      if (f) { flux[f]! += d; if (b < 10) low[f]! += d; }
    }
    previous = bands;
  }
  // 去掉缓慢起伏，只留突变
  const fps = rate / HOP, span = Math.round(fps * 0.5), out = new Float32Array(frames);
  let sum = 0;
  for (let i = 0; i < Math.min(span, frames); i++) sum += flux[i]!;
  for (let i = 0; i < frames; i++) {
    if (i + span < frames) sum += flux[i + span]!;
    if (i - span - 1 >= 0) sum -= flux[i - span - 1]!;
    out[i] = Math.max(0, flux[i]! - sum / (span * 2 + 1));
  }
  const sd = Math.sqrt(out.reduce((n, v) => n + v * v, 0) / (frames || 1)) || 1;
  for (let i = 0; i < frames; i++) out[i]! /= sd;
  return { flux: out, low, fps };
}

/** 自相关估计每拍的帧数，偏好 120 BPM 附近，消除快一倍慢一倍的歧义 */
function estimatePeriod(envelope: Float32Array, fps: number): { period: number; confidence: number } {
  // 去掉均值，否则毫无规律的噪声也会显得自相关
  const mean = envelope.reduce((a, b) => a + b, 0) / envelope.length, env = envelope.map((v) => v - mean);
  const min = Math.floor((fps * 60) / 210), max = Math.ceil((fps * 60) / 55);
  const ac = (lag: number) => { let s = 0; for (let i = lag; i < env.length; i++) s += env[i]! * env[i - lag]!; return s / Math.max(1, env.length - lag); };
  const zero = ac(0) || 1;
  const raw = new Float32Array(max * 2 + 2);
  for (let l = Math.max(1, min - 1); l < raw.length; l++) raw[l] = ac(l) / zero;
  let best = min, bestScore = -1;
  for (let l = min; l <= max; l++) {
    const around = (k: number) => Math.max(raw[k - 1] ?? 0, raw[k] ?? 0, raw[k + 1] ?? 0);
    const prior = Math.exp(-0.5 * (Math.log2((60 * fps) / l / 120) / 0.9) ** 2);
    const score = (around(l) + 0.5 * around(l * 2)) * prior;
    if (score > bestScore) { bestScore = score; best = l; }
  }
  const [a, b, c] = [raw[best - 1]!, raw[best]!, raw[best + 1]!], bend = a - 2 * b + c;
  return { period: best + (bend < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / bend)) : 0), confidence: Math.max(0, Math.min(1, b)) };
}

/** 节拍检测：起音强度 → 速度 → 动态规划选出既落在起音上又间隔均匀的拍点 */
export function detectBeats(samples: Float32Array, rate: number): BeatResult {
  const { flux: env, low, fps } = onsetEnvelope(samples, rate), n = env.length;
  if (n < fps * 2) return { beatsMs: [], bpm: 0, confidence: 0, downbeat: 0 };
  const { period, confidence } = estimatePeriod(env, fps);
  // 轻微平滑，允许拍点有一两帧偏差
  const local = Float32Array.from(env, (v, i) => 0.25 * (env[i - 1] ?? 0) + 0.5 * v + 0.25 * (env[i + 1] ?? 0));
  const score = new Float32Array(n), from = new Int32Array(n).fill(-1);
  const near = Math.round(period / 2), far = Math.round(period * 2);
  for (let i = 0; i < n; i++) {
    let best = 0, at = -1;
    for (let j = Math.max(0, i - far); j <= i - near; j++) { const s = score[j]! - 100 * Math.log((i - j) / period) ** 2 * 0.06; if (s > best) { best = s; at = j; } }
    score[i] = local[i]! + best; from[i] = at;
  }
  let end = n - 1;
  for (let i = Math.max(0, n - Math.ceil(period)); i < n; i++) if (score[i]! > score[end]!) end = i;
  const beats: number[] = [];
  for (let i = end; i >= 0; i = from[i]!) beats.push(i);
  beats.reverse();
  // 首尾没有声音处的拍点是推算出来的，去掉
  const threshold = 0.15 * Math.sqrt(beats.reduce((s, i) => s + local[i]! ** 2, 0) / (beats.length || 1));
  while (beats.length && local[beats[0]!]! < threshold) beats.shift();
  while (beats.length && local[beats.at(-1)!]! < threshold) beats.pop();
  const accent = [0, 1, 2, 3].map((k) => { let s = 0, c = 0; for (let i = k; i < beats.length; i += 4) { const b = beats[i]!; s += Math.max(low[b - 1] ?? 0, low[b]!, low[b + 1] ?? 0) + 0.3 * local[b]!; c++; } return s / (c || 1); });
  if (beats.length < 4) return { beatsMs: [], bpm: 0, confidence: 0, downbeat: 0 };
  const beatsMs = beats.map((i) => Math.round((i / fps) * 1000));
  const bpm = (60000 * (beats.length - 1)) / (beatsMs.at(-1)! - beatsMs[0]!);
  return { beatsMs, bpm: Math.round(bpm * 10) / 10, confidence, downbeat: accent.indexOf(Math.max(...accent)) };
}

export type BeatDensity = 'bar' | 'half' | 'beat' | 'double';
/** 按疏密取点：每小节、每两拍、每拍、每半拍 */
export function pickBeats({ beatsMs, downbeat }: BeatResult, density: BeatDensity): number[] {
  if (density === 'beat') return beatsMs;
  if (density === 'double') return beatsMs.flatMap((t, i) => (i + 1 < beatsMs.length ? [t, Math.round((t + beatsMs[i + 1]!) / 2)] : [t]));
  const step = density === 'bar' ? 4 : 2;
  return beatsMs.filter((_, i) => (i - downbeat) % step === 0);
}
