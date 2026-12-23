import type { AudioTrack, PcmFormat } from '../io/types.ts';
import { BlobReader } from '../io/reader.ts';
import { RATE, stereo, type SoundReader, type Stereo } from './constants.ts';
import { interpolate, reach, resample, toStereo } from './resample.ts';

const CHUNK = RATE, MAX_RUN = 20;
const BUDGET = 256 << 20;
/** 每次从中段起解时提前解码的包数，让解码器的重叠窗与比特池恢复正常 */
const PREROLL: Record<string, number> = { opus: 5, mp3: 10, flac: 0 };

/** 所有素材共用的解码结果缓存，按最近使用淘汰 */
const cache = new Map<string, Stereo>();
let used = 0;
function remember(key: string, value: Stereo): void {
  cache.set(key, value); used += value[0].byteLength * 2;
  for (const [k, v] of cache) { if (used <= BUDGET || k === key) break; cache.delete(k); used -= v[0].byteLength * 2; }
}
function recall(key: string): Stereo | undefined {
  const v = cache.get(key);
  if (v) { cache.delete(key); cache.set(key, v); }
  return v;
}
let nextId = 1;

export function decodePcm(d: Uint8Array, f: PcmFormat, channels: number): Float32Array<ArrayBuffer>[] {
  const bytes = f.bits >> 3, n = Math.floor(d.length / (bytes * channels)), v = new DataView(d.buffer, d.byteOffset, d.length), le = !f.bigEndian;
  const get = f.float ? (f.bits === 64 ? (p: number) => v.getFloat64(p, le) : (p: number) => v.getFloat32(p, le))
    : f.bits === 8 ? (f.unsigned ? (p: number) => (v.getUint8(p) - 128) / 128 : (p: number) => v.getInt8(p) / 128)
      : f.bits === 16 ? (p: number) => v.getInt16(p, le) / 32768
        : f.bits === 24 ? (p: number) => ((le ? v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16) : v.getUint8(p + 2) | (v.getUint8(p + 1) << 8) | (v.getInt8(p) << 16)) / 8388608)
          : (p: number) => v.getInt32(p, le) / 2147483648;
  return Array.from({ length: channels }, (_, c) => { const out = new Float32Array(n); for (let i = 0; i < n; i++) out[i] = get((i * channels + c) * bytes); return out; });
}

/** 压缩音频：每秒一块，按需解码、可随机访问，长素材不必整段载入内存 */
export class PacketSound implements SoundReader {
  private readonly id = nextId++;
  private readonly track: AudioTrack;
  private readonly reader: BlobReader;
  private readonly pending = new Map<number, Promise<void>>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly total: number;
  constructor(blob: Blob, track: AudioTrack) {
    this.track = track;
    this.reader = new BlobReader(blob, 1 << 20);
    this.total = Math.ceil((track.durationMs / 1000) * RATE);
  }
  private key(c: number): string { return `${this.id}:${c}`; }
  async ensure(from: number, to: number): Promise<void> {
    const jobs: Promise<unknown>[] = [], end = Math.min(to, this.total);
    // 相邻的缺块合并成一次解码，顺序读长素材时省去反复重启解码器
    for (let c = Math.max(0, Math.floor(from / CHUNK)), first = -1; ; c++) {
      const inside = c * CHUNK < end, pending = this.pending.get(c), missing = inside && !pending && !recall(this.key(c));
      if (pending && inside) jobs.push(pending);
      if (missing && first < 0) first = c;
      if (first >= 0 && (!missing || c - first >= MAX_RUN)) { jobs.push(this.load(first, c)); first = missing ? c : -1; }
      if (!inside) break;
    }
    if (jobs.length) await Promise.all(jobs);
  }
  /** 解出 [first, last) 块 */
  private load(first: number, last: number): Promise<void> {
    const p = this.queue.then(() => this.decode(first, last)).catch(() => stereo((last - first) * CHUNK)).then((s) => {
      for (let c = first; c < last; c++) { const at = (c - first) * CHUNK; remember(this.key(c), last - first === 1 ? s : [s[0].slice(at, at + CHUNK), s[1].slice(at, at + CHUNK)]); this.pending.delete(c); }
    });
    this.queue = p;
    for (let c = first; c < last; c++) this.pending.set(c, p);
    return p;
  }
  read(position: number, n: number, out: Stereo, at: number): void {
    for (let done = 0; done < n;) {
      const p = position + done, c = Math.floor(p / CHUNK), offset = p - c * CHUNK, m = Math.min(n - done, CHUNK - offset), data = c >= 0 ? cache.get(this.key(c)) : undefined;
      for (const k of [0, 1] as const) if (data) out[k].set(data[k].subarray(offset, offset + m), at + done); else out[k].fill(0, at + done, at + done + m);
      done += m;
    }
  }
  /** 第一个显示结束时刻晚于 us 的包 */
  private indexAt(us: number): number {
    const { pts, duration, count } = this.track.packets;
    let lo = 0, hi = count;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[mid]! + duration[mid]! <= us) lo = mid + 1; else hi = mid; }
    return lo;
  }
  private async decode(firstChunk: number, lastChunk: number): Promise<Stereo> {
    const size = (lastChunk - firstChunk) * CHUNK, from = firstChunk * CHUNK, { track } = this, { packets } = track, out = stereo(size);
    const margin = (reach(track.sampleRate / RATE) + 2) / track.sampleRate, t0 = from / RATE - margin, t1 = (from + size) / RATE + margin;
    const first = this.indexAt(t0 * 1e6), begin = Math.max(0, first - (track.pcm ? 0 : PREROLL[track.codec] ?? 3));
    let end = first;
    while (end < packets.count && packets.pts[end]! < t1 * 1e6) end++;
    if (end <= begin) return out;
    const parts: { rate: number; at: number; channels: Float32Array<ArrayBuffer>[] }[] = [];
    if (track.pcm) {
      for (let i = begin; i < end; i++) {
        // 块可能很长，只取需要的部分
        const frame = (track.pcm.bits >> 3) * track.channels, start = Math.round((packets.pts[i]! / 1e6) * track.sampleRate), frames = Math.floor(packets.size[i]! / frame);
        const a = Math.max(0, Math.floor(t0 * track.sampleRate) - start), b = Math.min(frames, Math.ceil(t1 * track.sampleRate) - start);
        if (b > a) parts.push({ rate: track.sampleRate, at: start + a, channels: decodePcm(await this.reader.read(packets.offset[i]! + a * frame, (b - a) * frame), track.pcm, track.channels) });
      }
    } else {
      let failure: unknown = null;
      const decoder = new AudioDecoder({
        output: (data) => {
          parts.push({ rate: data.sampleRate, at: Math.round((data.timestamp / 1e6) * data.sampleRate), channels: Array.from({ length: data.numberOfChannels }, (_, k) => { const x = new Float32Array(data.numberOfFrames); data.copyTo(x, { planeIndex: k, format: 'f32-planar' }); return x; }) });
          data.close();
        },
        error: (e) => { failure = e; },
      });
      // 预热采样已由时间戳（负值）表示，不能让解码器在每次重新开始时再丢一遍
      const description = track.codec === 'opus' && track.description ? track.description.slice() : track.description;
      if (track.codec === 'opus' && description) description[10] = description[11] = 0;
      decoder.configure({ codec: track.codec, sampleRate: track.sampleRate, numberOfChannels: track.channels, ...(description ? { description } : {}) });
      for (let i = begin; i < end && !failure; i++) decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(packets.pts[i]!), duration: Math.round(packets.duration[i]!), data: await this.reader.read(packets.offset[i]!, packets.size[i]!) }));
      if (!failure) await decoder.flush().catch(() => undefined);
      if (decoder.state !== 'closed') decoder.close();
    }
    if (!parts.length) return out;
    // HE-AAC 等解码后的真实采样率可能与容器标注不同
    const { rate } = parts[0]!, origin = Math.floor(t0 * rate), native = stereo(Math.ceil((t1 - t0) * rate) + 4);
    for (const p of parts) {
      const at = p.at - origin, two = toStereo(p.channels), a = Math.max(0, -at), b = Math.min(two[0].length, native[0].length - at);
      if (b > a) for (const k of [0, 1] as const) native[k].set(two[k].subarray(a, b), at + a);
    }
    const step = rate / RATE;
    interpolate(native, (i) => (from + i) * step - origin, step, size, out, 0);
    // 编辑列表之外的尾部（编码器补齐）不出声
    const over = from + size - this.total;
    if (over > 0) for (const x of out) x.fill(0, Math.max(0, size - over));
    return out;
  }
}
/** 已整段解码的声音（FLAC、OGG 等由浏览器整体解码的格式） */
export class BufferSound implements SoundReader {
  private readonly data: Stereo;
  constructor(channels: Float32Array<ArrayBuffer>[], rate: number) { this.data = toStereo(resample(channels, rate, RATE)); }
  get length(): number { return this.data[0].length; }
  async ensure(): Promise<void> { /* 已在内存 */ }
  read(position: number, n: number, out: Stereo, at: number): void {
    const a = Math.max(0, -position), b = Math.min(n, this.data[0].length - position);
    for (const k of [0, 1] as const) { out[k].fill(0, at, at + n); if (b > a) out[k].set(this.data[k].subarray(position + a, position + b), at + a); }
  }
}
