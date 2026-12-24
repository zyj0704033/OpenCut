/// <reference types="node" />
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Mp3Encoder } from '@/engine/media/audio/mp3.ts';
import type { MixOutput } from '@/engine/media/audio/protocol.ts';
import { writeAudio } from '@/engine/media/export/run.ts';
import { openMedia } from '@/engine/media/io/open.ts';
import { openMemorySink } from '@/engine/media/io/sink.ts';

vi.setConfig({ testTimeout: 60_000 });
const require = createRequire(import.meta.url), ffmpeg = require('ffmpeg-static') as string, ffprobe = (require('ffprobe-static') as { path: string }).path;
const dir = mkdtempSync(join(tmpdir(), 'opencut-audio-')), at = (n: string) => join(dir, n);
const ff = (args: string[], input?: Uint8Array) => execFileSync(ffmpeg, ['-v', 'error', '-y', ...args], { ...(input ? { input } : {}), maxBuffer: 1 << 28 });
const floats = (b: Buffer) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
const planesToFile = (channels: Float32Array[]) => { const n = channels[0]!.length, x = new Float32Array(n * channels.length); channels.forEach((c, k) => c.forEach((v, i) => { x[i * channels.length + k] = v; })); return new Uint8Array(x.buffer); };

/** 本机没有 AAC 编码器：用 ffmpeg 扮演浏览器的编解码器，走完真实的导出流程 */
class FakeAudioData { readonly o: { sampleRate: number; numberOfChannels: number; numberOfFrames: number; data: Float32Array }; constructor(o: FakeAudioData['o']) { this.o = o; } close() { /* 无需释放 */ } }
class FakeEncoder extends EventTarget {
  static isConfigSupported = async (c: AudioEncoderConfig) => ({ supported: c.codec === 'mp4a.40.2' && c.bitrate! <= 192_000, config: c });
  state = 'configured'; encodeQueueSize = 0;
  private readonly parts: FakeAudioData['o'][] = []; private config!: AudioEncoderConfig; private readonly init: AudioEncoderInit;
  constructor(init: AudioEncoderInit) { super(); this.init = init; }
  configure(c: AudioEncoderConfig) { this.config = c; }
  encode(d: FakeAudioData) { this.parts.push(d.o); }
  async flush() {
    const { sampleRate, numberOfChannels: k, bitrate } = this.config, planes = Array.from({ length: k }, (_, c) => { const out = new Float32Array(this.parts.reduce((n, p) => n + p.numberOfFrames, 0)); let i = 0; for (const p of this.parts) { out.set(p.data.subarray(c * p.numberOfFrames, (c + 1) * p.numberOfFrames), i); i += p.numberOfFrames; } return out; });
    ff(['-f', 'f32le', '-ar', String(sampleRate), '-ac', String(k), '-i', '-', '-c:a', 'aac', '-b:a', String(bitrate), at('encoder.m4a')], planesToFile(planes));
    const { readFileSync } = await import('node:fs'), file = new Blob([readFileSync(at('encoder.m4a'))]), { audio } = (await openMedia(file))!, bytes = new Uint8Array(await file.arrayBuffer()), { packets } = audio!;
    for (let i = 0; i < packets.count; i++) {
      const data = bytes.slice(packets.offset[i]!, packets.offset[i]! + packets.size[i]!);
      this.init.output({ type: 'key', byteLength: data.length, timestamp: Math.round((i * 1024 * 1e6) / sampleRate), duration: Math.round((1024 * 1e6) / sampleRate), copyTo: (to: Uint8Array) => to.set(data) } as unknown as EncodedAudioChunk, i ? {} : { decoderConfig: { codec: 'mp4a.40.2', sampleRate, numberOfChannels: k, description: audio!.description! } });
    }
  }
  close() { this.state = 'closed'; }
}
class FakeDecoder {
  state = 'configured'; private config!: AudioDecoderConfig; private readonly list: Uint8Array[] = []; private readonly init: AudioDecoderInit;
  constructor(init: AudioDecoderInit) { this.init = init; }
  configure(c: AudioDecoderConfig) { this.config = c; }
  decode(c: { data: Uint8Array }) { this.list.push(c.data); }
  async flush() {
    const { sampleRate, numberOfChannels: k } = this.config, index = sampleRate === 44100 ? 4 : 3;
    // 裸 AAC 加 ADTS 头，解码器不会扣除预热采样
    const adts = Buffer.concat(this.list.flatMap((d) => { const n = d.length + 7; return [Buffer.from([0xff, 0xf1, (1 << 6) | (index << 2) | (k >> 2), ((k & 3) << 6) | (n >> 11), (n >> 3) & 255, ((n & 7) << 5) | 31, 0xfc]), Buffer.from(d)]; }));
    const pcm = floats(ff(['-f', 'aac', '-i', '-', '-f', 'f32le', '-'], adts)), left = Float32Array.from({ length: pcm.length / k }, (_, i) => pcm[i * k]!);
    this.init.output({ numberOfFrames: left.length, copyTo: (to: Float32Array) => to.set(left), close() { /* 无需释放 */ } } as unknown as AudioData);
  }
  close() { this.state = 'closed'; }
}
beforeAll(() => { vi.stubGlobal('AudioEncoder', FakeEncoder); vi.stubGlobal('AudioDecoder', FakeDecoder); vi.stubGlobal('AudioData', FakeAudioData); vi.stubGlobal('EncodedAudioChunk', class { constructor(o: object) { Object.assign(this, o); } }); });
afterAll(() => { vi.unstubAllGlobals(); rmSync(dir, { recursive: true }); });

/** 每半秒一声短音；左右声道不同 */
const beeps = (rate: number, hz: number) => (i: number) => (i % (rate / 2) < rate / 20 ? 0.5 * Math.sin((2 * Math.PI * hz * i) / rate) : 0);
const session = ({ sampleRate, channels }: MixOutput) => {
  let position = 0;
  const waves = [beeps(sampleRate, 700), beeps(sampleRate, 1400)], pull = async (n: number) => { const from = position; position += n; return Array.from({ length: channels }, (_, c) => Float32Array.from({ length: n }, (__, i) => waves[c]!(from + i))); };
  let encoder: Mp3Encoder | null = null, bytes = 0;
  return { pull, async mp3(n: number, kbps: number) { encoder ??= new Mp3Encoder(kbps, { sampleRate, channels }); const [l, r] = n ? await pull(n) : [], data = l ? encoder.encode(l, r) : encoder.finish(); bytes += data.length; return { data, info: n ? null : encoder.info(position, bytes) }; } };
};
const cases = (['m4a', 'mp3', 'wav'] as const).flatMap((format) => ([[48000, 2], [44100, 2], [44100, 1]] as const).map(([sampleRate, channels]) => ({ format, sampleRate, channels })));
test.each(cases)('只导出声音 $format $sampleRate Hz $channels 声道：参数正确、长度精确、声音不偏移', async ({ format, sampleRate, channels }) => {
  const output = { sampleRate, channels }, sink = openMemorySink(), steps: number[] = [], durationMs = 2300;
  const { mimeType, codec } = await writeAudio(format, output, session(output), sink, durationMs, 256_000, (done, total) => steps.push(done / total));
  expect([mimeType, codec]).toEqual({ m4a: ['audio/mp4', 'aac'], mp3: ['audio/mpeg', 'mp3'], wav: ['audio/wav', 'pcm'] }[format]);
  expect(steps.at(-1)).toBe(1);
  const file = at(`out-${sampleRate}-${channels}.${format}`);
  writeFileSync(file, new Uint8Array(await (await sink.close(mimeType)).arrayBuffer()));
  const { streams, format: info } = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file]).toString()) as { streams: { codec_name: string; sample_rate: string; channels: number }[]; format: { duration: string } };
  expect(streams).toHaveLength(1);
  expect(streams[0]).toMatchObject({ codec_name: { m4a: 'aac', mp3: 'mp3', wav: 'pcm_s16le' }[format], sample_rate: String(sampleRate), channels });
  if (format !== 'mp3') expect(Math.abs(Number(info.duration) - durationMs / 1000)).toBeLessThan(0.002);
  const pcm = floats(ff(['-i', file, '-f', 'f32le', '-'])), left = Float32Array.from({ length: pcm.length / channels }, (_, i) => pcm[i * channels]!);
  // 个别解码器不裁掉 AAC 末尾补齐的不足一包
  const samples = (durationMs * sampleRate) / 1000;
  expect(left.length - samples).toBeGreaterThanOrEqual(0); expect(left.length - samples).toBeLessThan(format === 'm4a' ? 1024 : 1);
  const expected = beeps(sampleRate, 700);
  let signal = 0, error = 0;
  for (let i = 0; i < samples; i++) { signal += expected(i) ** 2; error += (left[i]! - expected(i)) ** 2; }
  expect(10 * Math.log10(signal / error)).toBeGreaterThan(18);
});
