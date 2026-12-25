import { BlobReader, av1Codec, avcCodec, hevcCodec, isVpxKey, parseAac, vp9FromFrame, vpxColor } from './reader.ts';
import { PacketList, estimateFps, packetsEnd, type AudioTrack, type MediaInfo, type PcmFormat, type VideoTrack } from './types.ts';

const ID = {
  ebml: 0x1a45dfa3, segment: 0x18538067, info: 0x1549a966, scale: 0x2ad7b1, tracks: 0x1654ae6b, entry: 0xae, cluster: 0x1f43b675, clusterTime: 0xe7,
  simple: 0xa3, group: 0xa0, block: 0xa1, blockDuration: 0x9b, reference: 0xfb, additions: 0x75a1,
} as const;
const CONTAINERS = new Set<number>([ID.segment, ID.cluster, ID.group]);

interface Element { id: number; start: number; size: number }
function vint(d: Uint8Array, at: number, keepMarker: boolean): { value: number; length: number; unknown: boolean } | null {
  const first = d[at];
  if (!first) return null;
  const length = Math.clz32(first) - 23;
  if (at + length > d.length) return null;
  let value = keepMarker ? first : first & (0xff >> length), ones = (first | (0xff << (8 - length) & 0xff)) === 0xff && (first & (0xff >> length)) === 0xff >> length;
  for (let i = 1; i < length; i++) { value = value * 256 + d[at + i]!; if (d[at + i] !== 0xff) ones = false; }
  return { value, length, unknown: ones };
}
function* children(d: Uint8Array): Generator<Element> {
  for (let at = 0; at < d.length;) {
    const id = vint(d, at, true), size = id && vint(d, at + id.length, false);
    if (!id || !size) return;
    const start = at + id.length + size.length;
    yield { id: id.value, start, size: size.value };
    at = start + size.value;
  }
}
const uint = (d: Uint8Array): number => d.reduce((v, b) => v * 256 + b, 0);
const float = (d: Uint8Array<ArrayBuffer>): number => { const v = new DataView(d.buffer, d.byteOffset, d.length); return d.length === 8 ? v.getFloat64(0) : d.length === 4 ? v.getFloat32(0) : 0; };

interface RawTrack {
  number: number; type: number; codec: string; private: Uint8Array<ArrayBuffer> | null; defaultDuration: number; delay: number;
  width: number; height: number; displayWidth: number; displayHeight: number; roll: number;
  sampleRate: number; channels: number; bits: number; list: PacketList; first: number;
  alpha: boolean; color: VideoColorSpaceInit;
}
/** 颜色信息的编号（ISO/IEC 23001-8）→ WebCodecs 的名称；没列出的当作未注明 */
const MATRIX: Record<number, VideoMatrixCoefficients> = { 0: 'rgb', 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020-ncl' as VideoMatrixCoefficients };
const PRIMARIES: Record<number, VideoColorPrimaries> = { 1: 'bt709', 5: 'bt470bg', 6: 'smpte170m', 9: 'bt2020' as VideoColorPrimaries, 12: 'smpte432' as VideoColorPrimaries };
const TRANSFER: Record<number, VideoTransferCharacteristics> = { 1: 'bt709', 6: 'smpte170m', 8: 'linear' as VideoTransferCharacteristics, 13: 'iec61966-2-1', 16: 'pq' as VideoTransferCharacteristics, 18: 'hlg' as VideoTransferCharacteristics };
function parseTrack(d: Uint8Array<ArrayBuffer>): RawTrack {
  const t: RawTrack = { number: 0, type: 0, codec: '', private: null, defaultDuration: 0, delay: 0, width: 0, height: 0, displayWidth: 0, displayHeight: 0, roll: 0, sampleRate: 8000, channels: 1, bits: 16, list: new PacketList(), first: -1, alpha: false, color: {} };
  const visit = (data: Uint8Array<ArrayBuffer>) => {
    for (const e of children(data)) {
      const body = data.slice(e.start, e.start + e.size);
      switch (e.id) {
        case 0xd7: t.number = uint(body); break;
        case 0x83: t.type = uint(body); break;
        case 0x86: t.codec = new TextDecoder().decode(body).replace(/\0+$/, ''); break;
        case 0x63a2: t.private = body; break;
        case 0x23e383: t.defaultDuration = uint(body) / 1000; break;
        case 0x56aa: t.delay = uint(body) / 1000; break;
        case 0xe0: case 0xe1: case 0x7670: case 0x55b0: visit(body); break;
        case 0xb0: t.width = uint(body); break;
        case 0xba: t.height = uint(body); break;
        case 0x54b0: t.displayWidth = uint(body); break;
        case 0x54ba: t.displayHeight = uint(body); break;
        case 0x53c0: t.alpha = uint(body) === 1; break;
        case 0x55b1: { const v = MATRIX[uint(body)]; if (v) t.color.matrix = v; break; }
        case 0x55b9: { const v = uint(body); if (v === 1 || v === 2) t.color.fullRange = v === 2; break; }
        case 0x55ba: { const v = TRANSFER[uint(body)]; if (v) t.color.transfer = v; break; }
        case 0x55bb: { const v = PRIMARIES[uint(body)]; if (v) t.color.primaries = v; break; }
        case 0x7675: t.roll = float(body); break;
        case 0xb5: t.sampleRate = Math.max(t.sampleRate, float(body)); break;
        case 0x78b5: t.sampleRate = Math.max(t.sampleRate, float(body)); break;
        case 0x9f: t.channels = uint(body); break;
        case 0x6264: t.bits = uint(body); break;
      }
    }
  };
  t.sampleRate = 0;
  visit(d);
  return t;
}

/** Opus 包自带时长信息（微秒） */
function opusDuration(d: Uint8Array): number {
  const toc = d[0] ?? 0, config = toc >> 3, count = toc & 3;
  const frame = config < 12 ? [10000, 20000, 40000, 60000][config & 3]! : config < 16 ? [10000, 20000][config & 1]! : [2500, 5000, 10000, 20000][config & 3]!;
  return frame * (count === 0 ? 1 : count === 3 ? (d[1] ?? 1) & 63 : 2);
}
/** 该编码每包固定的时长（微秒）；不固定时为 0 */
function fixedDuration(t: RawTrack): number {
  const p = t.private;
  if (t.codec.startsWith('A_AAC') && p) { const a = parseAac(p); return ((a.codec === 'mp4a.40.2' ? 1024 : 2048) / a.sampleRate) * 1e6; }
  if (t.codec === 'A_MPEG/L3') return ((t.sampleRate >= 32000 ? 1152 : 576) / t.sampleRate) * 1e6;
  if (t.codec === 'A_FLAC' && p && p.length > 12 && p[8] === p[10] && p[9] === p[11]) return (((p[8]! << 8) | p[9]!) / t.sampleRate) * 1e6;
  return 0;
}
/** 容器的时间戳只到毫秒，连续的声音包据此拼接会有细小错位。用包的真实时长重新推算，遇到真正的间断再重新对齐 */
function smooth(pts: Float64Array, duration: Float64Array): void {
  for (let start = 0; start < pts.length;) {
    let at = pts[start]!, end = start, drift = 0;
    const exact: number[] = [];
    while (end < pts.length && Math.abs(pts[end]! - at) < 4000) { exact.push(at); drift += pts[end]! - at; at += duration[end]!; end++; }
    exact.forEach((x, i) => { pts[start + i] = x + drift / exact.length; });
    start = end;
  }
}

/** 索引需扫过全部数据块；读取按大块顺序进行，速度接近磁盘带宽 */
export async function demuxMatroska(blob: Blob): Promise<MediaInfo | null> {
  const reader = new BlobReader(blob, 4 << 20);
  const tracks = new Map<number, RawTrack>();
  let scale = 1000, clusterTime = 0, group: { track: RawTrack; index: number } | null = null;
  const addBlock = async (at: number, size: number, simple: boolean) => {
    const head = await reader.read(at, Math.min(size, 1024)), number = vint(head, 0, false);
    const t = number && tracks.get(number.value);
    if (!t || !number) return;
    let p = number.length;
    const relative = ((head[p]! << 8) | head[p + 1]!) << 16 >> 16, flags = head[p + 2]!, lacing = (flags >> 1) & 3;
    p += 3;
    const pts = (clusterTime + relative) * scale - t.delay, key = simple ? (flags & 0x80) !== 0 : true;
    const sizes: number[] = [];
    if (lacing) {
      const frames = head[p++]! + 1;
      if (lacing === 1) for (let i = 1; i < frames; i++) { let s = 0, b: number; do { b = head[p++]!; s += b; } while (b === 255); sizes.push(s); }
      else if (lacing === 3) {
        let previous = 0;
        for (let i = 1; i < frames; i++) { const x = vint(head, p, false)!; p += x.length; previous = i === 1 ? x.value : previous + x.value - (2 ** (7 * x.length - 1) - 1); sizes.push(previous); }
      } else for (let i = 1; i < frames; i++) sizes.push((size - p) / frames);
      sizes.push(size - p - sizes.reduce((a, b) => a + b, 0));
    } else sizes.push(size - p);
    if (t.first < 0) t.first = at + p;
    let offset = at + p;
    const fixed = fixedDuration(t);
    let time = pts;
    for (const s of sizes) {
      const from = offset - at, length = t.codec === 'A_OPUS' && from + 2 <= head.length ? opusDuration(head.subarray(from)) : fixed || t.defaultDuration;
      t.list.push(offset, s, time, length, key);
      offset += s; time += length;
    }
    group = simple ? null : { track: t, index: t.list.count - 1 };
  };
  const late: { track: RawTrack; index: number; duration?: number; delta?: boolean }[] = [];
  /** 透明通道的数据，按画面数据包的序号记 */
  const alphas = new Map<RawTrack, { index: number; offset: number; size: number; key: boolean; codec: string }[]>();
  const addAlpha = async (at: number, size: number) => {
    const g = group;
    if (!g?.track.alpha || (g.track.codec !== 'V_VP8' && g.track.codec !== 'V_VP9')) return;
    const d = await reader.read(at, size), vp8 = g.track.codec === 'V_VP8';
    for (const more of children(d)) {
      if (more.id !== 0xa6) continue;
      let id = 1, data: Element | null = null;
      const inner = d.subarray(more.start, more.start + more.size);
      for (const e of children(inner)) { if (e.id === 0xee) id = uint(inner.subarray(e.start, e.start + e.size)); if (e.id === 0xa5) data = e; }
      // 编号 1 才是透明通道，其余是 HDR 动态元数据等
      if (id !== 1 || !data?.size) continue;
      const head = inner.subarray(data.start, data.start + 16), list = alphas.get(g.track) ?? [];
      list.push({ index: g.index, offset: at + more.start + data.start, size: data.size, key: isVpxKey(vp8, head), codec: list.length ? '' : vp8 ? 'vp8' : vp9FromFrame(head) });
      alphas.set(g.track, list);
    }
  };
  let sawSegment = false;
  for (let at = 0; at + 2 <= blob.size;) {
    const head = await reader.read(at, 16), id = vint(head, 0, true), size = id && vint(head, id.length, false);
    if (!id || !size) { if (!sawSegment) return null; break; }
    const start = at + id.length + size.length;
    if (at === 0 && id.value !== ID.ebml) return null;
    if (id.value === ID.segment) sawSegment = true;
    // 进入容器而非跳过，直播录制的未知长度也能处理
    if (CONTAINERS.has(id.value)) { at = start; continue; }
    if (size.unknown) break;
    const body = async () => (await reader.read(start, size.value)).slice();
    switch (id.value) {
      case ID.info: { const d = await body(); for (const e of children(d)) if (e.id === ID.scale) scale = uint(d.subarray(e.start, e.start + e.size)) / 1000; break; }
      case ID.tracks: { const d = await body(); for (const e of children(d)) if (e.id === ID.entry) { const t = parseTrack(d.slice(e.start, e.start + e.size)); if (!tracks.has(t.number)) tracks.set(t.number, t); } break; }
      case ID.clusterTime: clusterTime = uint(await body()); break;
      case ID.simple: await addBlock(start, size.value, true); break;
      case ID.block: await addBlock(start, size.value, false); break;
      case ID.blockDuration: { const g = group as { track: RawTrack; index: number } | null; if (g) late.push({ ...g, duration: uint(await body()) * scale }); break; }
      case ID.additions: await addAlpha(start, size.value); break;
      case ID.reference: { const g = group as { track: RawTrack; index: number } | null; if (g) late.push({ ...g, delta: true }); break; }
    }
    at = start + size.value;
  }

  let video: VideoTrack | null = null, audio: AudioTrack | null = null;
  const unsupported: string[] = [], unsupportedAudio: string[] = [];
  for (const t of tracks.values()) {
    if (!t.list.count || (t.type !== 1 && t.type !== 2)) continue;
    const packets = t.list.done(), p = t.private;
    for (const l of late) if (l.track === t) { if (l.duration !== undefined) packets.duration[l.index] = l.duration; if (l.delta) packets.key[l.index] = 0; }
    // 未标时长的帧用到下一帧的间隔补齐
    const order = Array.from(packets.pts.keys()).sort((a, b) => packets.pts[a]! - packets.pts[b]!);
    for (let i = 0; i < order.length; i++) if (!packets.duration[order[i]!]) packets.duration[order[i]!] = i + 1 < order.length ? packets.pts[order[i + 1]!]! - packets.pts[order[i]!]! : i ? packets.duration[order[i - 1]!]! : 0;
    if (t.type === 2 && (t.codec === 'A_OPUS' || fixedDuration(t))) smooth(packets.pts, packets.duration);
    const durationMs = packetsEnd(packets) / 1000;
    if (t.type === 1 && !video) {
      const first = async () => (await reader.read(t.first, 16)).slice();
      const codec = t.codec === 'V_VP8' ? 'vp8' : t.codec === 'V_VP9' ? vp9FromFrame(await first()) : t.codec === 'V_AV1' && p ? av1Codec(p) : t.codec === 'V_MPEG4/ISO/AVC' && p ? avcCodec(p) : t.codec === 'V_MPEGH/ISO/HEVC' && p ? hevcCodec(p) : null;
      if (!codec) { unsupported.push(t.codec.replace(/^V_/, '')); continue; }
      const rotation = (((Math.round(-t.roll / 90) * 90) % 360) + 360) % 360 as VideoTrack['rotation'], turned = rotation % 180 !== 0;
      const ratio = t.displayWidth && t.displayHeight ? t.displayWidth / t.displayHeight : t.width / t.height, w = Math.round(t.height * ratio);
      video = { kind: 'video', codec, description: codec.startsWith('avc') || codec.startsWith('hvc') ? p : null, packets, durationMs, codedWidth: t.width, codedHeight: t.height, width: turned ? t.height : w, height: turned ? w : t.height, rotation, fps: estimateFps(packets), ...(t.color.matrix ? { color: t.color } : {}) };
      const list = alphas.get(t);
      if (list) {
        if (!t.color.matrix) video.color = { ...vpxColor(codec === 'vp8', await first()), ...t.color };
        const alpha = (video.alpha = { codec: list[0]!.codec, offset: new Float64Array(packets.count), size: new Uint32Array(packets.count), key: new Uint8Array(packets.count) });
        for (const a of list) { alpha.offset[a.index] = a.offset; alpha.size[a.index] = a.size; alpha.key[a.index] = a.key ? 1 : 0; }
      }
    }
    if (t.type === 2 && !audio) {
      const base = { kind: 'audio' as const, packets, durationMs, sampleRate: t.sampleRate || 8000, channels: t.channels, description: p, pcm: null as PcmFormat | null };
      if (t.codec.startsWith('A_AAC') && p) { const a = parseAac(p); audio = { ...base, ...a }; }
      else if (t.codec === 'A_OPUS' && p) audio = { ...base, codec: 'opus', sampleRate: 48000 };
      else if (t.codec === 'A_VORBIS' && p) audio = { ...base, codec: 'vorbis' };
      else if (t.codec === 'A_FLAC' && p) audio = { ...base, codec: 'flac' };
      else if (t.codec === 'A_MPEG/L3') audio = { ...base, codec: 'mp3', description: null };
      else if (t.codec.startsWith('A_PCM')) audio = { ...base, codec: 'pcm', description: null, pcm: { bits: t.bits as PcmFormat['bits'], float: t.codec.includes('FLOAT'), bigEndian: t.codec.endsWith('BIG'), unsigned: t.bits === 8 } };
      else { const name = t.codec.replace(/^A_/, ''); unsupported.push(name); unsupportedAudio.push(name); }
    }
  }
  return { container: 'matroska', video, audio, unsupported, unsupportedAudio };
}
