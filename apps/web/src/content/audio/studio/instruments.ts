import { SR, Svf, TAU, adsr, bandpass, blep, hz, lowpass, peak, rng, saturate, type Buf } from './dsp.ts';

export interface Note { midi: number; /** 秒 */ dur: number; vel: number; /** 连奏时的上一音高，用于滑音 */ from?: number; seed: number }
export type Instrument = (n: Note) => Buf;

interface SynthOptions {
  osc: 'saw' | 'square' | 'tri' | 'sine'; voices?: number; detune?: number; pulse?: number; sub?: number; noise?: number;
  a: number; d: number; s: number; r: number;
  /** 截止频率：基频的倍数，加上固定赫兹 */
  cutoff: number; base?: number; q?: number; env?: number; ea?: number; ed?: number;
  vib?: number; vibRate?: number; glide?: number; drive?: number;
  /** 合奏：每个声部各有自己的颤音速度、相位、音准漂移和起音先后，不再像一台合成器 */
  ensemble?: boolean;
  /** 弓毛擦弦声；起音最明显 */ bow?: number;
  /** 琴体共鸣 */ body?: [freq: number, q: number, gainDb: number][];
}
/** 通用减法合成器：铺底、主奏、贝斯、铜管、弦乐都由它配出 */
export const synth = (o: SynthOptions): Instrument => ({ midi, dur, vel, from, seed }) => {
  const n = Math.ceil((dur + o.r * 1.5) * SR), out = new Float32Array(n), f0 = hz(midi), start = from !== undefined && o.glide ? hz(from) : f0, random = rng(seed), voices = o.voices ?? 1;
  const phase = Array.from({ length: voices }, () => random()), ratio = Array.from({ length: voices }, (_, i) => 2 ** (((voices > 1 ? i / (voices - 1) - 0.5 : 0) * (o.detune ?? 12)) / 1200)), tri = new Float64Array(voices), filter = new Svf(), norm = 1 / Math.sqrt(voices);
  const own = o.ensemble ? Array.from({ length: voices }, () => ({ rate: 0.86 + random() * 0.28, at: random() * TAU, drift: (random() - 0.5) * 0.0024, late: random() * 0.03, level: 0.8 + random() * 0.4 })) : null, wobble = new Float64Array(voices).fill(1);
  const scrape = new Svf(); scrape.set(Math.min(6500, 1800 + f0 * 2), 0.8);
  let sub = random(), freq = f0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    if ((i & 15) === 0) {
      freq = o.glide && start !== f0 ? f0 * (start / f0) ** Math.exp(-t / o.glide) : f0;
      const depth = (o.vib ?? 0) * Math.min(1, Math.max(0, t - 0.08) / 0.35);
      if (own) for (let v = 0; v < voices; v++) { const p = own[v]!; wobble[v] = 1 + depth * Math.sin(TAU * (o.vibRate ?? 5.4) * p.rate * t + p.at) + p.drift * Math.sin(t * 1.7 + p.at); }
      else freq *= 1 + depth * Math.sin(TAU * (o.vibRate ?? 5.4) * t);
      const e = adsr(t, dur, o.ea ?? 0.002, o.ed ?? o.d, 0, o.r) * (o.env ?? 0) * (0.5 + vel * 0.5);
      filter.set((f0 * o.cutoff + (o.base ?? 0)) * (0.66 + vel * 0.44) * 2 ** e, o.q ?? 0.8);
    }
    let x = 0;
    for (let v = 0; v < voices; v++) {
      const dt = (freq * ratio[v]! * wobble[v]!) / SR, gain = own ? own[v]!.level * Math.min(1, Math.max(0, t - own[v]!.late) / 0.02) : 1; let p = phase[v]! + dt; if (p >= 1) p -= 1; phase[v] = p;
      if (o.osc === 'saw') x += (2 * p - 1 - blep(p, dt)) * gain;
      else if (o.osc === 'sine') x += Math.sin(TAU * p);
      else { const w = o.pulse ?? 0.5; let q = p + 1 - w; if (q >= 1) q -= 1; const s = (p < w ? 1 : -1) + blep(p, dt) - blep(q, dt); if (o.osc === 'square') x += s - (2 * w - 1); else { tri[v] = tri[v]! * 0.9995 + s * dt * 4; x += tri[v]!; } }
    }
    x *= norm;
    if (o.sub) { sub += (freq * 0.5) / SR; if (sub >= 1) sub -= 1; x += Math.sin(TAU * sub) * o.sub; }
    if (o.noise) x += (random() * 2 - 1) * o.noise;
    if (o.bow) { scrape.run(random() * 2 - 1); x += scrape.band * o.bow * (0.35 + 2.2 * Math.exp(-t / 0.05)); }
    filter.run(x);
    out[i] = filter.low * adsr(t, dur, o.a, o.d, o.s, o.r) * vel;
  }
  for (const [freq, q, gain] of o.body ?? []) peak(out, freq, q, gain);
  if (o.drive) saturate(out, o.drive);
  return out;
};

/** 调频：电钢、钟琴、木琴 */
export const fm = (o: { ratio: number; index: number; decay: number; d: number; r: number; s?: number; second?: [ratio: number, amount: number, decay: number]; body?: number }): Instrument => ({ midi, dur, vel }) => {
  const f = hz(midi), len = o.s ? dur + o.r * 1.4 : Math.min(dur + o.r * 1.4, o.d * 1.6), n = Math.ceil(len * SR), out = new Float32Array(n), k = o.index * (0.35 + vel * 0.8) * Math.min(1, 700 / f + 0.35);
  for (let i = 0; i < n; i++) {
    const t = i / SR, m = Math.sin(TAU * f * o.ratio * t) * k * Math.exp(-t / o.decay);
    let x = Math.sin(TAU * f * t + m); if (o.second) x += Math.sin(TAU * f * o.second[0] * t) * o.second[1] * Math.exp(-t / o.second[2]);
    out[i] = x * Math.min(1, t / 0.002) * (o.s ? adsr(t, dur, 0.002, o.d, o.s, o.r) : Math.exp((-t * 4.6) / o.d) * (t > dur ? Math.exp((-(t - dur) * 4) / o.r) : 1)) * vel;
  }
  return out;
};

/** 拨弦（Karplus–Strong）：吉他、尤克里里、古筝、竖琴、贝斯 */
export const string = (o: { ring: number; bright: number; pick?: number; body?: [number, number, number][]; r?: number; bend?: number; drive?: number }): Instrument => ({ midi, dur, vel, seed }) => {
  const f = hz(midi), ring = o.ring * Math.min(1.6, (220 / f) ** 0.35), n = Math.ceil(Math.min(dur + (o.r ?? 0.25), ring * 1.3) * SR), out = new Float32Array(n), random = rng(seed);
  const period = SR / f, size = Math.ceil(period) + 4, line = new Float32Array(size), burst = new Float32Array(Math.floor(period));
  for (let i = 0; i < burst.length; i++) burst[i] = random() * 2 - 1;
  const lp = new Svf(); lp.set(500 + o.bright * 9000 * (0.35 + vel * 0.65)); for (let i = 0; i < burst.length; i++) { lp.run(burst[i]!); burst[i] = lp.low; }
  // 拨弦位置形成梳状缺口
  const comb = Math.max(1, Math.round(period * (o.pick ?? 0.18))), src = burst.slice(); let mean = 0;
  for (let i = 0; i < burst.length; i++) { burst[i] = src[i]! - 0.7 * src[(i - comb + burst.length) % burst.length]!; mean += burst[i]! / burst.length; }
  let level = 0; for (const x of burst) level = Math.max(level, Math.abs(x - mean));
  const g = 10 ** (-3 / (ring * f)), blend = 0.5 - o.bright * 0.42; let w = 0, last = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR, p = (o.bend ? period / (1 + o.bend * Math.exp(-t / 0.045)) : period) - blend;
    let r = w - p; while (r < 0) r += size; const a = Math.floor(r), frac = r - a, y = line[a % size]! * (1 - frac) + line[(a + 1) % size]! * frac;
    const s = (y * (1 - blend) + last * blend) * g; last = y;
    const x = (i < burst.length ? (burst[i]! - mean) / (level || 1) : 0) + s; line[w] = x; w = (w + 1) % size;
    out[i] = x * vel * (t > dur ? Math.exp((-(t - dur) * 5) / (o.r ?? 0.25)) : 1);
  }
  for (const [freq, q, gain] of o.body ?? []) peak(out, freq, q, gain);
  if (o.drive) { saturate(out, o.drive); lowpass(out, 4200, 0.9); }
  return out;
};

/** 钢琴：带非谐性的分音叠加，两段衰减，三弦微失谐 */
export const piano = (soft = 0): Instrument => ({ midi, dur, vel, seed }) => {
  const f = hz(midi), life = Math.min(9, 5.5 * (220 / f) ** 0.45), n = Math.ceil(Math.min(dur + 0.45, life) * SR), out = new Float32Array(n), random = rng(seed + midi), B = 0.00035 * (f / 261) ** 1.3, count = Math.min(f < 150 ? 34 : 22, Math.floor(9500 / f)), hard = (0.25 + vel * 0.75) * (1 - soft * 0.55);
  for (let k = 1; k <= Math.max(1, count); k++) {
    const fk = f * k * Math.sqrt(1 + B * k * k), amp = (k ** -(1.75 - hard * 0.85)) * (0.55 + 0.45 * Math.abs(Math.sin(Math.PI * k * 0.123))) * (fk > 6500 ? 0.3 : 1), fast = life * 0.12 / (1 + k * 0.22), slow = life * 0.42 / (1 + k * 0.32);
    for (const cents of k < 7 ? [-0.7, 0.8] : [0]) {
      const w = (TAU * fk * 2 ** (cents / 1200)) / SR, c = Math.cos(w), s = Math.sin(w), p0 = random() * 0.6; let x = Math.sin(p0), y = Math.cos(p0), e1 = amp * 0.62, e2 = amp * 0.38; const d1 = Math.exp(-1 / (fast * SR)), d2 = Math.exp(-1 / (slow * SR));
      for (let i = 0; i < n; i++) { const nx = x * c + y * s; y = y * c - x * s; x = nx; out[i]! += x * (e1 + e2) * (k < 7 ? 0.5 : 1); e1 *= d1; e2 *= d2; }
    }
  }
  const knock = new Float32Array(Math.min(n, Math.floor(0.05 * SR))); for (let i = 0; i < knock.length; i++) knock[i] = (random() * 2 - 1) * Math.exp(-i / (0.008 * SR)); bandpass(knock, 900 + f * 0.6, 0.8);
  for (let i = 0; i < n; i++) { const t = i / SR; out[i] = (out[i]! + (knock[i] ?? 0) * 0.35 * hard) * Math.min(1, t / 0.0015) * (t > dur ? Math.exp(-(t - dur) / 0.09) : 1) * vel * 0.6; }
  return out;
};

/** 吹管：带气声、起音上滑与颤音的笛、箫、口哨 */
export const flute = (o: { breath: number; bright: number; vib?: number; buzz?: number }): Instrument => ({ midi, dur, vel, from, seed }) => {
  const f0 = hz(midi), r = 0.12, n = Math.ceil((dur + r * 1.6) * SR), out = new Float32Array(n), random = rng(seed), noise = new Svf(); let ph = 0; noise.set(f0 * 2, 1.4);
  const start = from !== undefined ? hz(from) / f0 : 0.965;
  for (let i = 0; i < n; i++) {
    const t = i / SR, e = adsr(t, dur, 0.045, 0.3, 0.82, r), v = Math.min(1, Math.max(0, t - 0.18) / 0.3) * (o.vib ?? 0.006); ph += (f0 * (1 + (start - 1) * Math.exp(-t / 0.022)) * (1 + v * Math.sin(TAU * 5.2 * t))) / SR;
    const p = TAU * ph; let x = Math.sin(p) + o.bright * (0.42 * Math.sin(2 * p) + 0.24 * Math.sin(3 * p + 0.4) + 0.1 * Math.sin(4 * p)); if (o.buzz) x += o.buzz * Math.sin(p * 5 + Math.sin(p * 3) * 1.4) * 0.3;
    noise.run(random() * 2 - 1); out[i] = (x * (1 + v * 14 * Math.sin(TAU * 5.2 * t + 0.8) * 0.4) + noise.band * o.breath * (1 + 3 * Math.exp(-t / 0.03))) * e * vel * 0.7;
  }
  return out;
};
/** 二胡：锯齿波经琴筒共鸣，大颤音加滑音 */
export const erhu: Instrument = (note) => {
  const out = synth({ osc: 'saw', a: 0.07, d: 0.4, s: 0.85, r: 0.14, cutoff: 5, base: 900, q: 0.8, vib: 0.011, vibRate: 5.8, glide: 0.045, noise: 0.03 })({ ...note, from: note.from ?? note.midi - 0.7 });
  peak(out, 780, 3, 8); peak(out, 1650, 3, 7); peak(out, 2900, 4, 5); return out;
};
/** 人声合唱「啊」 */
export const choir: Instrument = (note) => {
  const raw = synth({ osc: 'saw', voices: 5, detune: 26, a: 0.28, d: 0.5, s: 0.9, r: 0.6, cutoff: 9, base: 800, vib: 0.004, vibRate: 4.7, noise: 0.05 })(note), out = new Float32Array(raw.length);
  for (const [f, q, g] of [[730, 5, 1], [1090, 6, 0.6], [2440, 8, 0.3], [3400, 8, 0.12]] as const) { const b = raw.slice(); bandpass(b, f, q); for (let i = 0; i < b.length; i++) out[i]! += b[i]! * q * g * 0.5; }
  return out;
};
/** 失真电吉他强力和弦 */
export const powerGuitar: Instrument = (n) => { const a = string({ ring: 5, bright: 0.75, pick: 0.12, r: 0.06 }), out = a(n), five = a({ ...n, midi: n.midi + 7, seed: n.seed + 1 }), eight = a({ ...n, midi: n.midi + 12, seed: n.seed + 2 }); for (let i = 0; i < out.length; i++) out[i] = out[i]! + (five[i] ?? 0) * 0.8 + (eight[i] ?? 0) * 0.5; peak(out, 700, 0.8, 5); saturate(out, 9); lowpass(out, 3800, 0.8); lowpass(out, 5200); peak(out, 180, 1, 2); for (let i = 0; i < out.length; i++) out[i]! *= 0.4 * n.vel; return out; };

const VIOLIN_BODY: [number, number, number][] = [[290, 3, 4], [480, 3, 3], [1050, 1.6, -4], [2700, 1.4, 5]], CELLO_BODY: [number, number, number][] = [[105, 3, 4], [220, 2.5, 3], [900, 1.4, -4], [2100, 1.6, 3]];
const GUITAR_BODY: [number, number, number][] = [[105, 2.4, 6], [210, 2, 4], [420, 1.6, 2], [2600, 1.2, 2]];
export const instruments = {
  piano: piano(), softPiano: piano(1),
  epiano: fm({ ratio: 1, index: 1.5, decay: 0.5, d: 2.6, r: 0.25, second: [14, 0.035, 0.12] }), wurli: fm({ ratio: 2, index: 0.9, decay: 0.35, d: 2, r: 0.2 }),
  guitar: string({ ring: 3.2, bright: 0.42, body: GUITAR_BODY, r: 0.3 }), nylon: string({ ring: 2.4, bright: 0.24, pick: 0.28, body: GUITAR_BODY, r: 0.25 }), uke: string({ ring: 1.3, bright: 0.34, body: [[320, 2, 6], [620, 2, 3]], r: 0.16 }),
  muted: string({ ring: 0.28, bright: 0.45, pick: 0.1, r: 0.05 }), clean: string({ ring: 3, bright: 0.5, pick: 0.12, r: 0.12, body: [[900, 1, 2]] }), harp: string({ ring: 4, bright: 0.3, pick: 0.4, r: 1.2, body: [[240, 1.5, 3]] }),
  guzheng: string({ ring: 3.6, bright: 0.72, pick: 0.09, r: 1.4, bend: 0.018, body: [[260, 1.6, 4], [1400, 1.4, 3]] }), pipa: string({ ring: 0.9, bright: 0.8, pick: 0.08, r: 0.3, body: [[480, 2, 6], [1100, 2, 3]] }),
  pizz: string({ ring: 0.42, bright: 0.2, pick: 0.35, r: 0.12, body: [[280, 1.6, 7], [560, 1.8, 3]] }), power: powerGuitar,
  bass: string({ ring: 2.6, bright: 0.14, pick: 0.22, r: 0.09, body: [[90, 1, 4]] }), slap: string({ ring: 1.8, bright: 0.5, pick: 0.08, r: 0.06, body: [[90, 1, 5], [1800, 1.2, 4]] }), upright: string({ ring: 0.95, bright: 0.09, pick: 0.35, r: 0.12, body: [[110, 1.2, 6]] }),
  synthBass: synth({ osc: 'saw', sub: 0.8, a: 0.003, d: 0.25, s: 0.6, r: 0.06, cutoff: 2, base: 60, q: 1.3, env: 2, ed: 0.18, drive: 1.4 }), acid: synth({ osc: 'square', a: 0.003, d: 0.2, s: 0.4, r: 0.05, cutoff: 2, base: 80, q: 4, env: 3, ed: 0.16, drive: 1.5, glide: 0.03 }),
  sub: synth({ osc: 'sine', a: 0.006, d: 0.3, s: 0.9, r: 0.09, cutoff: 12, base: 200, drive: 1.5 }), eight: (n: Note) => { const g = synth({ osc: 'sine', a: 0.002, d: 1.6, s: 0.35, r: 0.18, cutoff: 14, base: 300, glide: 0.05, drive: 2.4 }); return g({ ...n, from: n.from ?? n.midi + 9 }); },
  pad: synth({ osc: 'saw', voices: 5, detune: 22, a: 0.5, d: 1, s: 0.85, r: 1, cutoff: 3, base: 350, vib: 0.002, vibRate: 0.7 }), warm: synth({ osc: 'tri', voices: 3, detune: 14, a: 0.35, d: 1, s: 0.9, r: 0.9, cutoff: 4, base: 300 }), glass: synth({ osc: 'square', pulse: 0.32, voices: 4, detune: 18, a: 0.8, d: 1, s: 0.8, r: 1.4, cutoff: 3, base: 500, env: 0.8, ea: 0.9, ed: 2 }),
  strings: synth({ osc: 'saw', voices: 8, detune: 17, a: 0.16, d: 0.6, s: 0.88, r: 0.5, cutoff: 4.5, base: 1100, vib: 0.005, vibRate: 5.3, ensemble: true, bow: 0.05, body: VIOLIN_BODY }), spicc: synth({ osc: 'saw', voices: 6, detune: 16, a: 0.01, d: 0.16, s: 0.2, r: 0.14, cutoff: 4.5, base: 900, env: 1.1, ed: 0.1, ensemble: true, bow: 0.3, body: CELLO_BODY }), cello: synth({ osc: 'saw', voices: 4, detune: 9, a: 0.1, d: 0.5, s: 0.88, r: 0.34, cutoff: 5, base: 600, vib: 0.007, vibRate: 5, glide: 0.035, ensemble: true, bow: 0.08, body: CELLO_BODY }), violin: synth({ osc: 'saw', voices: 3, detune: 6, a: 0.085, d: 0.4, s: 0.9, r: 0.28, cutoff: 4.5, base: 1500, vib: 0.0095, vibRate: 5.8, glide: 0.035, ensemble: true, bow: 0.09, body: VIOLIN_BODY }),
  brass: synth({ osc: 'saw', voices: 4, detune: 14, a: 0.035, d: 0.35, s: 0.7, r: 0.14, cutoff: 1.6, base: 350, env: 2.3, ea: 0.05, ed: 0.5, vib: 0.003, ensemble: true, body: [[600, 1.5, 3], [1300, 1.6, 3]] }), horn: synth({ osc: 'saw', voices: 4, detune: 12, a: 0.1, d: 0.6, s: 0.8, r: 0.4, cutoff: 1.5, base: 250, env: 1.4, ea: 0.14, ed: 1, vib: 0.0035, ensemble: true, body: [[380, 1.6, 4]] }),
  lead: synth({ osc: 'saw', voices: 3, detune: 14, a: 0.008, d: 0.3, s: 0.75, r: 0.14, cutoff: 6, base: 900, q: 1.1, env: 1, vib: 0.004, glide: 0.03 }), softLead: synth({ osc: 'tri', voices: 2, detune: 8, a: 0.02, d: 0.3, s: 0.8, r: 0.18, cutoff: 7, base: 400, vib: 0.005, glide: 0.04 }), superSaw: synth({ osc: 'saw', voices: 7, detune: 34, a: 0.008, d: 0.4, s: 0.8, r: 0.18, cutoff: 9, base: 1800 }),
  pluck: synth({ osc: 'saw', voices: 3, detune: 16, a: 0.002, d: 0.22, s: 0.05, r: 0.16, cutoff: 2, base: 200, env: 3.4, ed: 0.16, q: 1.1 }), stab: synth({ osc: 'saw', voices: 5, detune: 20, a: 0.003, d: 0.25, s: 0.15, r: 0.14, cutoff: 3, base: 400, env: 2, ed: 0.2 }), organ: synth({ osc: 'square', voices: 2, detune: 5, sub: 0.7, a: 0.008, d: 0.1, s: 0.95, r: 0.06, cutoff: 5, base: 500 }),
  square: synth({ osc: 'square', pulse: 0.25, a: 0.002, d: 0.12, s: 0.7, r: 0.04, cutoff: 40, base: 4000, vib: 0.004 }), square50: synth({ osc: 'square', a: 0.002, d: 0.1, s: 0.55, r: 0.03, cutoff: 40, base: 4000 }), triBass: synth({ osc: 'tri', a: 0.002, d: 0.2, s: 0.9, r: 0.03, cutoff: 20, base: 2000 }),
  bell: fm({ ratio: 3.5, index: 1.3, decay: 0.7, d: 3, r: 1.4, second: [2.76, 0.16, 0.6] }), musicBox: fm({ ratio: 4, index: 0.5, decay: 0.12, d: 1.8, r: 1, second: [3, 0.12, 0.25] }), marimba: fm({ ratio: 4, index: 0.55, decay: 0.05, d: 0.7, r: 0.4, second: [3.93, 0.16, 0.06] }), kalimba: fm({ ratio: 5.4, index: 0.45, decay: 0.05, d: 1.4, r: 0.8, second: [6.3, 0.07, 0.05] }), glock: fm({ ratio: 2.76, index: 0.4, decay: 0.3, d: 1.7, r: 1, second: [5.4, 0.12, 0.1] }),
  dizi: flute({ breath: 0.3, bright: 0.95, buzz: 0.5, vib: 0.007 }), xiao: flute({ breath: 0.5, bright: 0.3, vib: 0.008 }), flute: flute({ breath: 0.28, bright: 0.45 }), whistle: flute({ breath: 0.1, bright: 0.05, vib: 0.006 }), erhu, choir,
  suona: synth({ osc: 'square', pulse: 0.2, voices: 2, detune: 8, a: 0.02, d: 0.2, s: 0.9, r: 0.06, cutoff: 9, base: 2200, q: 1.6, vib: 0.009, vibRate: 6, glide: 0.025 }),
} satisfies Record<string, Instrument>;
export type InstrumentName = keyof typeof instruments;
