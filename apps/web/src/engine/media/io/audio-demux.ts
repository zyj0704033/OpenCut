import { BlobReader, fourcc } from './reader.ts';
import { PacketList, packetsEnd, type AudioTrack, type MediaInfo, type PcmFormat } from './types.ts';

const asInfo = (container: MediaInfo['container'], audio: AudioTrack | null, unsupported: string[] = []): MediaInfo => ({ container, video: null, audio, unsupported, unsupportedAudio: unsupported });

export async function demuxWav(blob: Blob): Promise<MediaInfo | null> {
  const reader = new BlobReader(blob, 1 << 16);
  const head = await reader.read(0, 12);
  if (head.length < 12 || !['RIFF', 'RF64'].includes(fourcc(head, 0)) || fourcc(head, 8) !== 'WAVE') return null;
  let format: { tag: number; channels: number; rate: number; bits: number } | null = null, large = 0;
  for (let at = 12; at + 8 <= blob.size;) {
    const h = await reader.read(at, 8), id = fourcc(h, 0);
    let size = new DataView(h.buffer, h.byteOffset).getUint32(4, true);
    const body = at + 8;
    if (id === 'ds64') { const d = await reader.read(body, 16); large = Number(new DataView(d.buffer, d.byteOffset).getBigUint64(8, true)); }
    if (id === 'fmt ') {
      const d = await reader.read(body, Math.min(size, 40)), v = new DataView(d.buffer, d.byteOffset);
      format = { tag: v.getUint16(0, true), channels: v.getUint16(2, true), rate: v.getUint32(4, true), bits: v.getUint16(14, true) };
      if (format.tag === 0xfffe && d.length >= 26) format.tag = v.getUint16(24, true);
    }
    if (id === 'data' && format) {
      const { tag, channels, rate, bits } = format;
      if (size === 0xffffffff) size = large || blob.size - body;
      size = Math.min(size, blob.size - body);
      if ((tag !== 1 && tag !== 3) || !channels || !rate) return asInfo('wav', null, [tag === 2 ? 'ADPCM' : `WAV ${tag}`]);
      const frameBytes = channels * (bits >> 3), total = Math.floor(size / frameBytes), list = new PacketList();
      for (let i = 0; i < total; i += rate) { const n = Math.min(rate, total - i); list.push(body + i * frameBytes, n * frameBytes, (i / rate) * 1e6, (n / rate) * 1e6, true); }
      return asInfo('wav', { kind: 'audio', codec: 'pcm', description: null, packets: list.done(), durationMs: (total / rate) * 1000, sampleRate: rate, channels, pcm: { bits: bits as PcmFormat['bits'], float: tag === 3, bigEndian: false, unsigned: bits === 8 } });
    }
    at = body + size + (size & 1);
  }
  return null;
}

const BITRATES = [[0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]] as const;
function mp3Header(d: Uint8Array, at: number): { size: number; samples: number; rate: number; channels: number; side: number } | null {
  if (d[at] !== 0xff || (d[at + 1]! & 0xe0) !== 0xe0) return null;
  const version = (d[at + 1]! >> 3) & 3, layer = (d[at + 1]! >> 1) & 3, bitrate = d[at + 2]! >> 4, index = (d[at + 2]! >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || index === 3) return null;
  const first = version === 3, rate = [44100, 48000, 32000][index]! / (first ? 1 : version === 2 ? 2 : 4), samples = first ? 1152 : 576;
  const channels = d[at + 3]! >> 6 === 3 ? 1 : 2;
  return { rate, samples, channels, size: Math.floor(((samples / 8) * BITRATES[first ? 0 : 1][bitrate]! * 1000) / rate) + ((d[at + 2]! >> 1) & 1), side: first ? (channels === 1 ? 17 : 32) : channels === 1 ? 9 : 17 };
}
/** 逐帧建立索引。扣除编码器延迟（LAME 标签），使起点与原声一致 */
export async function demuxMp3(blob: Blob): Promise<MediaInfo | null> {
  const reader = new BlobReader(blob, 1 << 20);
  let at = 0;
  const tag = await reader.read(0, 10);
  if (tag.length === 10 && fourcc(tag, 0).startsWith('ID3')) at = 10 + ((tag[6]! << 21) | (tag[7]! << 14) | (tag[8]! << 7) | tag[9]!) + (tag[5]! & 0x10 ? 10 : 0);
  // 首帧须连续两帧校验通过，避免误认其他文件
  const probe = (await reader.read(at, 65536)).slice();
  let skip = -1;
  for (let i = 0; i + 4 < probe.length; i++) { const h = mp3Header(probe, i); if (h && (i + h.size + 4 > probe.length || mp3Header(probe, i + h.size))) { skip = i; break; } }
  if (skip < 0) return null;
  at += skip;
  const first = mp3Header(probe, skip)!, list = new PacketList();
  const mark = skip + 4 + first.side, name = mark + 4 < probe.length ? fourcc(probe, mark) : '';
  let delay = 0, padding = 0;
  if (name === 'Xing' || name === 'Info') {
    const flags = probe[mark + 7]!, lame = mark + 8 + (flags & 1 ? 4 : 0) + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
    if (/^(LAME|Lavf|Lavc)/.test(fourcc(probe, lame))) { delay = (probe[lame + 21]! << 4) | (probe[lame + 22]! >> 4); padding = ((probe[lame + 22]! & 15) << 8) | probe[lame + 23]!; delay += 529; padding = Math.max(0, padding - 529); }
    at += first.size;
  } else if (skip + 40 < probe.length && fourcc(probe, skip + 36) === 'VBRI') at += first.size;
  let samples = -delay;
  for (let misses = 0; at + 4 <= blob.size;) {
    const h = mp3Header(await reader.read(at, 4), 0);
    if (!h) { at++; if (++misses > 65536) break; continue; }
    if (at + h.size > blob.size + 1) break;
    misses = 0;
    list.push(at, Math.min(h.size, blob.size - at), (samples / first.rate) * 1e6, (h.samples / first.rate) * 1e6, true);
    samples += h.samples; at += h.size;
  }
  if (!list.count) return null;
  const packets = list.done();
  return asInfo('mp3', { kind: 'audio', codec: 'mp3', description: null, packets, durationMs: packetsEnd(packets) / 1000 - (padding / first.rate) * 1000, sampleRate: first.rate, channels: first.channels, pcm: null });
}
