import type { Sink } from './sink.ts';

export interface EncodedPacket { data: Uint8Array<ArrayBuffer>; /** 微秒 */ pts: number; duration: number; key: boolean }
export interface VideoFormat {
  codec: string; description: Uint8Array<ArrayBuffer> | null; width: number; height: number;
  /** 每秒刻度与每帧刻度数，如 30000/1000、30000/1001 */
  timescale: number; frameTicks: number;
  color: { primaries: number; transfer: number; matrix: number; fullRange: boolean } | null;
}
export interface AudioFormat {
  codec: 'aac' | 'opus'; description: Uint8Array<ArrayBuffer>; sampleRate: number; channels: number;
  /** 解码后开头应丢弃的采样数（编码器预热） */
  priming: number;
}
export interface MuxerOptions { video: VideoFormat | null; audio: AudioFormat | null; /** 预计总时长，用于预留文件头空间 */ expectedMs: number }
export interface Muxer {
  addVideo(packet: EncodedPacket): Promise<void>;
  addAudio(packet: EncodedPacket): Promise<void>;
  /** 有效音频的采样数，多出的尾部会被标记为丢弃 */
  finish(audioSamples: number): Promise<void>;
}

/** 帧率 → 整数刻度，保证每帧时长精确 */
export function frameTimebase(fps: number): { timescale: number; frameTicks: number } {
  const nominal = Math.round(fps);
  if (Math.abs(fps - nominal) < 1e-6) return { timescale: nominal * 1000, frameTicks: 1000 };
  if (Math.abs(fps - (nominal * 1000) / 1001) < 0.005) return { timescale: nominal * 1000, frameTicks: 1001 };
  return { timescale: Math.round(fps * 1000), frameTicks: 1000 };
}

/** 把两路数据包按时间交错写出，播放器边下边播时不必来回跳读 */
abstract class Interleaver implements Muxer {
  private queues: [EncodedPacket[], EncodedPacket[]] = [[], []];
  private readonly active: [boolean, boolean];
  protected readonly o: MuxerOptions;
  constructor(o: MuxerOptions) { this.o = o; this.active = [o.video !== null, o.audio !== null]; }
  addVideo(p: EncodedPacket): Promise<void> { this.queues[0].push(p); return this.drain(false); }
  addAudio(p: EncodedPacket): Promise<void> { this.queues[1].push(p); return this.drain(false); }
  private async drain(all: boolean): Promise<void> {
    const [v, a] = this.queues;
    for (;;) {
      if (!all && ((this.active[0] && !v.length) || (this.active[1] && !a.length))) return;
      if (!v.length && !a.length) return;
      const video = v.length > 0 && (!a.length || v[0]!.pts <= a[0]!.pts);
      await this.emit(video ? 0 : 1, (video ? v : a).shift()!);
    }
  }
  async finish(audioSamples: number): Promise<void> { await this.drain(true); await this.end(audioSamples); }
  protected abstract emit(track: 0 | 1, packet: EncodedPacket): Promise<void>;
  protected abstract end(audioSamples: number): Promise<void>;
}

// ---------- MP4 ----------

type Part = number | string | Uint8Array | Part[];
const u16 = (n: number) => [(n >> 8) & 255, n & 255];
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u64 = (n: number) => [...u32(Math.floor(n / 2 ** 32)), ...u32(n % 2 ** 32)];
function flatten(parts: Part[]): Uint8Array<ArrayBuffer> {
  const list: (Uint8Array | number[])[] = [];
  let size = 0;
  const visit = (p: Part) => {
    if (typeof p === 'number') { list.push([p]); size++; }
    else if (typeof p === 'string') { list.push(new TextEncoder().encode(p)); size += p.length; }
    else if (p instanceof Uint8Array) { list.push(p); size += p.length; }
    else for (const x of p) visit(x);
  };
  visit(parts);
  const out = new Uint8Array(size);
  let at = 0;
  for (const x of list) { out.set(x, at); at += x.length; }
  return out;
}
function box(type: string, ...parts: Part[]): Uint8Array<ArrayBuffer> { const body = flatten(parts); return flatten([u32(body.length + 8), type, body]); }
const full = (type: string, version: number, flags: number, ...parts: Part[]) => box(type, version, u32(flags).slice(1), parts);
const IDENTITY = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].flatMap(u32);
/** 大表用 32 位数组写出，避免逐字节对象 */
function table(values: number[]): Uint8Array { const out = new Uint8Array(values.length * 4), v = new DataView(out.buffer); values.forEach((x, i) => v.setInt32(i * 4, x | 0)); return out; }

interface Samples { sizes: number[]; pts: number[]; ticks: number[]; keys: number[]; chunks: { offset: number; count: number }[] }
export class Mp4Muxer extends Interleaver {
  private readonly sink: Sink;
  private readonly tracks: [Samples, Samples] = [0, 1].map(() => ({ sizes: [], pts: [], ticks: [], keys: [], chunks: [] })) as unknown as [Samples, Samples];
  private last = -1;
  private readonly reserved: number;
  private started: Promise<void> | null = null;
  private moovAt = 0; private mdatAt = 0;
  constructor(sink: Sink, o: MuxerOptions) {
    super(o);
    this.sink = sink;
    const seconds = o.expectedMs / 1000 + 2, fps = o.video ? o.video.timescale / o.video.frameTicks : 0;
    this.reserved = Math.ceil(8192 + seconds * (fps * 5 + (o.audio ? 50 * 5 : 0) + 40 * 24));
  }
  private async start(): Promise<void> {
    const brands = this.o.video ? ['isom', 'iso2', ...(this.o.video.codec.startsWith('avc') ? ['avc1'] : []), 'mp41'] : ['M4A ', 'isom', 'iso2'];
    await this.sink.append(box('ftyp', brands[0]!, u32(512), brands));
    this.moovAt = this.sink.position;
    await this.sink.append(flatten([u32(this.reserved), 'free', new Uint8Array(this.reserved - 8)]));
    this.mdatAt = this.sink.position;
    await this.sink.append(flatten([u32(1), 'mdat', u64(16)]));
  }
  protected async emit(track: 0 | 1, p: EncodedPacket): Promise<void> {
    await (this.started ??= this.start());
    const t = this.tracks[track], format = track === 0 ? this.o.video! : this.o.audio!, scale = 'timescale' in format ? format.timescale : format.sampleRate;
    const current = t.chunks[t.chunks.length - 1];
    if (this.last !== track || !current || current.count >= 64) t.chunks.push({ offset: this.sink.position, count: 1 }); else current.count++;
    this.last = track;
    t.sizes.push(p.data.length); t.pts.push(Math.round((p.pts * scale) / 1e6)); t.ticks.push(Math.round((p.duration * scale) / 1e6));
    if (p.key) t.keys.push(t.sizes.length);
    await this.sink.append(p.data);
  }
  private stbl(entry: Uint8Array, t: Samples, sync: boolean, starts: number[]): Uint8Array {
    const runs = (values: number[]) => { const out: number[] = []; for (const v of values) { if (out.length && out[out.length - 1] === v) out[out.length - 2]!++; else out.push(1, v); } return out; };
    const deltas = starts.map((s, i) => (i + 1 < starts.length ? starts[i + 1]! - s : t.ticks[i]!)), offsets = t.pts.map((p, i) => p - starts[i]!);
    const stsc: number[] = [];
    t.chunks.forEach((c, i) => { if (!i || t.chunks[i - 1]!.count !== c.count) stsc.push(i + 1, c.count, 1); });
    const wide = this.sink.position > 0xffffffff, r = runs(deltas), c = runs(offsets), n = t.chunks.length;
    return box('stbl', full('stsd', 0, 0, u32(1), entry), full('stts', 0, 0, u32(r.length / 2), table(r)),
      offsets.some((x) => x !== 0) ? full('ctts', 1, 0, u32(c.length / 2), table(c)) : [],
      sync ? full('stss', 0, 0, u32(t.keys.length), table(t.keys)) : [],
      full('stsc', 0, 0, u32(stsc.length / 3), table(stsc)), full('stsz', 0, 0, u32(0), u32(t.sizes.length), table(t.sizes)),
      wide ? full('co64', 0, 0, u32(n), table(t.chunks.flatMap((k) => [Math.floor(k.offset / 2 ** 32), k.offset % 2 ** 32]))) : full('stco', 0, 0, u32(n), table(t.chunks.map((k) => k.offset))));
  }
  protected async end(audioSamples: number): Promise<void> {
    await (this.started ??= this.start());
    const { video, audio } = this.o, movieScale = video?.timescale ?? audio!.sampleRate, traks: Uint8Array[] = [];
    let duration = 0;
    const trak = (id: number, scale: number, media: number, shown: number, skip: number, kind: 'video' | 'audio', header: Uint8Array, stbl: Uint8Array) => {
      duration = Math.max(duration, shown);
      const size = kind === 'video' ? [u32(video!.width * 65536), u32(video!.height * 65536)] : [u32(0), u32(0)];
      traks.push(box('trak',
        full('tkhd', 0, 3, u32(0), u32(0), u32(id), u32(0), u32(shown), u32(0), u32(0), u16(0), u16(kind === 'audio' ? 1 : 0), u16(kind === 'audio' ? 256 : 0), u16(0), IDENTITY, size),
        box('edts', full('elst', 0, 0, u32(1), u32(shown), u32(skip), u16(1), u16(0))),
        box('mdia', full('mdhd', 1, 0, u64(0), u64(0), u32(scale), u64(media), u16(0x55c4), u16(0)), full('hdlr', 0, 0, u32(0), kind === 'video' ? 'vide' : 'soun', u32(0), u32(0), u32(0), kind === 'video' ? 'VideoHandler\0' : 'SoundHandler\0'),
          box('minf', header, box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))), stbl))));
    };
    const [v, a] = this.tracks;
    if (video && v.sizes.length) {
      // 解码时刻按显示时刻排序得到；编码器若重排帧，差值记入 ctts
      const starts = [...v.pts].sort((x, y) => x - y), total = starts[starts.length - 1]! + video.frameTicks;
      trak(1, video.timescale, total, total, 0, 'video', full('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0)), this.stbl(videoEntry(video), v, v.keys.length < v.sizes.length, starts));
    }
    if (audio && a.sizes.length) {
      const starts: number[] = [];
      let at = 0;
      for (const d of a.ticks) { starts.push(at); at += d; }
      const shown = Math.min(audioSamples, at - audio.priming);
      trak(video ? 2 : 1, audio.sampleRate, at, Math.round((shown * movieScale) / audio.sampleRate), audio.priming, 'audio', full('smhd', 0, 0, u16(0), u16(0)), this.stbl(audioEntry(audio), { ...a, pts: starts }, false, starts));
    }
    const moov = box('moov', full('mvhd', 0, 0, u32(0), u32(0), u32(movieScale), u32(duration), u32(0x10000), u16(256), u16(0), u32(0), u32(0), IDENTITY, new Uint8Array(24), u32(traks.length + 1)), ...traks);
    const end = this.sink.position, rest = this.reserved - moov.length;
    if (rest === 0 || rest >= 8) await this.sink.patch(this.moovAt, flatten([moov, rest ? [u32(rest), 'free'] : []]));
    await this.sink.patch(this.mdatAt + 8, flatten([u64(end - this.mdatAt)]));
    if (rest !== 0 && rest < 8) await this.sink.append(moov);
  }
}
function videoEntry(f: VideoFormat): Uint8Array {
  const { codec } = f, [type, config] = codec.startsWith('avc') ? ['avc1', box('avcC', f.description!)] : codec.startsWith('hvc') || codec.startsWith('hev') ? ['hvc1', box('hvcC', f.description!)]
    : codec.startsWith('av01') ? ['av01', box('av1C', f.description!)] : ['vp09', full('vpcC', 1, 0, vp9Config(codec), f.color ? [f.color.primaries, f.color.transfer, f.color.matrix] : [2, 2, 2], u16(0))];
  const color = f.color ? box('colr', 'nclx', u16(f.color.primaries), u16(f.color.transfer), u16(f.color.matrix), f.color.fullRange ? 128 : 0) : [];
  return box(type as string, new Uint8Array(6), u16(1), new Uint8Array(16), u16(f.width), u16(f.height), u32(0x480000), u32(0x480000), u32(0), u16(1), new Uint8Array(32), u16(24), u16(0xffff), config as Uint8Array, color, box('pasp', u32(1), u32(1)));
}
function vp9Config(codec: string): number[] { const [, profile, level, depth] = codec.split('.').map(Number); return [profile!, level!, (depth! << 4) | (1 << 1)]; }
function audioEntry(f: AudioFormat): Uint8Array {
  const base = [new Uint8Array(6), u16(1), u32(0), u32(0), u16(f.channels), u16(16), u16(0), u16(0), u32(f.sampleRate * 65536)];
  if (f.codec === 'opus') {
    const d = f.description, v = new DataView(d.buffer, d.byteOffset);
    return box('Opus', base, box('dOps', 0, d[9]!, u16(v.getUint16(10, true)), u32(v.getUint32(12, true)), u16(v.getInt16(16, true) & 0xffff), d.subarray(18)));
  }
  const sized = (tag: number, body: Uint8Array) => [tag, 0x80, 0x80, 0x80, body.length, body] as Part[];
  const decoder = flatten([0x40, 0x15, [0, 0x18, 0], u32(0), u32(0), sized(5, f.description)]);
  return box('mp4a', base, full('esds', 0, 0, sized(3, flatten([u16(1), 0, sized(4, decoder), sized(6, new Uint8Array([2]))]))));
}

/** 从关键帧中取出序列头，组成 av1C */
export function av1Config(codec: string, keyframe: Uint8Array): Uint8Array<ArrayBuffer> {
  const [, profile = '0', level = '08M', depth = '08'] = codec.split('.');
  let header: Uint8Array = new Uint8Array(0);
  for (let at = 0; at < keyframe.length;) {
    const first = keyframe[at]!, type = (first >> 3) & 15, extension = (first >> 2) & 1;
    let p = at + 1 + extension, size = 0;
    if (!(first & 2)) break;
    for (let shift = 0; ; shift += 7) { const b = keyframe[p++]!; size |= (b & 127) << shift; if (!(b & 128)) break; }
    if (type === 1) { header = keyframe.slice(at, p + size); break; }
    at = p + size;
  }
  const high = depth !== '08' ? 0x40 : 0;
  return flatten([0x81, (Number(profile) << 5) | parseInt(level, 10), (level.endsWith('H') ? 0x80 : 0) | high | (depth === '12' ? 0x20 : 0) | 0x0c, 0, header]);
}

// ---------- WebM ----------

const ebmlId = (id: number): number[] => { const out: number[] = []; for (let n = id; n; n = Math.floor(n / 256)) out.unshift(n % 256); return out; };
const ebmlSize = (n: number): number[] => { const out = u64(n); out[0] = 1; return out; };
const el = (id: number, ...body: Part[]): Uint8Array<ArrayBuffer> => { const b = flatten(body); return flatten([ebmlId(id), ebmlSize(b.length), b]); };
const uint = (id: number, n: number) => el(id, n > 0xffffffff ? u64(n) : u32(n));
const double = (id: number, n: number) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, n); return el(id, b); };

export class WebmMuxer extends Interleaver {
  private readonly sink: Sink;
  private started: Promise<void> | null = null;
  private segmentAt = 0; private infoAt = 0; private seekAt = 0;
  private cluster: { start: number; blocks: Part[] } | null = null;
  private readonly cues: { time: number; position: number }[] = [];
  private endMs = 0;
  private audioDone = 0;
  private held: { packet: EncodedPacket; time: number } | null = null;
  constructor(sink: Sink, o: MuxerOptions) { super(o); this.sink = sink; }
  private get dataAt(): number { return this.segmentAt + 12; }
  private info(ms: number): Uint8Array<ArrayBuffer> { return el(0x1549a966, uint(0x2ad7b1, 1_000_000), el(0x4d80, 'OpenCut'), el(0x5741, 'OpenCut'), double(0x4489, ms)); }
  private async start(): Promise<void> {
    const { video, audio } = this.o;
    await this.sink.append(el(0x1a45dfa3, uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), el(0x4282, 'webm'), uint(0x4287, 4), uint(0x4285, 2)));
    this.segmentAt = this.sink.position;
    await this.sink.append(flatten([ebmlId(0x18538067), ebmlSize(2 ** 40)]));
    this.seekAt = this.sink.position;
    await this.sink.append(flatten([0xec, ebmlSize(100 - 9), new Uint8Array(100 - 9)]));
    this.infoAt = this.sink.position;
    await this.sink.append(this.info(0));
    const tracks: Uint8Array[] = [];
    if (video) {
      const kind = video.codec.startsWith('av01') ? 'V_AV1' : video.codec === 'vp8' ? 'V_VP8' : 'V_VP9', c = video.color;
      tracks.push(el(0xae, uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), uint(0x9c, 0), el(0x86, kind), uint(0x23e383, Math.round((video.frameTicks / video.timescale) * 1e9)), video.description && kind === 'V_AV1' ? el(0x63a2, video.description) : [],
        el(0xe0, uint(0xb0, video.width), uint(0xba, video.height), c ? el(0x55b0, uint(0x55b1, c.matrix), uint(0x55b9, c.fullRange ? 2 : 1), uint(0x55ba, c.transfer), uint(0x55bb, c.primaries)) : [])));
    }
    if (audio) tracks.push(el(0xae, uint(0xd7, 2), uint(0x73c5, 2), uint(0x83, 2), uint(0x9c, 0), el(0x86, 'A_OPUS'), el(0x63a2, audio.description), uint(0x56aa, Math.round((audio.priming / audio.sampleRate) * 1e9)), uint(0x56bb, 80_000_000), el(0xe1, double(0xb5, audio.sampleRate), uint(0x9f, audio.channels))));
    await this.sink.append(el(0x1654ae6b, tracks));
  }
  private async flush(): Promise<void> {
    if (!this.cluster) return;
    await this.sink.append(el(0x1f43b675, uint(0xe7, this.cluster.start), this.cluster.blocks));
    this.cluster = null;
  }
  private async block(track: 0 | 1, p: EncodedPacket, time: number, discardNs = 0): Promise<void> {
    if (!this.cluster || (track === 0 && p.key) || time - this.cluster.start > 5000) {
      if (this.cluster) { await this.flush(); }
      this.cues.push({ time, position: this.sink.position - this.dataAt });
      this.cluster = { start: time, blocks: [] };
    }
    const head = [0x81 + track, u16((time - this.cluster.start) & 0xffff)];
    this.cluster.blocks.push(discardNs ? el(0xa0, el(0xa1, head, 0, p.data), el(0x75a2, u64(discardNs))) : el(0xa3, head, p.key ? 0x80 : 0, p.data));
  }
  protected async emit(track: 0 | 1, p: EncodedPacket): Promise<void> {
    await (this.started ??= this.start());
    if (track === 0) { this.endMs = Math.max(this.endMs, (p.pts + p.duration) / 1000); await this.block(0, p, Math.round(p.pts / 1000)); return; }
    // 最后一个音频包要标注丢弃量，因此总留一个待写
    if (this.held) await this.block(1, this.held.packet, this.held.time);
    this.held = { packet: p, time: Math.round(this.audioDone / 48) };
    this.audioDone += Math.round((p.duration * 48000) / 1e6);
  }
  protected async end(audioSamples: number): Promise<void> {
    await (this.started ??= this.start());
    if (this.held && this.o.audio) {
      const extra = this.audioDone - this.o.audio.priming - audioSamples;
      await this.block(1, this.held.packet, this.held.time, extra > 0 ? Math.round((Math.min(extra, 959) / 48000) * 1e9) : 0);
      this.endMs = Math.max(this.endMs, audioSamples / 48);
    }
    await this.flush();
    const cuesAt = this.sink.position, track = this.o.video ? 1 : 2;
    await this.sink.append(el(0x1c53bb6b, this.cues.map((c) => el(0xbb, uint(0xb3, c.time), el(0xb7, uint(0xf7, track), uint(0xf1, c.position))))));
    const infoSize = this.info(0).length, seek = (id: number, at: number) => el(0x4dbb, el(0x53ab, ebmlId(id)), uint(0x53ac, at - this.dataAt));
    const head = el(0x114d9b74, seek(0x1549a966, this.infoAt), seek(0x1654ae6b, this.infoAt + infoSize), seek(0x1c53bb6b, cuesAt)), rest = 100 - head.length;
    // 用不下时保留空位，仅影响快速跳转
    if (rest === 0 || rest >= 9) await this.sink.patch(this.seekAt, flatten([head, rest ? [0xec, ebmlSize(rest - 9)] : []]));
    await this.sink.patch(this.infoAt, this.info(this.endMs));
    await this.sink.patch(this.segmentAt + 4, flatten([ebmlSize(this.sink.position - this.dataAt)]));
  }
}
