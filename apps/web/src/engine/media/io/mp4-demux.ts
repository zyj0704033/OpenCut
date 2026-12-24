import { BlobReader, av1Codec, avcCodec, fourcc, hevcCodec, parseAac, vp9Codec } from './reader.ts';
import { PacketList, estimateFps, packetsEnd, type AudioTrack, type MediaInfo, type PcmFormat, type VideoTrack } from './types.ts';

interface Box { type: string; start: number; end: number }
type View = { d: Uint8Array<ArrayBuffer>; v: DataView };

function* boxes({ d, v }: View, from: number, to: number): Generator<Box> {
  for (let at = from; at + 8 <= to;) {
    let size = v.getUint32(at), head = 8;
    if (size === 1) { if (at + 16 > to) return; size = Number(v.getBigUint64(at + 8)); head = 16; }
    if (size === 0) size = to - at;
    if (size < head) return;
    yield { type: fourcc(d, at + 4), start: at + head, end: Math.min(to, at + size) };
    at += size;
  }
}
const child = (view: View, box: Box, type: string, skip = 0): Box | undefined => { for (const b of boxes(view, box.start + skip, box.end)) if (b.type === type) return b; return undefined; };
const path = (view: View, box: Box, ...types: string[]): Box | undefined => types.reduce<Box | undefined>((b, t) => b && child(view, b, t), box);

interface Entry { codec: string; description: Uint8Array<ArrayBuffer> | null; video?: { width: number; height: number; par: number }; audio?: { sampleRate: number; channels: number; pcm: PcmFormat | null } }

/** MPEG-4 描述符：找出 DecoderSpecificInfo 与 objectType */
function parseEsds(d: Uint8Array<ArrayBuffer>): { type: number; info: Uint8Array<ArrayBuffer> | null } {
  let at = 4, type = 0;
  while (at < d.length) {
    const tag = d[at++]!;
    let size = 0, b: number;
    do { b = d[at++] ?? 0; size = (size << 7) | (b & 0x7f); } while (b & 0x80);
    if (tag === 3) { const flags = d[at + 2]!; at += 3 + (flags & 0x80 ? 2 : 0) + (flags & 0x20 ? 2 : 0); if (flags & 0x40) at += d[at]! + 1; }
    else if (tag === 4) { type = d[at]!; at += 13; }
    else if (tag === 5) return { type, info: d.slice(at, at + size) };
    else at += size;
  }
  return { type, info: null };
}

function parseEntry(view: View, stsd: Box): Entry | string {
  const { d, v } = view, [box] = boxes(view, stsd.start + 8, stsd.end);
  if (!box) return '未知';
  const { type, start } = box, bytes = (b: Box) => d.slice(b.start, b.end);
  const video = () => {
    const width = v.getUint16(start + 24), height = v.getUint16(start + 26), pasp = child(view, box, 'pasp', 78);
    const h = pasp ? v.getUint32(pasp.start) : 1, w = pasp ? v.getUint32(pasp.start + 4) : 1;
    return { width, height, par: h && w ? h / w : 1 };
  };
  const config = (name: string, skip = 78) => child(view, box, name, skip);
  if (['avc1', 'avc3'].includes(type)) { const c = config('avcC'); return c ? { codec: avcCodec(bytes(c)), description: bytes(c), video: video() } : 'H.264'; }
  if (['hvc1', 'hev1', 'dvh1', 'dvhe'].includes(type)) { const c = config('hvcC'); return c ? { codec: hevcCodec(bytes(c)), description: bytes(c), video: video() } : 'HEVC'; }
  if (type === 'av01') { const c = config('av1C'); return c ? { codec: av1Codec(bytes(c)), description: null, video: video() } : 'AV1'; }
  if (type === 'vp08') return { codec: 'vp8', description: null, video: video() };
  if (type === 'vp09') { const c = config('vpcC'); return { codec: c ? vp9Codec(d[c.start + 4]!, d[c.start + 6]! >> 4) : vp9Codec(0, 8), description: null, video: video() }; }
  if (['apch', 'apcn', 'apcs', 'apco', 'ap4h', 'ap4x'].includes(type)) return 'ProRes';
  if (v.byteLength < start + 28) return type;

  // 音频：QuickTime 第 1、2 版描述有附加字段
  const version = v.getUint16(start + 8);
  let channels = v.getUint16(start + 16), bits = v.getUint16(start + 18), sampleRate = v.getUint32(start + 24) / 65536, skip = 28, flags = 0;
  if (version === 1) skip = 44;
  if (version === 2) { skip = 64; sampleRate = v.getFloat64(start + 32); channels = v.getUint32(start + 40); bits = v.getUint32(start + 48); flags = v.getUint32(start + 52); }
  const wave = child(view, box, 'wave', skip), find = (name: string) => child(view, box, name, skip) ?? (wave && child(view, wave, name));
  const pcm = (format: { bits: number; float?: boolean; bigEndian?: boolean; unsigned?: boolean }): Entry => ({ codec: 'pcm', description: null, audio: { sampleRate, channels, pcm: { float: false, bigEndian: false, unsigned: false, ...format } as PcmFormat } });
  const enda = find('enda'), little = enda ? v.getUint16(enda.start) === 1 : false;
  switch (type) {
    case 'mp4a': case '.mp3': {
      const e = find('esds');
      const esds = e ? parseEsds(bytes(e)) : null;
      if (type === '.mp3' || esds?.type === 0x6b || esds?.type === 0x69) return { codec: 'mp3', description: null, audio: { sampleRate, channels, pcm: null } };
      if (!esds?.info) return 'AAC';
      const aac = parseAac(esds.info);
      return { codec: aac.codec, description: esds.info, audio: { sampleRate: aac.sampleRate, channels: aac.channels, pcm: null } };
    }
    case 'Opus': {
      const c = find('dOps');
      if (!c) return 'Opus';
      // dOps 为大端，OpusHead 为小端
      const o = bytes(c), head = new Uint8Array(8 + o.length), hv = new DataView(head.buffer), ov = new DataView(o.buffer);
      head.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64]); head.set(o, 8); head[8] = 1;
      hv.setUint16(10, ov.getUint16(2), true); hv.setUint32(12, ov.getUint32(4), true); hv.setInt16(16, ov.getInt16(8), true);
      return { codec: 'opus', description: head, audio: { sampleRate: 48000, channels: o[1]!, pcm: null } };
    }
    case 'fLaC': {
      const c = find('dfLa');
      if (!c) return 'FLAC';
      const body = d.subarray(c.start + 4, c.end), description = new Uint8Array(4 + body.length);
      description.set([0x66, 0x4c, 0x61, 0x43]); description.set(body, 4);
      // 描述字段装不下高采样率，以 STREAMINFO 为准
      const rate = (body[14]! << 12) | (body[15]! << 4) | (body[16]! >> 4);
      return { codec: 'flac', description, audio: { sampleRate: rate || sampleRate, channels, pcm: null } };
    }
    case 'twos': return pcm({ bits, bigEndian: bits > 8 });
    case 'sowt': return pcm({ bits });
    case 'raw ': return pcm({ bits: 8, unsigned: true });
    case 'in24': return pcm({ bits: 24, bigEndian: !little });
    case 'in32': return pcm({ bits: 32, bigEndian: !little });
    case 'fl32': return pcm({ bits: 32, float: true, bigEndian: !little });
    case 'fl64': return pcm({ bits: 64, float: true, bigEndian: !little });
    case 'lpcm': return pcm({ bits, float: (flags & 1) !== 0, bigEndian: (flags & 2) !== 0 });
    case 'ipcm': case 'fpcm': { const c = find('pcmC'); return pcm({ bits: c ? d[c.start + 5]! : bits, float: type === 'fpcm', bigEndian: c ? !(d[c.start + 4]! & 1) : true }); }
    default: return { 'ac-3': 'AC-3', 'ec-3': 'E-AC-3', alac: 'ALAC', dtsc: 'DTS' }[type] ?? type.trim();
  }
}

interface RawTrack { id: number; handler: string; timescale: number; entry: Entry | string; rotation: 0 | 90 | 180 | 270; list: PacketList; shift: number; limit: number; decodeTime: number; defaults: { duration: number; size: number; flags: number } }

/** 编辑列表：返回「媒体时刻 → 显示时刻」的平移（微秒）与显示时长上限 */
function parseEdits(view: View, trak: Box, movieScale: number, timescale: number): { shift: number; limit: number } {
  const { v } = view, elst = path(view, trak, 'edts', 'elst');
  if (!elst) return { shift: 0, limit: Infinity };
  const wide = v.getUint8(elst.start) === 1, count = v.getUint32(elst.start + 4), step = wide ? 20 : 12;
  let delay = 0;
  for (let i = 0; i < count; i++) {
    const at = elst.start + 8 + i * step;
    if (at + step > elst.end) break;
    const duration = wide ? Number(v.getBigUint64(at)) : v.getUint32(at), media = wide ? Number(v.getBigInt64(at + 8)) : v.getInt32(at + 4);
    if (media < 0) { delay += (duration / movieScale) * 1e6; continue; }
    return { shift: delay - (media / timescale) * 1e6, limit: duration > 0 ? delay + (duration / movieScale) * 1e6 : Infinity };
  }
  return { shift: delay, limit: Infinity };
}

/** 数小时的素材有几十万个包，每忙十几毫秒就让一让，界面不卡 */
const SLICE_MS = 12;
async function readTables(view: View, stbl: Box, t: RawTrack, fileSize: number): Promise<void> {
  const { v } = view, get = (n: string) => child(view, stbl, n);
  const stsz = get('stsz') ?? get('stz2'), stsc = get('stsc'), stco = get('stco') ?? get('co64'), stts = get('stts'), ctts = get('ctts'), stss = get('stss');
  if (!stsz || !stsc || !stco || !stts) return;
  const small = stsz.type === 'stz2', bits = small ? v.getUint8(stsz.start + 7) : 32, fixed = small ? 0 : v.getUint32(stsz.start + 4);
  // 损坏或恶意的文件会写出几十亿的条数：不超过表里装得下、文件里放得下的数量
  const room = (box: Box, skip: number, bytes: number) => Math.floor((box.end - box.start - skip) / bytes);
  const total = Math.min(v.getUint32(stsz.start + 8), fixed ? Math.ceil(fileSize / fixed) : room(stsz, 12, bits / 8));
  const sizeOf = (i: number) => fixed || (bits === 32 ? v.getUint32(stsz.start + 12 + i * 4) : bits === 16 ? v.getUint16(stsz.start + 12 + i * 2) : bits === 8 ? v.getUint8(stsz.start + 12 + i) : (v.getUint8(stsz.start + 12 + (i >> 1)) >> (i & 1 ? 0 : 4)) & 15);
  const wide = stco.type === 'co64', chunks = Math.min(v.getUint32(stco.start + 4), room(stco, 8, wide ? 8 : 4)), chunkAt = (i: number) => (wide ? Number(v.getBigUint64(stco.start + 8 + i * 8)) : v.getUint32(stco.start + 8 + i * 4));
  const groups = Math.min(v.getUint32(stsc.start + 4), room(stsc, 8, 12)), groupAt = (g: number, field: number) => v.getUint32(stsc.start + 8 + g * 12 + field * 4);
  const us = 1e6 / t.timescale, runs = Math.min(v.getUint32(stts.start + 4), room(stts, 8, 8));
  const pcm = typeof t.entry === 'object' ? t.entry.audio?.pcm : null;
  if (pcm && typeof t.entry === 'object') {
    // 每个采样点一条记录会有上千万条，按块合并
    const frameBytes = (pcm.bits / 8) * t.entry.audio!.channels, rate = t.entry.audio!.sampleRate;
    for (let c = 0, g = 0, at = 0; c < chunks; c++) {
      while (g + 1 < groups && groupAt(g + 1, 0) <= c + 1) g++;
      const frames = groupAt(g, 1);
      t.list.push(chunkAt(c), frames * frameBytes, (at / rate) * 1e6, (frames / rate) * 1e6, true);
      at += frames;
    }
    return;
  }
  const sync = new Set<number>();
  if (stss) for (let i = 0, n = Math.min(v.getUint32(stss.start + 4), room(stss, 8, 4)); i < n; i++) sync.add(v.getUint32(stss.start + 8 + i * 4) - 1);
  const signed = ctts && v.getUint8(ctts.start) === 1, offsets = ctts ? Math.min(v.getUint32(ctts.start + 4), room(ctts, 8, 8)) : 0;
  let until = performance.now() + SLICE_MS;
  let run = 0, left = runs ? v.getUint32(stts.start + 8) : 0, dts = 0, off = 0, offLeft = offsets ? v.getUint32(ctts!.start + 8) : 0;
  for (let c = 0, g = 0, i = 0; c < chunks && i < total; c++) {
    if ((c & 63) === 0 && performance.now() > until) { await new Promise((r) => setTimeout(r)); until = performance.now() + SLICE_MS; }
    while (g + 1 < groups && groupAt(g + 1, 0) <= c + 1) g++;
    let at = chunkAt(c);
    for (let k = groupAt(g, 1); k > 0 && i < total; k--, i++) {
      while (left === 0 && run + 1 < runs) left = v.getUint32(stts.start + 8 + ++run * 8);
      const delta = v.getUint32(stts.start + 12 + run * 8);
      left--;
      let composition = 0;
      if (offsets) {
        while (offLeft === 0 && off + 1 < offsets) offLeft = v.getUint32(ctts!.start + 8 + ++off * 8);
        const o = ctts!.start + 12 + off * 8;
        // 不少文件在第 0 版里也写负值
        composition = signed ? v.getInt32(o) : v.getUint32(o) | 0;
        offLeft--;
      }
      const size = sizeOf(i);
      t.list.push(at, size, (dts + composition) * us, delta * us, !stss || sync.has(i));
      at += size; dts += delta;
    }
  }
  t.decodeTime = dts;
}

function readFragment(view: View, moof: Box, base: number, tracks: Map<number, RawTrack>): void {
  const { v } = view;
  let previousEnd = base;
  for (const traf of boxes(view, moof.start, moof.end)) {
    if (traf.type !== 'traf') continue;
    const tfhd = child(view, traf, 'tfhd');
    const t = tfhd && tracks.get(v.getUint32(tfhd.start + 4));
    if (!t || !tfhd) continue;
    const flags = v.getUint32(tfhd.start) & 0xffffff;
    let at = tfhd.start + 8, data = flags & 0x020000 ? base : previousEnd;
    let { duration, size, flags: sampleFlags } = t.defaults;
    if (flags & 1) { data = Number(v.getBigUint64(at)); at += 8; }
    if (flags & 2) at += 4;
    if (flags & 8) { duration = v.getUint32(at); at += 4; }
    if (flags & 16) { size = v.getUint32(at); at += 4; }
    if (flags & 32) sampleFlags = v.getUint32(at);
    const tfdt = child(view, traf, 'tfdt');
    if (tfdt) t.decodeTime = v.getUint8(tfdt.start) === 1 ? Number(v.getBigUint64(tfdt.start + 4)) : v.getUint32(tfdt.start + 4);
    let cursor = data;
    const us = 1e6 / t.timescale;
    for (const trun of boxes(view, traf.start, traf.end)) {
      if (trun.type !== 'trun') continue;
      const f = v.getUint32(trun.start) & 0xffffff, fields = [0x100, 0x200, 0x400, 0x800].filter((b) => f & b).length;
      let p = trun.start + 8, first: number | null = null;
      const count = Math.min(v.getUint32(trun.start + 4), fields ? Math.floor((trun.end - p) / (fields * 4)) : 100_000);
      if (f & 1) { cursor = data + v.getInt32(p); p += 4; }
      if (f & 4) { first = v.getUint32(p); p += 4; }
      for (let i = 0; i < count; i++) {
        let d = duration, s = size, fl = i === 0 && first !== null ? first : sampleFlags, cto = 0;
        if (f & 0x100) { d = v.getUint32(p); p += 4; }
        if (f & 0x200) { s = v.getUint32(p); p += 4; }
        if (f & 0x400) { fl = v.getUint32(p); p += 4; }
        if (f & 0x800) { cto = v.getInt32(p); p += 4; }
        t.list.push(cursor, s, (t.decodeTime + cto) * us, d * us, !(fl & 0x10000));
        cursor += s; t.decodeTime += d;
      }
    }
    previousEnd = cursor;
  }
}

export async function demuxMp4(blob: Blob): Promise<MediaInfo | null> {
  const reader = new BlobReader(blob, 1 << 16);
  const load = async (at: number, size: number): Promise<View> => { const d = (await reader.read(at, size)).slice(); return { d, v: new DataView(d.buffer) }; };
  const tracks = new Map<number, RawTrack>();
  const unsupported: string[] = [], unsupportedAudio: string[] = [];
  let fragments = false, found = false;
  for (let at = 0; at + 8 <= blob.size;) {
    const head = await load(at, 16);
    if (head.d.length < 8) break;
    let size = head.v.getUint32(0);
    const type = fourcc(head.d, 4);
    if (size === 1 && head.d.length >= 16) size = Number(head.v.getBigUint64(8));
    if (size === 0) size = blob.size - at;
    if (size < 8) break;
    if (type === 'moov') {
      found = true;
      const view = await load(at, size), moov: Box = { type, start: 8, end: view.d.length };
      const { v } = view, mvhd = child(view, moov, 'mvhd');
      const movieScale = mvhd ? v.getUint32(mvhd.start + (v.getUint8(mvhd.start) === 1 ? 20 : 12)) : 1000;
      for (const trak of boxes(view, moov.start, moov.end)) {
        if (trak.type !== 'trak') continue;
        const tkhd = child(view, trak, 'tkhd'), mdhd = path(view, trak, 'mdia', 'mdhd'), hdlr = path(view, trak, 'mdia', 'hdlr'), stbl = path(view, trak, 'mdia', 'minf', 'stbl'), stsd = stbl && child(view, stbl, 'stsd');
        if (!tkhd || !mdhd || !hdlr || !stbl || !stsd) continue;
        const handler = fourcc(view.d, hdlr.start + 8);
        if (handler !== 'vide' && handler !== 'soun') continue;
        const wide = v.getUint8(tkhd.start) === 1, matrix = tkhd.start + (wide ? 52 : 40);
        const a = v.getInt32(matrix) / 65536, b = v.getInt32(matrix + 4) / 65536;
        const rotation = (((Math.round(Math.atan2(b, a) / (Math.PI / 2)) * 90) % 360) + 360) % 360 as RawTrack['rotation'];
        const timescale = v.getUint32(mdhd.start + (v.getUint8(mdhd.start) === 1 ? 20 : 12)) || 1;
        const t: RawTrack = { id: v.getUint32(tkhd.start + (wide ? 20 : 12)), handler, timescale, rotation, entry: parseEntry(view, stsd), list: new PacketList(), decodeTime: 0, defaults: { duration: 0, size: 0, flags: 0 }, ...parseEdits(view, trak, movieScale, timescale) };
        if (typeof t.entry === 'string') { unsupported.push(t.entry); if (handler === 'soun') unsupportedAudio.push(t.entry); continue; }
        await readTables(view, stbl, t, blob.size);
        tracks.set(t.id, t);
      }
      const mvex = child(view, moov, 'mvex');
      if (mvex) {
        fragments = true;
        for (const trex of boxes(view, mvex.start, mvex.end)) { const t = trex.type === 'trex' && tracks.get(v.getUint32(trex.start + 4)); if (t) t.defaults = { duration: v.getUint32(trex.start + 12), size: v.getUint32(trex.start + 16), flags: v.getUint32(trex.start + 20) }; }
      }
    } else if (type === 'moof' && fragments) {
      const view = await load(at, size);
      readFragment(view, { type, start: 8, end: view.d.length }, at, tracks);
    }
    at += size;
  }
  if (!found) return null;

  let video: VideoTrack | null = null, audio: AudioTrack | null = null;
  for (const t of tracks.values()) {
    if (typeof t.entry === 'string' || !t.list.count) continue;
    const packets = t.list.done(), { entry } = t;
    for (let i = 0; i < packets.count; i++) packets.pts[i]! += t.shift;
    const durationMs = Math.min(packetsEnd(packets), t.limit) / 1000;
    if (entry.video && !video) {
      const { width, height, par } = entry.video, turned = t.rotation % 180 !== 0, w = Math.round(width * par);
      video = { kind: 'video', codec: entry.codec, description: entry.description, packets, durationMs, codedWidth: width, codedHeight: height, width: turned ? height : w, height: turned ? w : height, rotation: t.rotation, fps: estimateFps(packets) };
    }
    if (entry.audio && !audio) audio = { kind: 'audio', codec: entry.codec, description: entry.description, packets, durationMs, ...entry.audio };
  }
  return { container: 'mp4', video, audio, unsupported, unsupportedAudio };
}
