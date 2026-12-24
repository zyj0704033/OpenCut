import type { Params } from '@opencut/core';
import { RATE, type Stereo } from './constants.ts';

/** 流式效果：就地处理一段立体声，内部保存状态 */
export type Processor = (block: Stereo) => void;
export interface VoiceEffect {
  /** 半音数，由变速环节一并完成 */
  pitch?(p: Params): number;
  create?(p: Params): Processor;
  /** 输入停止后余音还要持续多久（毫秒）；没有余音的效果不写 */
  tailMs?(p: Params): number;
}

// ---------- 基本单元 ----------

type FilterKind = 'lowpass' | 'highpass' | 'bandpass' | 'lowshelf' | 'highshelf' | 'peak';
export interface Coefficients { b0: number; b1: number; b2: number; a1: number; a2: number }
export function biquad(kind: FilterKind, frequency: number, q = Math.SQRT1_2, gainDb = 0): Coefficients {
  const w = (2 * Math.PI * Math.min(frequency, RATE * 0.49)) / RATE, cos = Math.cos(w), alpha = Math.sin(w) / (2 * q), A = 10 ** (gainDb / 40), s = 2 * Math.sqrt(A) * alpha;
  let b0: number, b1: number, b2: number, a0 = 1 + alpha, a1 = -2 * cos, a2 = 1 - alpha;
  switch (kind) {
    case 'lowpass': b0 = b2 = (1 - cos) / 2; b1 = 1 - cos; break;
    case 'highpass': b0 = b2 = (1 + cos) / 2; b1 = -(1 + cos); break;
    case 'bandpass': b0 = alpha; b1 = 0; b2 = -alpha; break;
    case 'peak': b0 = 1 + alpha * A; b1 = a1; b2 = 1 - alpha * A; a0 = 1 + alpha / A; a2 = 1 - alpha / A; break;
    case 'lowshelf': b0 = A * (A + 1 - (A - 1) * cos + s); b1 = 2 * A * (A - 1 - (A + 1) * cos); b2 = A * (A + 1 - (A - 1) * cos - s); a0 = A + 1 + (A - 1) * cos + s; a1 = -2 * (A - 1 + (A + 1) * cos); a2 = A + 1 + (A - 1) * cos - s; break;
    case 'highshelf': b0 = A * (A + 1 + (A - 1) * cos + s); b1 = -2 * A * (A - 1 + (A + 1) * cos); b2 = A * (A + 1 + (A - 1) * cos - s); a0 = A + 1 - (A - 1) * cos + s; a1 = 2 * (A - 1 - (A + 1) * cos); a2 = A + 1 - (A - 1) * cos - s; break;
  }
  return { b0: b0 / a0, b1: b1 / a0, b2: b2 / a0, a1: a1 / a0, a2: a2 / a0 };
}
export function filter(...stages: Coefficients[]): Processor {
  const state = stages.map(() => new Float64Array(4));
  return (block) => stages.forEach(({ b0, b1, b2, a1, a2 }, i) => {
    const z = state[i]!;
    for (const c of [0, 1] as const) {
      const x = block[c];
      let z1 = z[c * 2]!, z2 = z[c * 2 + 1]!;
      for (let n = 0; n < x.length;) {
        for (const end = Math.min(x.length, n + 256); n < end; n++) { const v = x[n]!, y = b0 * v + z1; z1 = b1 * v - a1 * y + z2; z2 = b2 * v - a2 * y; x[n] = y; }
        // 静音时状态会衰减成极小的非规格化数，运算骤慢，及时归零
        if (Math.abs(z1) < 1e-15) z1 = 0;
        if (Math.abs(z2) < 1e-15) z2 = 0;
      }
      z[c * 2] = z1; z[c * 2 + 1] = z2;
    }
  });
}
const chain = (...list: Processor[]): Processor => (block) => { for (const p of list) p(block); };
const eachSample = (fn: (x: number, n: number, c: 0 | 1) => number): Processor => {
  let at = 0;
  return (block) => { for (const c of [0, 1] as const) { const x = block[c]; for (let i = 0; i < x.length; i++) x[i] = fn(x[i]!, at + i, c); } at += block[0].length; };
};
const drive = (amount: number, level = 1): Processor => { const k = 1 + amount * 20, norm = level / Math.tanh(k * 0.5); return eachSample((x) => Math.tanh(x * k) * norm * 0.5); };
const gain = (g: number): Processor => eachSample((x) => x * g);
/** 放大并柔和封顶 */
const boost = (g: number): Processor => eachSample((x) => Math.tanh(x * g) * 0.8);
/** 原声与效果声混合 */
const blend = (wet: number, effect: Processor, dry = 1 - wet): Processor => (block) => {
  const copy: Stereo = [block[0].slice(), block[1].slice()];
  effect(copy);
  for (const c of [0, 1] as const) for (let i = 0; i < block[c].length; i++) block[c][i] = block[c][i]! * dry + copy[c][i]! * wet;
};
const oscillator = (hz: number) => { const k = (2 * Math.PI * hz) / RATE; return (n: number) => Math.sin(n * k); };

/** 可调制的延迟线，延迟以采样计，支持小数 */
class DelayLine {
  private readonly data: Float32Array; private at = 0;
  constructor(max: number) { this.data = new Float32Array(Math.ceil(max) + 4); }
  read(delay: number): number { const n = this.data.length, p = this.at - delay, i = Math.floor(p), f = p - i; return this.data[(i + n * 2) % n]! * (1 - f) + this.data[(i + 1 + n * 2) % n]! * f; }
  write(x: number): void { this.data[this.at] = x; this.at = (this.at + 1) % this.data.length; }
}
const modulatedDelay = (baseMs: number, depthMs: number, hz: number, spread = 0): Processor => {
  const lines = [0, 1].map(() => new DelayLine(((baseMs + depthMs) / 1000) * RATE + 2)) as [DelayLine, DelayLine], k = (2 * Math.PI * hz) / RATE;
  return eachSample((x, n, c) => { lines[c].write(x); return lines[c].read(1 + ((baseMs + depthMs * Math.sin(n * k + c * spread)) / 1000) * RATE); });
};
const echo = (ms: number, feedback: number, wet: number, tone = 4000, pingPong = false): Processor => {
  const size = (ms / 1000) * RATE, lines = [new DelayLine(size + 1), new DelayLine(size + 1)] as const, k = 1 - Math.exp((-2 * Math.PI * tone) / RATE), low = [0, 0];
  return (block) => {
    const [l, r] = block;
    for (let i = 0; i < l.length; i++) {
      for (const c of [0, 1] as const) low[c]! += (lines[c].read(size) - low[c]!) * k;
      const [a, b] = low as [number, number];
      if (pingPong) { lines[0].write((l[i]! + r[i]!) * 0.5 + b * feedback); lines[1].write(a * feedback); } else { lines[0].write(l[i]! + a * feedback); lines[1].write(r[i]! + b * feedback); }
      l[i] = l[i]! + a * wet; r[i] = r[i]! + b * wet;
    }
  };
};
/** 余音低于此幅度（-54dB）便听不见 */
const FADED = 0.002, MAX_TAIL = 8000;
const decay = (loopMs: number, feedback: number, level = 1): number => (level <= FADED || feedback <= 0 ? (level <= FADED ? 0 : loopMs) : Math.min(MAX_TAIL, loopMs * (1 + Math.log(FADED / level) / Math.log(feedback))));
const echoTail = (ms: number, feedback: number, wet: number): number => decay(ms, feedback, wet);
/** 最长一路梳状滤波约 37ms 循环一次 */
const reverbTail = (size: number, wet: number): number => decay(37, 0.7 + size * 0.28, wet);
/** 八路梳状 + 四路全通的混响。size 0..1 决定空间大小与衰减，damp 为高频吸收 */
function reverb(size: number, damp: number, wet: number): Processor {
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617], passes = [556, 441, 341, 225], feedback = 0.7 + size * 0.28;
  const make = (extra: number) => ({ combs: combs.map((n) => ({ d: new Float32Array(Math.round((n + extra) * 1.088)), i: 0, low: 0 })), passes: passes.map((n) => ({ d: new Float32Array(Math.round((n + extra) * 1.088)), i: 0 })) });
  const sides = [make(0), make(23)] as const;
  return (block) => {
    const [l, r] = block;
    for (let i = 0; i < l.length; i++) {
      const input = (l[i]! + r[i]!) * 0.015 + 1e-18;
      for (const c of [0, 1] as const) {
        const s = sides[c];
        let y = 0;
        for (const k of s.combs) { const v = k.d[k.i]!; k.low = v * (1 - damp) + k.low * damp; k.d[k.i] = input + k.low * feedback; k.i = (k.i + 1) % k.d.length; y += v; }
        for (const k of s.passes) { const v = k.d[k.i]!; k.d[k.i] = y + v * 0.5; k.i = (k.i + 1) % k.d.length; y = v - y; }
        block[c][i] = block[c][i]! * (1 - wet * 0.35) + y * wet * 3;
      }
    }
  };
}
/** 可复现的噪声：同一片段每次播放和导出都相同 */
const noise = (seed = 1): (() => number) => { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2147483648 - 1; }; };
const crackle = (density: number, level: number): Processor => {
  const random = noise(7), low = noise(11);
  let pop = 0;
  return (block) => { const [l, r] = block; for (let i = 0; i < l.length; i++) { if (Math.abs(random()) < density / RATE) pop = low() * 0.8; const x = (pop + low() * 0.05) * level; pop *= 0.82; l[i]! += x; r[i]! += x; } };
};
/** 声码：按频段提取人声包络，去驱动另一音源 */
function vocoder(carrier: () => (n: number) => number, bands = 16): Processor {
  const list = Array.from({ length: bands }, (_, i) => { const f = 120 * (7500 / 120) ** (i / (bands - 1)); return { voice: filter(biquad('bandpass', f, 5)), tone: filter(biquad('bandpass', f, 5)), envelope: 0 }; });
  const source = carrier(), rise = 1 - Math.exp(-1 / (RATE * 0.004)), fall = 1 - Math.exp(-1 / (RATE * 0.025));
  let at = 0;
  return (block) => {
    const n = block[0].length, voice = new Float32Array(n), tone = new Float32Array(n), out = new Float32Array(n);
    for (let i = 0; i < n; i++) { voice[i] = (block[0][i]! + block[1][i]!) * 0.5; tone[i] = source(at + i); }
    at += n;
    for (const b of list) {
      const v: Stereo = [voice.slice(), new Float32Array(n)], t: Stereo = [tone.slice(), new Float32Array(n)];
      b.voice(v); b.tone(t);
      for (let i = 0; i < n; i++) { const e = Math.abs(v[0][i]!); b.envelope += (e - b.envelope) * (e > b.envelope ? rise : fall); out[i]! += t[0][i]! * b.envelope; }
    }
    block[0].set(out); block[1].set(out);
  };
}
const sawtooth = (hz: number) => (n: number) => { const p = (n * hz) / RATE; return (p - Math.floor(p)) * 2 - 1; };
const autoPan = (hz: number, depth: number): Processor => {
  const lfo = oscillator(hz);
  let at = 0;
  return (block) => { const [l, r] = block; for (let i = 0; i < l.length; i++) { const p = lfo(at + i) * depth, m = (l[i]! + r[i]!) * 0.5, side = 1 - depth; l[i] = l[i]! * side + m * depth * Math.sqrt(1 - p) * 1.1; r[i] = r[i]! * side + m * depth * Math.sqrt(1 + p) * 1.1; } at += l.length; };
};

// ---------- 效果表，ID 与 core 目录 catalog/builtin/audio.ts 一一对应 ----------

const num = (p: Params, key: string, fallback: number) => { const v = p[key]; return typeof v === 'number' ? v : fallback; };
const power = (p: Params) => num(p, 'intensity', 0.7);
export const voiceEffects: Record<string, VoiceEffect> = {
  voice_loli: { pitch: (p) => 3 + 5 * power(p), create: (p) => filter(biquad('highshelf', 3500, 0.7, 4 * power(p)), biquad('lowshelf', 200, 0.7, -6 * power(p))) },
  voice_uncle: { pitch: (p) => -2 - 4 * power(p), create: (p) => filter(biquad('lowshelf', 180, 0.7, 5 * power(p)), biquad('highshelf', 5000, 0.7, -3 * power(p))) },
  voice_girl: { pitch: (p) => 2 + 3 * power(p), create: (p) => filter(biquad('peak', 2800, 0.9, 3 * power(p)), biquad('lowshelf', 180, 0.7, -4 * power(p))) },
  voice_boy: { pitch: (p) => -1 - 3 * power(p), create: (p) => filter(biquad('peak', 220, 0.9, 3 * power(p))) },
  voice_chipmunk: { pitch: (p) => 6 + 7 * power(p) },
  voice_monster: { pitch: (p) => -5 - 7 * power(p), create: (p) => chain(drive(0.25 * power(p)), blend(0.35 * power(p), modulatedDelay(18, 4, 0.7)), filter(biquad('lowshelf', 120, 0.7, 6))) },
  voice_robot: { create: (p) => { const k = power(p), wave = oscillator(55); return chain(blend(k, eachSample((x, n) => x * wave(n) * 1.6)), echo(9, 0.55 * k, 0.6 * k, 9000)); }, tailMs: (p) => echoTail(9, 0.55 * power(p), 0.6 * power(p)) },
  voice_electronic: { create: (p) => blend(0.35 + 0.65 * power(p), chain(vocoder(() => { const a = sawtooth(110), b = sawtooth(110.7), c = sawtooth(165); return (n) => a(n) + b(n) + c(n) * 0.7; }), boost(9))) },
  voice_whisper: { create: (p) => blend(0.4 + 0.6 * power(p), chain(vocoder(() => { const r = noise(3); return () => r(); }), boost(14))) },
  voice_telephone: { create: (p) => blend(0.3 + 0.7 * power(p), chain(filter(biquad('highpass', 400), biquad('highpass', 400), biquad('lowpass', 3000), biquad('lowpass', 3000)), drive(0.12), gain(1.1))) },
  voice_walkie: { create: (p) => { const hiss = noise(5); return blend(0.3 + 0.7 * power(p), chain(filter(biquad('highpass', 550), biquad('highpass', 550), biquad('lowpass', 2600), biquad('lowpass', 2600)), drive(0.5, 0.8), eachSample((x) => x + hiss() * 0.006))); } },
  voice_megaphone: { create: (p) => blend(0.3 + 0.7 * power(p), chain(filter(biquad('highpass', 500), biquad('peak', 1600, 1.2, 9), biquad('lowpass', 4500)), drive(0.4, 0.9), echo(70, 0.25, 0.2))), tailMs: (p) => echoTail(70, 0.25, 0.2) },
  voice_radio: { create: (p) => blend(0.3 + 0.7 * power(p), chain(filter(biquad('highpass', 250), biquad('peak', 1100, 0.8, 5), biquad('lowpass', 4200)), drive(0.15), crackle(9, 0.05 * power(p)))) },
  voice_vinyl: { create: (p) => chain(blend(power(p), modulatedDelay(6, 0.7, 0.55)), filter(biquad('highpass', 60), biquad('lowpass', 15000 - 8000 * power(p))), crackle(14, 0.09 * power(p))) },
  voice_echo: { create: (p) => echo(num(p, 'timeMs', 320), 0.25 + 0.45 * power(p), 0.35 + 0.45 * power(p)), tailMs: (p) => echoTail(num(p, 'timeMs', 320), 0.25 + 0.45 * power(p), 0.35 + 0.45 * power(p)) },
  voice_valley: { create: (p) => chain(echo(520, 0.3 + 0.35 * power(p), 0.3 + 0.4 * power(p), 2600, true), reverb(0.75, 0.35, 0.35 * power(p))), tailMs: (p) => Math.max(echoTail(520, 0.3 + 0.35 * power(p), 0.3 + 0.4 * power(p)), reverbTail(0.75, power(p))) },
  voice_hall: { create: (p) => reverb(num(p, 'size', 0.7), 0.25, power(p)), tailMs: (p) => reverbTail(num(p, 'size', 0.7), power(p)) },
  voice_bathroom: { create: (p) => chain(reverb(0.3, 0.08, power(p)), filter(biquad('peak', 1900, 1, 3 * power(p)))), tailMs: (p) => reverbTail(0.3, power(p)) },
  voice_ktv: { create: (p) => chain(filter(biquad('highshelf', 6000, 0.7, 2.5), biquad('lowshelf', 160, 0.7, 2)), echo(170, 0.32 * power(p), 0.32 * power(p), 5000), reverb(0.5, 0.3, 0.55 * power(p))), tailMs: (p) => reverbTail(0.5, power(p)) },
  voice_underwater: { create: (p) => chain(blend(0.6, modulatedDelay(9, 3 * power(p), 0.9, 1.2)), filter(biquad('lowpass', 1400 - 900 * power(p), 1.4), biquad('lowpass', 1800 - 900 * power(p))), gain(1.3)) },
  voice_tremble: { create: (p) => modulatedDelay(4, 1.6 * power(p), 6.2) },
  voice_chorus: { create: (p) => { const k = power(p); return chain(blend(0.45 * k, modulatedDelay(17, 3, 0.8, 1.6), 1 - 0.2 * k), blend(0.4 * k, modulatedDelay(26, 4, 0.53, 2.4), 1 - 0.1 * k)); } },
  voice_surround: { create: (p) => chain(autoPan(num(p, 'speed', 0.15), 0.35 + 0.65 * power(p)), reverb(0.35, 0.4, 0.2 * power(p))), tailMs: (p) => reverbTail(0.35, 0.3 * power(p)) },
  voice_bass: { create: (p) => chain(filter(biquad('lowshelf', 130, 0.7, 4 + 9 * power(p))), gain(0.85)) },
};
