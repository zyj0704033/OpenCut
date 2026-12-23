import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectBeats, pickBeats } from '@/ai/lib/beats.ts';
import { Fft } from '@/ai/lib/fft.ts';
import { measureLook, pickReference, solveLook, type Look } from '@/ai/lib/look.ts';
import { featureDistance, findCuts, frameFeature } from '@/ai/lib/scenes.ts';
import { findSilences, mergeSpans, packSpeech, speechSpans } from '@/ai/lib/spans.ts';
import { simplify, smooth, steady } from '@/ai/lib/tracks.ts';

/** 可重复的噪声 */
const noise = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 31 - 1; };
function readWav(path: string): { samples: Float32Array; rate: number } {
  const b = readFileSync(path), rate = b.readUInt32LE(24), channels = b.readUInt16LE(22), at = b.indexOf('data') + 8, n = Math.floor((b.length - at) / 2 / channels);
  return { rate, samples: Float32Array.from({ length: n }, (_, i) => b.readInt16LE(at + i * 2 * channels) / 32768) };
}
/** 每拍一次鼓点加底噪，小节首拍加低音 */
function drums(bpm: number, seconds: number, offset: number, rate = 22050): Float32Array {
  const out = new Float32Array(rate * seconds), r = noise(7), beat = 60 / bpm;
  for (let i = 0; i < out.length; i++) {
    const t = i / rate - offset, k = Math.floor(t / beat), u = t - k * beat;
    out[i] = r() * 0.01 + 0.05 * Math.sin(2 * Math.PI * 330 * (i / rate));
    if (t >= 0) out[i]! += 0.4 * Math.exp(-40 * u) * r() + (k % 4 === 0 ? 0.6 * Math.exp(-12 * u) * Math.sin(2 * Math.PI * 60 * u) : 0);
  }
  return out;
}

describe('节拍', () => {
  it('FFT 能量集中在对应频点', () => {
    const f = new Fft(256), re = Float32Array.from({ length: 256 }, (_, i) => Math.cos((2 * Math.PI * 20 * i) / 256)), im = new Float32Array(256);
    f.transform(re, im);
    const power = Array.from(re, (v, i) => Math.hypot(v, im[i]!)).slice(0, 128);
    expect(power.indexOf(Math.max(...power))).toBe(20);
    expect(power[20]).toBeCloseTo(128, 1);
  });
  it.each([[90, 0.3], [128, 0.12], [150, 0]])('%i BPM，误差在 25 毫秒内，找对重拍', (bpm, offset) => {
    const r = detectBeats(drums(bpm, 20, offset), 22050);
    expect(Math.abs(r.bpm - bpm)).toBeLessThan(1.5);
    const beat = 60000 / bpm, errors = r.beatsMs.map((t) => { const u = (t - offset * 1000) / beat; return Math.abs(u - Math.round(u)) * beat; });
    expect(errors.sort((a, b) => a - b)[Math.floor(errors.length * 0.95)]).toBeLessThan(25);
    expect(Math.abs(Math.round((r.beatsMs[r.downbeat]! - offset * 1000) / beat)) % 4).toBe(0);
    expect(pickBeats(r, 'bar').length * 4).toBeGreaterThan(r.beatsMs.length - 5);
    expect(pickBeats(r, 'double')).toHaveLength(r.beatsMs.length * 2 - 1);
  });
  it('噪声没有明显节拍', () => {
    const r = noise(3);
    expect(detectBeats(Float32Array.from({ length: 22050 * 10 }, () => r() * 0.2), 22050).confidence).toBeLessThan(0.08);
    expect(detectBeats(new Float32Array(100), 22050).beatsMs).toEqual([]);
  });
  const file = join(import.meta.dirname, '../../../../tests/fixtures/media/beat-120bpm.wav');
  it.skipIf(!existsSync(file))('测试素材为 120 BPM', () => { const { samples, rate } = readWav(file); expect(Math.abs(detectBeats(samples, rate).bpm - 120)).toBeLessThan(1); });
});

describe('声音区间', () => {
  const rate = 16000, r = noise(5), tone = (from: number, to: number, floor: number) => Float32Array.from({ length: rate * 8 }, (_, i) => { const t = i / rate; return r() * floor + ((t < 1.5 || (t > from && t < to)) ? 0.3 * Math.sin(2 * Math.PI * 200 * t) : 0); });
  it.each([0.001, 0.02])('底噪 %d 时都能找出静音并留余量', (floor) => {
    const s = findSilences(tone(3, 6, floor), rate);
    expect(s).toHaveLength(2);
    expect(Math.abs(s[0]!.startMs - 1620)).toBeLessThanOrEqual(40);
    expect(Math.abs(s[0]!.endMs - 2880)).toBeLessThanOrEqual(40);
    expect(s[1]!.endMs).toBe(8000);
  });
  it('持续有声或全程无声', () => {
    expect(findSilences(Float32Array.from({ length: rate * 3 }, (_, i) => 0.2 * Math.sin(i / 5)), rate)).toEqual([]);
    expect(findSilences(new Float32Array(rate * 2), rate)).toEqual([{ startMs: 0, endMs: 2000 }]);
  });
  it('说话概率转区间，忽略短促的跳动', () => {
    const p = Array.from({ length: 100 }, (_, i) => (i >= 20 && i < 50 && i !== 35 ? 0.9 : i === 70 ? 0.9 : 0.05));
    expect(speechSpans(p, 32, 3200, { padMs: 0 })).toEqual([{ startMs: 640, endMs: 1600 }]);
  });
  it('装箱不超过上限，长停顿处分开', () => {
    const out = packSpeech([{ startMs: 0, endMs: 9000 }, { startMs: 9500, endMs: 20000 }, { startMs: 30000, endMs: 95000 }], 28000, (_, to) => to);
    expect(out[0]).toEqual({ startMs: 0, endMs: 20000 });
    expect(Math.max(...out.map((s) => s.endMs - s.startMs))).toBeLessThanOrEqual(28000);
    expect(out.at(-1)!.endMs).toBe(95000);
    expect(mergeSpans([{ startMs: 5, endMs: 9 }, { startMs: 0, endMs: 5 }])).toEqual([{ startMs: 0, endMs: 9 }]);
  });
});

describe('画面', () => {
  const picture = (seed: number, shift = 0, light = 0) => { const px = new Uint8ClampedArray(64 * 36 * 4); for (let y = 0; y < 36; y++) for (let x = 0; x < 64; x++) { const i = (y * 64 + x) * 4, v = (Math.sin((x + shift) / 7 + seed * 3) + Math.cos(y / 5 + seed)) * 50; px[i] = 90 + v + seed * 40 + light; px[i + 1] = 100 + v * (seed % 2 ? 1 : -1) + light; px[i + 2] = 120 - seed * 30 + light; px[i + 3] = 255; } return px; };
  const track = (list: [number, number?, number?][]) => list.map(([s, d, l], i) => frameFeature(i * 100, picture(s, d, l), 64, 36));
  it('找出切换，不把运镜、渐亮和闪光当成切换', () => {
    const shots = track([...Array.from({ length: 10 }, (_, i): [number, number] => [0, i * 2]), ...Array.from({ length: 10 }, (_, i): [number, number, number] => [2, 0, i * 3])]);
    expect(findCuts(shots).map((c) => c.index)).toEqual([10]);
    expect(findCuts(track([[0], [0], [0], [0], [0, 0, 140], [0], [0], [0], [0]]))).toEqual([]);
    expect(featureDistance(shots[0]!, shots[0]!)).toBe(0);
  });
  it('调色朝合理范围收敛，正常画面基本不动', async () => {
    const camera = (scene: Look) => async (v: Partial<Record<string, number>>): Promise<Look> => ({
      ...scene, mid: scene.mid + (v.exposure ?? 0) * 0.004, black: scene.black - (v.contrast ?? 0) * 0.001 + (v.shadows ?? 0) * 0.0005, white: scene.white + (v.exposure ?? 0) * 0.002 + (v.contrast ?? 0) * 0.002 + (v.highlights ?? 0) * 0.001,
      warmth: scene.warmth + (v.temperature ?? 0) * 0.004, tint: scene.tint + (v.tint ?? 0) * 0.002, saturation: scene.saturation + (v.vibrance ?? 0) * 0.003,
    });
    const dark = await solveLook(camera({ black: 0.03, mid: 0.15, white: 0.5, warmth: 0.25, tint: 0, saturation: 0.3 }), 1);
    expect(dark.exposure).toBeGreaterThan(30);
    expect(dark.temperature).toBeLessThan(-30);
    const fine = await solveLook(camera({ black: 0.05, mid: 0.45, white: 0.92, warmth: 0.02, tint: 0, saturation: 0.35 }), 1);
    expect(Object.values(fine).every((v) => v === 0)).toBe(true);
  });
  it('按像素真实求解：偏暖的灰阶往冷调，不会靠把像素推离灰色来「改善」', async () => {
    const base = Array.from({ length: 200 }, (_, i) => 30 + i * 0.5).map((v) => [v * 1.1, v, v * 0.87]);
    const render = (v: Partial<Record<string, number>>) => { const px = new Uint8ClampedArray(base.length * 4), e = 2 ** ((v.exposure ?? 0) / 50), t = (v.temperature ?? 0) / 300, m = (v.tint ?? 0) / 300; base.forEach(([r, g, b], i) => px.set([r! * e * (1 + t + m), g! * e * (1 - m), b! * e * (1 - t + m), 255], i * 4)); return px; };
    const reference = pickReference([render({})]), values = await solveLook(async (v) => measureLook([render(v)], reference), 1);
    expect(values.temperature).toBeLessThan(-10);
    expect(values.exposure).toBeGreaterThan(5);
    expect(Math.abs(values.tint!)).toBeLessThan(15);
  });
  it('没有灰色参照的暖色场景不当作偏色，极端偏色仍会处理', () => {
    const fill = (...c: number[]) => { const px = new Uint8ClampedArray(400); for (let i = 0; i < 400; i += 4) px.set([...c, 255], i); return measureLook([px]); };
    expect(fill(170, 150, 100).warmth).toBe(0);
    expect(fill(200, 110, 20).warmth).toBeGreaterThan(0.5);
    expect(fill(150, 140, 125).warmth).toBeGreaterThan(0.1);
  });
  it('统计亮度与偏色', () => {
    const px = new Uint8ClampedArray(400); for (let i = 0; i < 400; i += 4) px.set([150, 130, 115, 255], i);
    const l = measureLook([px]);
    expect(l.mid).toBeCloseTo(0.52, 1); expect(l.warmth).toBeCloseTo(35 / 130, 2);
  });
  it('轨迹：小幅晃动不动镜头，化简后误差受控', () => {
    const jitter = Array.from({ length: 50 }, (_, i) => ({ timeMs: i * 100, value: Math.sin(i) * 0.03 }));
    expect(simplify(steady(jitter, 0.05), 0.01)).toHaveLength(2);
    const move = smooth(Array.from({ length: 60 }, (_, i) => ({ timeMs: i * 100, value: i < 30 ? 0 : 0.4 })), 400), few = simplify(move, 0.01);
    expect(few.length).toBeLessThan(14);
    for (const p of move) { const k = few.findIndex((f) => f.timeMs >= p.timeMs), a = few[Math.max(0, k - 1)]!, b = few[k]!; const v = b.timeMs === a.timeMs ? b.value : a.value + ((b.value - a.value) * (p.timeMs - a.timeMs)) / (b.timeMs - a.timeMs); expect(Math.abs(v - p.value)).toBeLessThanOrEqual(0.0101); }
  });
});
