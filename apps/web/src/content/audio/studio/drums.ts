import { SR, Svf, TAU, bandpass, highpass, lowpass, rng, saturate, type Buf } from './dsp.ts';

const make = (seconds: number, fn: (t: number, i: number) => number): Buf => { const b = new Float32Array(Math.ceil(seconds * SR)); for (let i = 0; i < b.length; i++) b[i] = fn(i / SR, i); return b; };
const noise = (seconds: number, seed: number, env: (t: number) => number): Buf => { const r = rng(seed); return make(seconds, (t) => (r() * 2 - 1) * env(t)); };
const sum = (...parts: [Buf, number][]): Buf => { const b = new Float32Array(Math.max(...parts.map(([p]) => p.length))); for (const [p, g] of parts) for (let i = 0; i < p.length; i++) b[i]! += p[i]! * g; return b; };
/** 音高下滑的正弦鼓身 */
const thump = (seconds: number, from: number, to: number, sweep: number, decay: number, start = 0): Buf => { let ph = start; return make(seconds, (t) => { ph += (to + (from - to) * Math.exp(-t / sweep)) / SR; return Math.sin(TAU * ph) * Math.exp(-t / decay) * Math.min(1, t / 0.0008); }); };
const shaped = (b: Buf, fn: (b: Buf) => void): Buf => { fn(b); return b; };
/** 金属声：六个不成比例的方波经高通 */
const metal = (seconds: number, base: number, decay: number, cut: number, seed: number): Buf => { const f = [1, 1.483, 1.932, 2.546, 2.63, 3.897].map((r) => base * r), n = rng(seed); return shaped(make(seconds, (t) => (f.reduce((s, x) => s + ((t * x) % 1 < 0.5 ? 1 : -1), 0) * 0.13 + (n() * 2 - 1) * 0.5) * Math.exp(-t / decay)), (b) => { highpass(b, cut); highpass(b, cut * 0.8); lowpass(b, 12500); }); };
const clapEnv = (t: number) => { let e = 0; for (const o of [0, 0.011, 0.023]) if (t >= o) e = Math.max(e, Math.exp(-(t - o) / 0.006)); return t > 0.03 ? Math.max(e, Math.exp(-(t - 0.03) / 0.07) * 0.8) : e; };

const table: Record<string, () => Buf> = {
  kick: () => sum([thump(0.4, 170, 52, 0.028, 0.13), 1], [shaped(noise(0.02, 1, (t) => Math.exp(-t / 0.003)), (b) => lowpass(b, 4500)), 0.35]),
  kickHouse: () => shaped(sum([thump(0.42, 240, 49, 0.03, 0.15), 1.05], [shaped(noise(0.015, 2, (t) => Math.exp(-t / 0.002)), (b) => highpass(b, 1500)), 0.25]), (b) => saturate(b, 1.6)),
  kick808: () => shaped(thump(0.75, 140, 44, 0.04, 0.26), (b) => saturate(b, 1.8)),
  kickSoft: () => shaped(sum([thump(0.32, 120, 55, 0.025, 0.1), 1], [noise(0.01, 3, (t) => Math.exp(-t / 0.002)), 0.08]), (b) => lowpass(b, 2600)),
  taiko: () => shaped(sum([thump(1.3, 115, 58, 0.05, 0.34), 1], [thump(0.6, 190, 122, 0.03, 0.12), 0.35], [shaped(noise(0.25, 4, (t) => Math.exp(-t / 0.035)), (b) => lowpass(b, 900)), 1.1]), (b) => saturate(b, 1.7)),
  snare: () => sum([thump(0.2, 260, 185, 0.012, 0.055), 0.6], [shaped(noise(0.32, 5, (t) => Math.exp(-t / 0.075)), (b) => highpass(b, 1300)), 0.75]),
  snareBig: () => sum([thump(0.3, 280, 170, 0.015, 0.08), 0.7], [shaped(noise(0.55, 6, (t) => Math.exp(-t / 0.13)), (b) => highpass(b, 900)), 0.8]),
  snareLofi: () => shaped(sum([thump(0.2, 230, 170, 0.012, 0.06), 0.7], [noise(0.22, 7, (t) => Math.exp(-t / 0.05)), 0.6]), (b) => { lowpass(b, 4200); saturate(b, 1.5); }),
  brush: () => shaped(noise(0.28, 8, (t) => Math.min(1, t / 0.02) * Math.exp(-t / 0.08)), (b) => { highpass(b, 2200); lowpass(b, 8000); }),
  clap: () => shaped(noise(0.4, 9, clapEnv), (b) => { bandpass(b, 1500, 0.8); highpass(b, 700); for (let i = 0; i < b.length; i++) b[i]! *= 2.2; }),
  snap: () => shaped(noise(0.16, 10, (t) => Math.exp(-t / 0.012) + (t > 0.012 ? Math.exp(-(t - 0.012) / 0.02) * 0.7 : 0)), (b) => { bandpass(b, 2300, 2); for (let i = 0; i < b.length; i++) b[i]! *= 3; }),
  rim: () => sum([thump(0.08, 1750, 1650, 0.01, 0.012), 0.6], [thump(0.08, 520, 480, 0.01, 0.018), 0.5]),
  hat: () => metal(0.07, 410, 0.016, 7500, 11), hatOpen: () => metal(0.4, 410, 0.11, 7000, 12), ride: () => sum([metal(0.9, 320, 0.28, 5200, 13), 0.6], [thump(0.5, 3100, 3100, 1, 0.12), 0.12]),
  // 镲片：起音有铜片的敲击感，中频铺满，高频比中频衰减得快
  crash: () => { const r = rng(14), wash = new Svf(), bars = [417, 683, 911, 1289, 1733, 2311, 2897, 3517, 4211].map((f) => ({ f, at: r(), d: 0.5 + r() * 0.5 })); const body = make(2.4, (t, i) => { if ((i & 15) === 0) wash.set(3400 + 4200 * Math.exp(-t / 0.35), 0.5); wash.run(r() * 2 - 1); return (wash.band * 0.9 + bars.reduce((x, b) => x + Math.sin(TAU * (b.f * t + b.at) + 1.4 * Math.sin(TAU * b.f * 0.713 * t)) * Math.exp(-t / b.d), 0) * 0.07) * Math.exp(-t / 0.62) * Math.min(1, t / 0.0015); }); return shaped(sum([body, 0.8], [metal(2.4, 290, 0.3, 4200, 14), 0.55]), (b) => highpass(b, 380)); }, gong: () => { const f = [1, 1.52, 1.98, 2.47, 3.2, 4.1, 5.3].map((r) => 98 * r); return make(4, (t) => f.reduce((s, x, i) => s + Math.sin(TAU * x * t + 1.6 * Math.sin(TAU * x * 0.503 * t) * Math.min(1, t * 3)) * Math.exp(-t / (1.7 / (1 + i * 0.3))), 0) * 0.24 * Math.min(1, t / 0.006)); },
  smallGong: () => { return make(0.8, (t) => { const f = 620 + 160 * (1 - Math.exp(-t / 0.12)); return (Math.sin(TAU * f * t) + 0.5 * Math.sin(TAU * f * 2.71 * t) + 0.3 * Math.sin(TAU * f * 4.2 * t)) * Math.exp(-t / 0.18) * 0.55; }); },
  cymbalCn: () => metal(0.45, 520, 0.1, 3000, 15), block: () => sum([thump(0.12, 1000, 930, 0.01, 0.026), 0.9], [thump(0.12, 2400, 2300, 0.01, 0.01), 0.3]), blockLow: () => thump(0.14, 700, 640, 0.01, 0.034),
  shaker: () => shaped(noise(0.1, 16, (t) => Math.min(1, t / 0.018) * Math.exp(-Math.max(0, t - 0.018) / 0.018)), (b) => { highpass(b, 5200); }), tamb: () => sum([metal(0.2, 640, 0.045, 7200, 17), 0.9], [noise(0.05, 18, (t) => Math.exp(-t / 0.01)), 0.06]),
  tomHi: () => thump(0.35, 260, 165, 0.03, 0.11), tomLow: () => thump(0.45, 165, 92, 0.035, 0.15), conga: () => sum([thump(0.25, 330, 262, 0.012, 0.075), 0.9], [shaped(noise(0.03, 19, (t) => Math.exp(-t / 0.005)), (b) => bandpass(b, 1800, 1)), 0.5]), congaLow: () => sum([thump(0.32, 215, 176, 0.015, 0.1), 0.9], [shaped(noise(0.03, 20, (t) => Math.exp(-t / 0.005)), (b) => bandpass(b, 1200, 1)), 0.4]),
  sleigh: () => { const n = rng(21), f = [4300, 5200, 6700, 8100]; return make(0.28, (t) => f.reduce((s, x) => s + Math.sin(TAU * x * t), 0) * 0.13 * Math.exp(-t / 0.055) * (0.6 + 0.4 * n())); },
  nesKick: () => thump(0.12, 420, 60, 0.02, 0.05), nesSnare: () => { let v = 0; const r = rng(22); return make(0.16, (t, i) => { if (i % 5 === 0) v = r() * 2 - 1; return v * Math.exp(-t / 0.04) * 0.7; }); }, nesHat: () => { let v = 0; const r = rng(23); return shaped(make(0.04, (t, i) => { if (i % 2 === 0) v = r() * 2 - 1; return v * Math.exp(-t / 0.01) * 0.5; }), (b) => highpass(b, 5000)); },
  riser: () => { const r = rng(24), f = new Svf(); return make(2, (t, i) => { if ((i & 15) === 0) f.set(300 * 2 ** (t * 2.4), 1.6); f.run(r() * 2 - 1); return f.band * (t / 2) ** 2 * 0.8; }); },
  tick: () => shaped(noise(0.02, 25, (t) => Math.exp(-t / 0.002)), (b) => highpass(b, 3000)),
};
const cache = new Map<string, Buf>();
export type DrumName = string;
export function drum(name: DrumName): Buf {
  let b = cache.get(name);
  if (!b) { const f = table[name]; if (!f) throw new Error(`没有鼓声 ${name}`); b = f(); cache.set(name, b); }
  return b;
}
/** 机器鼓每一下都应相同；真鼓每一下的力度与落点都不同 */
const MACHINE = /^(kickHouse|kick808|nes|clap|crash|riser)/;
const struck = new Map<string, Buf>();
/** 一次敲击：真鼓按力度改变亮度，并在四个略有差别的采样间轮换，连续敲击不会像同一个录音重复播放 */
export function strike(name: DrumName, velocity: number, take: number): Buf {
  if (MACHINE.test(name)) return drum(name);
  const layer = velocity > 0.8 ? 3 : velocity > 0.6 ? 2 : velocity > 0.4 ? 1 : 0, key = `${name}|${layer}|${take % 4}`;
  let b = struck.get(key);
  if (!b) {
    const src = drum(name), rate = 1 + ((take % 4) - 1.5) * 0.007, n = Math.floor((src.length - 2) / rate), dark = new Svf(); b = new Float32Array(n);
    dark.set([3200, 5200, 8500, 16000][layer]! * (1 + (take % 2) * 0.12), 0.6);
    for (let i = 0; i < n; i++) { const x = i * rate, k = Math.floor(x), y = src[k]! + (src[k + 1]! - src[k]!) * (x - k); dark.run(y); b[i] = layer === 3 ? y : dark.low * 0.8 + y * 0.2; }
    struck.set(key, b);
  }
  return b;
}
export { make, noise, shaped, sum, thump, metal };
