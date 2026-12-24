/// <reference types="node" />
import { execFileSync, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { catalog, call, createDraft, DraftEditor, type Asset, type RawCall } from '@opencut/core';
import { describe, expect, test, vi } from 'vitest';
import { RATE, stereo, type Stereo } from '@/engine/media/audio/constants.ts';
import { voiceEffects } from '@/engine/media/audio/effects.ts';
import { Limiter } from '@/engine/media/audio/limiter.ts';
import { EnergyMeter, integratedLoudness, normalizeGain } from '@/engine/media/audio/loudness.ts';
import { Mixer } from '@/engine/media/audio/mixer.ts';
import { Mp3Encoder, mp3FrameBytes } from '@/engine/media/audio/mp3.ts';
import { BufferSound } from '@/engine/media/audio/pcm.ts';
import { resample } from '@/engine/media/audio/resample.ts';
import { ReversedSound, StretchStage } from '@/engine/media/audio/stretch.ts';

vi.setConfig({ testTimeout: 60_000 });
const ffmpeg = createRequire(import.meta.url)('ffmpeg-static') as string;
const tone = (hz: number, seconds: number, amplitude = 0.5, rate = RATE) => Float32Array.from({ length: seconds * rate }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / rate));
/** 每整秒开头 0.1 秒的提示音，与测试视频一致 */
const beeps = (seconds: number) => Float32Array.from({ length: seconds * RATE }, (_, i) => (i % RATE < RATE / 10 ? 0.5 * Math.sin((2 * Math.PI * 1000 * i) / RATE) : 0));
const rms = (x: Float32Array, from = 0, to = x.length) => { let s = 0; for (let i = from; i < to; i++) s += x[i]! ** 2; return Math.sqrt(s / (to - from)); };
/** 由过零次数估计频率 */
const pitchOf = (x: Float32Array, from: number, to: number) => { let n = 0; for (let i = from + 1; i < to; i++) if (x[i - 1]! < 0 && x[i]! >= 0) n++; return (n * RATE) / (to - from); };
const onset = (x: Float32Array, from: number, level = 0.1) => { for (let i = Math.max(0, Math.round(from)); i < x.length; i++) if (Math.abs(x[i]!) > level) return i; return -1; };
async function all(stage: { pull(n: number): Promise<Stereo> }, n: number, block = 4800): Promise<Stereo> {
  const out = stereo(n);
  for (let at = 0; at < n; at += block) (await stage.pull(Math.min(block, n - at))).forEach((x, c) => out[c as 0 | 1].set(x, at));
  return out;
}

describe('采样率转换', () => {
  test('44.1k 正弦转 48k 频率与幅度不变，8k 转换无混叠', () => {
    const [x] = resample([tone(1000, 1, 0.5, 44100)], 44100, RATE);
    const ideal = tone(1000, 1);
    let worst = 0;
    for (let i = 100; i < RATE - 100; i++) worst = Math.max(worst, Math.abs(x![i]! - ideal[i]!));
    expect(worst).toBeLessThan(0.002);
    const [low] = resample([tone(7000, 1)], RATE, 8000);
    expect(rms(low!, 100, 7900)).toBeLessThan(0.002);
  });
});

describe('变速与变调', () => {
  test.each([[0.5, 1], [2, 1], [1.37, 1], [1, 2 ** (5 / 12)], [2, 2 ** (-7 / 12)], [0.25, 1]])('速度 %f、音高倍数 %f：频率符合、幅度稳定', async (rate, pitch) => {
    const sound = new BufferSound([tone(440, 8)], RATE), n = Math.min(RATE * 3, (8 * RATE) / rate - 9600);
    const [out] = await all(new StretchStage(sound, (t) => t * rate, 0, pitch), n);
    expect(pitchOf(out, 4800, n - 4800) / (440 * pitch)).toBeCloseTo(1, 2);
    for (let i = 4800; i + 4800 < n; i += 4800) expect(Math.abs(rms(out, i, i + 4800) - 0.3535)).toBeLessThan(0.03);
  });
  test.each([0.5, 0.8, 1.5, 2, 3])('速度 %f：提示音位置误差小于半帧（16ms），且不随时间累积', async (rate) => {
    const [out] = await all(new StretchStage(new BufferSound([beeps(12)], RATE), (t) => t * rate, 0), Math.floor((11.5 * RATE) / rate));
    for (let k = 1; k <= 11; k++) { const expected = (k * RATE) / rate; expect(Math.abs(onset(out, expected - 1500, 0.15) - expected), `第 ${k} 声`).toBeLessThan(16 * 48); }
  });
  test('速度恒为 1 时逐位等于原声；从中途起播与从头播放一致', async () => {
    const x = tone(330, 3), sound = new BufferSound([x], RATE);
    const [whole] = await all(new StretchStage(sound, (t) => t + 1000, 0), 48000);
    for (let i = 0; i < 48000; i += 7) expect(Math.abs(whole[i]! - x[i + 1000]!)).toBeLessThan(1e-6);
    const [part] = await all(new StretchStage(sound, (t) => t + 1000, 20000), 9600);
    for (let i = 0; i < 9600; i += 7) expect(Math.abs(part[i]! - whole[20000 + i]!)).toBeLessThan(1e-6);
  });
  test('倒放读取顺序正确', () => {
    const x = Float32Array.from({ length: 100 }, (_, i) => i), out = stereo(5);
    new ReversedSound(new BufferSound([x], RATE)).read(-50, 5, out, 0);
    expect([...out[0]]).toEqual([49, 48, 47, 46, 45]);
  });
});

describe('限幅与响度', () => {
  test('未超限时逐位透明，只延后固定采样数', () => {
    const l = new Limiter(), x = tone(440, 1), y = l.process([x, x.slice()]);
    for (let i = 0; i < 48000 - Limiter.LATENCY; i += 11) expect(y[0][i + Limiter.LATENCY]).toBe(x[i]);
  });
  test('过载时不削波，恢复后回到原幅度', () => {
    const l = new Limiter(), x = tone(440, 4, 0.5);
    for (let i = 48000; i < 72000; i++) x[i]! *= 5;
    const y = stereo(x.length);
    for (let at = 0; at < x.length; at += 1000) l.process([x.slice(at, at + 1000), x.slice(at, at + 1000)]).forEach((b, c) => y[c as 0 | 1].set(b, at));
    expect(y[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0)).toBeLessThanOrEqual(0.9851);
    expect(rms(y[0], 60000, 70000)).toBeGreaterThan(0.6);
    expect(rms(y[0], 150000, 190000)).toBeCloseTo(0.3535, 2);
  });
  test('997Hz 满幅正弦的响度为 -3 LUFS（单声道）', () => {
    const m = new EnergyMeter();
    m.push([tone(997, 5, 1), new Float32Array(5 * RATE)]);
    expect(integratedLoudness(m.energies)).toBeCloseTo(-3.01, 1);
    expect(normalizeGain(m.energies, 0, 5000)).toBeCloseTo(10 ** (-12.99 / 20), 2);
    expect(integratedLoudness(new Float32Array(50))).toBeNull();
  });
});

test('变声目录与实现一一对应；所有效果输出有限、不失控、可重复', () => {
  const ids = catalog.list('voiceEffect').map((r) => r.id);
  expect(ids.sort()).toEqual(Object.keys(voiceEffects).sort());
  for (const id of ids) {
    const run = (intensity: number) => {
      const p = voiceEffects[id]!.create?.({ intensity }), out = stereo(RATE), x = beeps(1);
      for (let at = 0; at < out[0].length; at += 4800) { const b: Stereo = [x.slice(at, at + 4800), x.slice(at, at + 4800)]; p?.(b); b.forEach((v, c) => out[c as 0 | 1].set(v, at)); }
      return out;
    };
    for (const k of [0, 0.7, 1]) { const peak = run(k)[0].reduce((m, v) => Math.max(m, Math.abs(v)), 0); expect(peak, `${id} 强度 ${k}`).toBeLessThan(2.5); expect(peak, id).toBeGreaterThan(0.05); }
    expect(run(0.7)[1]).toEqual(run(0.7)[1]);
  }
});

describe('混音', () => {
  const editor = (...calls: RawCall[]) => {
    const e = new DraftEditor(createDraft({ id: 'draft_test' }));
    const asset: Omit<Asset, 'id'> = { type: 'audio', name: 'a.wav', source: { kind: 'file', key: 'a' }, mimeType: '', sizeBytes: 1, durationMs: 10000, width: 0, height: 0, fps: 0, hasAudio: true, codec: '', folder: '', addedAtMs: 0 };
    const r = e.run([call('add_asset', asset), ...calls]);
    if (!r.ok) throw new Error(JSON.stringify(r.error));
    return { e, id: (r.results[0] as { assetId: string }).assetId };
  };
  const mix = async (e: DraftEditor, x: Float32Array<ArrayBuffer>, fromMs: number, ms: number) => all(new Mixer(e.draft, 'root', fromMs, { sound: async () => new BufferSound([x], RATE), energies: async () => null }), ms * 48);
  const add = (e: DraftEditor, params: object) => { const r = e.run([{ name: 'add_clip', params: params as never }]); if (!r.ok) throw new Error(JSON.stringify(r.error)); return (r.results[0] as { clipId: string }).clipId; };
  const must = (e: DraftEditor, name: string, params: object) => { const r = e.run([{ name, params } as RawCall]); if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.results[0] as Record<string, never>; };

  test('原速片段逐位等于素材；分割后不产生任何差异', async () => {
    const { e, id } = editor(), x = tone(431, 10);
    const clip = add(e, { assetId: id, atMs: 0 });
    const before = await mix(e, x, 0, 3000);
    for (let i = 0; i < before[0].length; i += 13) expect(before[0][i]).toBe(x[i]);
    must(e, 'split_clips', { clipIds: [clip], atMs: 1500 });
    const after = await mix(e, x, 0, 3000);
    for (let i = 0; i < before[0].length; i++) if (Math.abs(after[0][i]! - before[0][i]!) > 1e-6) throw new Error(`采样 ${i} 不同`);
  });
  test('从中间开始混音与从头混音的对应部分相同', async () => {
    const { e, id } = editor(), x = beeps(10);
    const clip = add(e, { assetId: id, atMs: 0 });
    must(e, 'set_properties', { clipIds: [clip], properties: { 'audio.fadeInMs': 2000, 'audio.volume': 0.8 } });
    const whole = await mix(e, x, 0, 4000), part = await mix(e, x, 1000, 1000);
    for (let i = 0; i < part[0].length; i += 5) expect(Math.abs(part[0][i]! - whole[0][48000 + i]!)).toBeLessThan(1e-6);
    // 淡入 2 秒，1 秒处为一半
    expect(rms(part[0], 0, 480) / rms(x, 48000, 48480)).toBeCloseTo(0.4, 2);
  });
});

describe('余音与转场', () => {
  /** 一段声音放在时间线上，音源为 x */
  const setup = (x: Float32Array<ArrayBuffer>, type: 'audio' | 'video' = 'audio') => {
    const e = new DraftEditor(createDraft({ id: 'draft_test' })), must = (name: string, params: object) => { const r = e.run([{ name, params } as RawCall]); if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.results[0] as Record<string, never>; };
    const { assetId } = must('add_asset', { type, name: 'a', source: { kind: 'file', key: 'a' }, mimeType: '', sizeBytes: 1, durationMs: Math.round((x.length / RATE) * 1000), width: type === 'video' ? 640 : 0, height: type === 'video' ? 360 : 0, fps: type === 'video' ? 30 : 0, hasAudio: true, codec: '', folder: '', addedAtMs: 0 });
    const mix = (fromMs: number, ms: number) => all(new Mixer(e.draft, 'root', fromMs, { sound: async () => new BufferSound([x], RATE), energies: async () => null }), ms * 48);
    return { e, must, assetId: assetId as unknown as string, mix };
  };
  const effect = (clipId: string, resourceId: string, params: object = {}) => ({ clipIds: [clipId], resourceId, params });
  const setEffect = (s: ReturnType<typeof setup>, clipId: string, resourceId: string, params: object = {}) => s.must('set_voice_effect', effect(clipId, resourceId, params));

  test.each(['voice_echo', 'voice_valley', 'voice_hall', 'voice_bathroom', 'voice_ktv'])('%s 的余音在片段结束后自然衰减，不戛然而止', async (id) => {
    const s = setup(tone(500, 6, 0.4)), clip = s.must('add_clip', { assetId: s.assetId, atMs: 0, sourceStartMs: 1000, durationMs: 1000 }).clipId as unknown as string;
    const dry = await s.mix(0, 9500);
    expect(rms(dry[0], 49000, 60000)).toBe(0);
    setEffect(s, clip, id, { intensity: 0.8 });
    const [wet] = await s.mix(0, 9500), level = (ms: number, span = 150) => rms(wet, ms * 48, (ms + span) * 48);
    expect(level(1010)).toBeGreaterThan(level(700) * 0.02);
    // 逐秒减弱，最终归零
    expect(level(1000, 1000)).toBeGreaterThan(level(2500, 1000) * 1.5);
    expect(level(9200)).toBe(0);
    // 结束处及余音中没有跳变
    let jump = 0;
    for (let i = 900 * 48; i < 9000 * 48; i++) jump = Math.max(jump, Math.abs(wet[i - 1]! - 2 * wet[i]! + wet[i + 1]!));
    expect(jump).toBeLessThan(0.02);
  });
  test('带混响的片段分割后与分割前一致；结尾淡出则没有余音；从余音中途开始播放与从头一致', async () => {
    const x = tone(330, 8, 0.4), s = setup(x), clip = s.must('add_clip', { assetId: s.assetId, atMs: 0, sourceStartMs: 1000, durationMs: 3000 }).clipId as unknown as string;
    setEffect(s, clip, 'voice_hall', { intensity: 0.8, size: 0.5 });
    const whole = await s.mix(0, 6000), later = await s.mix(3400, 800), worst = (a: Float32Array, b: Float32Array, at: number) => a.reduce((m, v, i) => Math.max(m, Math.abs(v - b[at + i]!)), 0);
    expect(rms(whole[0], 3400 * 48, 3500 * 48)).toBeGreaterThan(0.005);
    expect(worst(later[0], whole[0], 3400 * 48)).toBeLessThan(0.002);
    s.must('split_clips', { clipIds: [clip], atMs: 1500 });
    const split = await s.mix(0, 6000);
    expect(worst(split[0], whole[0], 0)).toBeLessThan(0.002);
    const last = s.e.draft.tracks.flatMap((t) => t.clips).at(-1)!.id;
    s.must('set_properties', { clipIds: [last], properties: { 'audio.fadeOutMs': 500 } });
    expect(rms((await s.mix(3000, 500))[0], 200)).toBe(0);
  });

  const transition = (x: Float32Array<ArrayBuffer>, starts: [number, number], audioCrossfade = true) => {
    const s = setup(x, 'video'), [a] = starts.map((sourceStartMs) => s.must('add_clip', { assetId: s.assetId, trackId: 'main', sourceStartMs, durationMs: 2000 }).clipId as unknown as string);
    s.must('add_transition', { clipIds: [a!], resourceId: 'transition_dissolve', durationMs: 1000, audioCrossfade });
    return s;
  };
  test('转场时两段原声等响度交叉淡化：总功率平稳、没有爆音，关闭后为直切', async () => {
    // 前 6 秒 400Hz，之后 1000Hz，取自同一素材
    const x = Float32Array.from({ length: 12 * RATE }, (_, i) => 0.4 * Math.sin((2 * Math.PI * (i < 6 * RATE ? 400 : 1000) * i) / RATE));
    const [on] = await transition(x, [1000, 8000]).mix(0, 4000), [off] = await transition(x, [1000, 8000], false).mix(0, 4000);
    const steady = rms(on, 500 * 48, 1000 * 48);
    for (let ms = 1000; ms < 3000; ms += 50) expect(rms(on, ms * 48, (ms + 50) * 48) / steady, `${ms}ms`).toBeGreaterThan(0.93);
    for (let ms = 1000; ms < 3000; ms += 50) expect(rms(on, ms * 48, (ms + 50) * 48) / steady, `${ms}ms`).toBeLessThan(1.07);
    /** 某频率的幅度 */
    const at = (y: Float32Array, hz: number, ms: number) => { let a = 0, b = 0; const n = 2400; for (let i = 0; i < n; i++) { const p = (2 * Math.PI * hz * i) / RATE, v = y[ms * 48 + i]!; a += v * Math.cos(p); b += v * Math.sin(p); } return (Math.hypot(a, b) * 2) / n; };
    // 剪切点在 2 秒处，两侧各 0.5 秒里两种声音同时可闻
    for (const ms of [1750, 2200]) { expect(at(on, 400, ms)).toBeGreaterThan(0.08); expect(at(on, 1000, ms)).toBeGreaterThan(0.08); }
    expect(at(off, 1000, 1750)).toBeLessThan(0.005); expect(at(off, 400, 2200)).toBeLessThan(0.005);
    let jump = 0;
    for (let i = 1400 * 48; i < 2600 * 48; i++) jump = Math.max(jump, Math.abs(on[i - 1]! - 2 * on[i]! + on[i + 1]!));
    expect(jump).toBeLessThan(0.4 * ((2 * Math.PI * 1000) / RATE) ** 2 * 1.2);
  });
  test('同一素材分割处加转场：交叉淡化与未分割的原声一致', async () => {
    const x = tone(431, 10, 0.5), [y] = await transition(x, [1000, 3000]).mix(0, 4000);
    let worst = 0;
    // 开头 120 个采样为片段自身的淡入
    for (let i = 120; i < y.length; i++) worst = Math.max(worst, Math.abs(y[i]! - x[48000 + i]!));
    expect(worst).toBeLessThan(0.003);
  });
});

test.each([[48000, 2], [44100, 2], [48000, 1], [44100, 1]] as const)('MP3 %i Hz %i 声道：ffmpeg 可解码，长度逐采样精确，位置无偏移，音质达标', async (sampleRate, channels) => {
  const run = (kbps: number, x: Float32Array<ArrayBuffer>, y: Float32Array<ArrayBuffer>) => {
    const e = new Mp3Encoder(kbps, { sampleRate, channels }), parts: Uint8Array[] = [];
    for (let i = 0; i < x.length; i += 7000) parts.push(e.encode(x.slice(i, i + 7000), y.slice(i, i + 7000)));
    parts.push(e.finish());
    const file = Buffer.concat([e.info(x.length, parts.reduce((n, p) => n + p.length, 0)), ...parts]);
    const b = execFileSync(ffmpeg, ['-v', 'error', '-i', '-', '-f', 'f32le', '-'], { input: file, maxBuffer: 1 << 28 }), log = spawnSync(ffmpeg, ['-hide_banner', '-i', '-'], { input: file }).stderr.toString(), all = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    expect(log).toContain(`${sampleRate} Hz, ${channels === 1 ? 'mono' : 'stereo'}`);
    // 固定码率：平均每帧大小准确
    const frames = file.length / ((kbps * 144_000) / sampleRate);
    expect(Math.abs(frames - Math.round(frames))).toBeLessThan(0.01);
    if (sampleRate === 48000) expect(file.length % mp3FrameBytes(kbps)).toBe(0);
    return channels === 1 ? [all, all] as const : [all.filter((_, i) => i % 2 === 0), all.filter((_, i) => i % 2 === 1)] as const;
  };
  const snr = (a: Float32Array, b: Float32Array) => { let p = 0, e = 0; for (let i = 2000; i < a.length - 2000; i++) { p += a[i]! ** 2; e += (a[i]! - b[i]!) ** 2; } return 10 * Math.log10(p / e); };
  const x = beeps(2).slice(0, 90001), y = tone(330, 2).slice(0, 90001), [l, r] = run(192, x, y);
  expect([l.length, r.length]).toEqual([90001, 90001]);
  expect(Math.min(snr(x, l), channels === 2 ? snr(y, r) : Infinity)).toBeGreaterThan(30);
  // 密集和弦在最低码率下仍可用
  const chord = Float32Array.from({ length: 48000 }, (_, i) => 0.1 * [220, 277, 330, 880, 2500, 7000].reduce((s, f) => s + Math.sin((2 * Math.PI * f * i) / RATE), 0));
  expect(snr(chord, run(128, chord, chord)[0])).toBeGreaterThan(25);
});
