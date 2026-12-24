import type { ExportOptions } from '@/contracts';
import { RATE } from './audio/constants.ts';
import type { MixOutput } from './audio/protocol.ts';
import { av1Config, type AudioFormat, type EncodedPacket, type VideoFormat } from './io/mux.ts';

type Codec = ExportOptions['videoCodec'];
const bytes = (d: AllowSharedBufferSource): Uint8Array<ArrayBuffer> => (ArrayBuffer.isView(d) ? new Uint8Array(d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) as ArrayBuffer) : new Uint8Array((d as ArrayBuffer).slice(0)));

/** H.264 各级别的上限：每帧宏块数、每秒宏块数。选够用的最低级别，兼容性最好 */
const AVC_LEVELS = [[0x1f, 3600, 108000], [0x28, 8192, 245760], [0x2a, 8704, 522240], [0x33, 36864, 983040], [0x34, 36864, 2073600], [0x3c, 139264, 4177920], [0x3e, 139264, 16711680]] as const;
export function codecCandidates(codec: Codec, width: number, height: number, fps: number): string[] {
  const rate = width * height * fps, tier = rate <= 1920 * 1088 * 30.5 ? 0 : rate <= 1920 * 1088 * 61 ? 1 : rate <= 3840 * 2176 * 30.5 ? 2 : 3;
  if (codec === 'h264') {
    const blocks = Math.ceil(width / 16) * Math.ceil(height / 16), from = AVC_LEVELS.findIndex(([, size, speed]) => blocks <= size && blocks * fps <= speed);
    const levels = AVC_LEVELS.slice(from < 0 ? AVC_LEVELS.length - 1 : from).map(([l]) => l.toString(16).padStart(2, '0'));
    return ['6400', '4d00', '42e0'].flatMap((p) => levels.map((l) => `avc1.${p}${l}`));
  }
  if (codec === 'hevc') return [[120, 123, 150, 153][tier]!, 156, 186].map((l) => `hvc1.1.6.L${l}.B0`);
  if (codec === 'vp9') return [[40, 41, 50, 51][tier]!, 62].map((l) => `vp09.00.${l}.08`);
  return [['08', '09', '12', '13'][tier]!, '19'].map((l) => `av01.0.${l}M.08`);
}
export async function videoConfig(codec: Codec, width: number, height: number, fps: number, bitrate: number): Promise<VideoEncoderConfig | null> {
  for (const c of codecCandidates(codec, width, height, fps)) {
    const config: VideoEncoderConfig = { codec: c, width, height, bitrate, framerate: fps, bitrateMode: 'variable', latencyMode: 'quality' };
    if ((await VideoEncoder.isConfigSupported(config).catch(() => null))?.supported) return config;
  }
  return null;
}

const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6, bt2020: 9, smpte432: 12 };
const TRANSFER: Record<string, number> = { bt709: 1, smpte170m: 6, linear: 8, 'iec61966-2-1': 13, pq: 16, hlg: 18 };
const MATRIX: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6, 'bt2020-ncl': 9 };

/** 视频编码器：带排队限速，首个数据包到来时给出封装所需的参数 */
export class VideoTrackEncoder {
  private readonly encoder: VideoEncoder;
  private failure: Error | null = null;
  constructor(config: VideoEncoderConfig, timebase: { timescale: number; frameTicks: number }, onStart: (format: VideoFormat) => void, onPacket: (packet: EncodedPacket) => void) {
    let started = false;
    this.encoder = new VideoEncoder({
      output: (chunk, meta) => {
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        const d = meta?.decoderConfig;
        if (d && !started) {
          started = true;
          const c = d.colorSpace, codec = d.codec || config.codec;
          onStart({
            codec, width: config.width, height: config.height, ...timebase, description: d.description ? bytes(d.description) : codec.startsWith('av01') ? av1Config(codec, data) : null,
            color: c?.matrix ? { primaries: PRIMARIES[c.primaries ?? ''] ?? 1, transfer: TRANSFER[c.transfer ?? ''] ?? 1, matrix: MATRIX[c.matrix] ?? 1, fullRange: c.fullRange ?? false } : null,
          });
        }
        onPacket({ data, pts: chunk.timestamp, duration: chunk.duration ?? 0, key: chunk.type === 'key' });
      },
      error: (e) => { this.failure = e; },
    });
    this.encoder.configure(config);
  }
  private check(): void { if (this.failure) throw this.failure; }
  async encode(frame: VideoFrame, keyFrame: boolean): Promise<void> {
    try { this.check(); this.encoder.encode(frame, { keyFrame }); } finally { frame.close(); }
    while (this.encoder.encodeQueueSize > 6) { this.check(); await new Promise<void>((r) => { const t = setTimeout(r, 1000); this.encoder.addEventListener('dequeue', () => { clearTimeout(t); r(); }, { once: true }); }); }
  }
  async flush(): Promise<void> { this.check(); await this.encoder.flush().catch((e: unknown) => { throw this.failure ?? e; }); this.check(); }
  close(): void { if (this.encoder.state !== 'closed') this.encoder.close(); }
}

// ---------- 声音 ----------

export type AudioChoice = { kind: 'aac' | 'opus'; config: AudioEncoderConfig };
/** 音频优先 AAC，本机没有编码器时用 Opus */
export async function chooseAudio(container: 'mp4' | 'webm', bitrate: number, { sampleRate, channels }: MixOutput = { sampleRate: RATE, channels: 2 }): Promise<AudioChoice | null> {
  for (const [kind, codec] of [['aac', 'mp4a.40.2'], ['opus', 'opus']] as const) {
    if (container === 'webm' && kind === 'aac') continue;
    for (const b of [bitrate, ...[192_000, 128_000, 96_000, 64_000].filter((x) => x < bitrate)]) {
      const config: AudioEncoderConfig = { codec, sampleRate, numberOfChannels: channels, bitrate: b };
      if ((await AudioEncoder.isConfigSupported(config).catch(() => null))?.supported) return { kind, config };
    }
  }
  return null;
}
const block = (channels: Float32Array[], at: number, sampleRate: number): AudioData => {
  const n = channels[0]!.length, data = new Float32Array(n * channels.length);
  channels.forEach((c, i) => data.set(c, n * i));
  return new AudioData({ format: 'f32-planar', sampleRate, numberOfFrames: n, numberOfChannels: channels.length, timestamp: Math.round((at / sampleRate) * 1e6), data });
};
const opusHead = (channels: number): Uint8Array<ArrayBuffer> => new Uint8Array([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64, 1, channels, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0]);

export class AudioTrackEncoder {
  private readonly encoder: AudioEncoder;
  private failure: Error | null = null;
  private at = 0; private readonly rate: number;
  constructor(choice: AudioChoice, onPacket: (packet: EncodedPacket) => void, onDescription?: (d: Uint8Array<ArrayBuffer>) => void) {
    this.rate = choice.config.sampleRate;
    this.encoder = new AudioEncoder({
      output: (chunk, meta) => {
        if (meta?.decoderConfig?.description) onDescription?.(bytes(meta.decoderConfig.description));
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        onPacket({ data, pts: chunk.timestamp, duration: chunk.duration ?? (choice.kind === 'aac' ? 1024 : 960) * (1e6 / this.rate), key: true });
      },
      error: (e) => { this.failure = e; },
    });
    this.encoder.configure(choice.config);
  }
  /** 已送入的采样数 */
  get samples(): number { return this.at; }
  async encode(channels: Float32Array[]): Promise<void> {
    if (this.failure) throw this.failure;
    const data = block(channels, this.at, this.rate);
    this.at += channels[0]!.length;
    this.encoder.encode(data); data.close();
    while (this.encoder.encodeQueueSize > 20) { if (this.failure) throw this.failure; await new Promise<void>((r) => { const t = setTimeout(r, 1000); this.encoder.addEventListener('dequeue', () => { clearTimeout(t); r(); }, { once: true }); }); }
  }
  async flush(): Promise<void> { await this.encoder.flush().catch((e: unknown) => { throw this.failure ?? e; }); if (this.failure) throw this.failure; }
  close(): void { if (this.encoder.state !== 'closed') this.encoder.close(); }
}

/** AAC-LC 的 AudioSpecificConfig */
const audioConfig = (sampleRate: number, channels: number): Uint8Array<ArrayBuffer> => { const bits = (2 << 11) | ((sampleRate === 44100 ? 4 : 3) << 7) | (channels << 3); return new Uint8Array([bits >> 8, bits & 255]); };
const measured = new Map<string, Promise<AudioFormat>>();
/**
 * 编码器会在开头塞入若干预热采样，数量因平台而异。编解码一小段脉冲实测出来，写入文件头由播放器扣除，
 * 否则成片声音会比画面晚几十毫秒。
 */
export function audioFormat(choice: AudioChoice): Promise<AudioFormat> {
  const key = JSON.stringify(choice);
  let p = measured.get(key);
  if (!p) { p = measure(choice); measured.set(key, p); p.catch(() => measured.delete(key)); }
  return p;
}
async function measure(choice: AudioChoice): Promise<AudioFormat> {
  const packets: EncodedPacket[] = [];
  let description: Uint8Array<ArrayBuffer> | null = null;
  const encoder = new AudioTrackEncoder(choice, (p) => packets.push(p), (d) => { description = d; }), { sampleRate, numberOfChannels: channels } = choice.config, total = sampleRate / 2, mark = 9600;
  // 短促的扫频脉冲：自相关尖锐，能准确定位
  const pulse = Float32Array.from({ length: 480 }, (_, i) => 0.7 * Math.sin(2 * Math.PI * (600 + i * 6) * (i / sampleRate)) * Math.sin((Math.PI * i) / 480) ** 2), input = new Float32Array(total);
  input.set(pulse, mark);
  for (let i = 0; i < total; i += 4800) { const b = input.slice(i, i + 4800); await encoder.encode(channels === 1 ? [b] : [b, b]); }
  await encoder.flush(); encoder.close();
  const head = description ?? (choice.kind === 'opus' ? opusHead(channels) : audioConfig(sampleRate, channels)), base = { codec: choice.kind, description: head, sampleRate, channels };
  if (choice.kind === 'opus') return { ...base, priming: new DataView(head.buffer, head.byteOffset).getUint16(10, true) };
  const parts: Float32Array[] = [];
  let failed = false;
  const decoder = new AudioDecoder({ output: (d) => { const x = new Float32Array(d.numberOfFrames); d.copyTo(x, { planeIndex: 0, format: 'f32-planar' }); parts.push(x); d.close(); }, error: () => { failed = true; } });
  decoder.configure({ codec: choice.config.codec, sampleRate, numberOfChannels: channels, description: head });
  for (const p of packets) decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(p.pts), data: p.data }));
  await decoder.flush().catch(() => { failed = true; });
  if (decoder.state !== 'closed') decoder.close();
  if (failed) return { ...base, priming: 2112 };
  const out = new Float32Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of parts) { out.set(x, at); at += x.length; }
  return { ...base, priming: locate(out, pulse, mark) };
}
/** 脉冲在解码结果中的位移 */
export function locate(signal: Float32Array, pulse: Float32Array, expected: number): number {
  let best = 0, top = -Infinity;
  for (let lag = 0; lag <= 4096; lag++) {
    let sum = 0;
    for (let i = 0; i < pulse.length; i++) sum += (signal[expected + lag + i] ?? 0) * pulse[i]!;
    if (sum > top) { top = sum; best = lag; }
  }
  return best;
}
