/** 带预读缓存的文件随机读取。大部分访问是顺序的小块，合并成大块可显著减少异步开销。 */
export class BlobReader {
  readonly blob: Blob;
  private readonly window: number;
  private start = 0;
  private data = new Uint8Array(0);
  constructor(blob: Blob, window = 1 << 20) { this.blob = blob; this.window = window; }
  get size(): number { return this.blob.size; }
  /** 已在缓存中则同步返回，否则 null */
  peek(offset: number, length: number): Uint8Array<ArrayBuffer> | null {
    const at = offset - this.start;
    return at >= 0 && at + length <= this.data.length ? this.data.subarray(at, at + length) : null;
  }
  /** 读取一段；超出文件末尾时返回较短的结果。返回值只在下一次读取前有效 */
  async read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    const hit = this.peek(offset, length);
    if (hit) return hit;
    const end = Math.min(this.size, offset + Math.max(length, this.window));
    this.data = new Uint8Array(await this.blob.slice(offset, end).arrayBuffer());
    this.start = offset;
    return this.data.subarray(0, Math.min(length, this.data.length));
  }
}
export const fourcc = (d: Uint8Array, at: number): string => String.fromCharCode(d[at]!, d[at + 1]!, d[at + 2]!, d[at + 3]!);
const hex2 = (n: number) => n.toString(16).padStart(2, '0');

// ---------- 由编码参数得出 WebCodecs 编码字符串 ----------

export const avcCodec = (avcC: Uint8Array): string => `avc1.${hex2(avcC[1]!)}${hex2(avcC[2]!)}${hex2(avcC[3]!)}`;
export function hevcCodec(c: Uint8Array): string {
  const space = ['', 'A', 'B', 'C'][c[1]! >> 6]!, tier = c[1]! & 0x20 ? 'H' : 'L', profile = c[1]! & 0x1f;
  let compat = 0;
  const flags = ((c[2]! << 24) | (c[3]! << 16) | (c[4]! << 8) | c[5]!) >>> 0;
  for (let i = 0; i < 32; i++) if (flags & (2 ** i)) compat = (compat | (1 << (31 - i))) >>> 0;
  const constraints = [...c.subarray(6, 12)];
  while (constraints.length && !constraints[constraints.length - 1]) constraints.pop();
  return ['hvc1', space + profile, compat.toString(16), tier + c[12], ...constraints.map((x) => x.toString(16))].join('.');
}
export function av1Codec(c: Uint8Array): string {
  const profile = c[1]! >> 5, level = c[1]! & 0x1f, tier = c[2]! & 0x80 ? 'H' : 'M', high = c[2]! & 0x40, twelve = c[2]! & 0x20;
  return `av01.${profile}.${String(level).padStart(2, '0')}${tier}.${high ? (twelve ? '12' : '10') : '08'}`;
}
export const vp9Codec = (profile: number, bitDepth: number): string => `vp09.${String(profile).padStart(2, '0')}.51.${String(bitDepth).padStart(2, '0')}`;
/** 从 VP9 关键帧头读出 profile 与位深 */
export function vp9FromFrame(d: Uint8Array): string {
  const b = d[0] ?? 0, profile = ((b >> 5) & 1) | (((b >> 4) & 1) << 1);
  if (profile < 2) return vp9Codec(profile, 8);
  // profile 2/3：标志位、3 字节同步码之后的 1 位表示 10/12 位
  const at = profile === 3 ? 33 : 32;
  return vp9Codec(profile, (d[at >> 3]! >> (7 - (at & 7))) & 1 ? 12 : 10);
}
/** 从 VP9 关键帧头读出颜色信息。未注明时按 BT.601 有限范围，与浏览器播放、ffmpeg 转换的默认一致 */
export function vpxColor(vp8: boolean, d: Uint8Array): VideoColorSpaceInit {
  const profile = (((d[0] ?? 0) >> 5) & 1) | ((((d[0] ?? 0) >> 4) & 1) << 1), at = 32 + (profile >= 2 ? 1 : 0) + (profile === 3 ? 1 : 0), bit = (i: number) => ((d[i >> 3] ?? 0) >> (7 - (i & 7))) & 1;
  const space = vp8 ? 0 : (bit(at) << 2) | (bit(at + 1) << 1) | bit(at + 2), wide = space === 5;
  return { matrix: (wide ? 'bt2020-ncl' : space === 7 ? 'rgb' : space === 2 ? 'bt709' : 'smpte170m') as VideoMatrixCoefficients, primaries: (wide ? 'bt2020' : 'bt709') as VideoColorPrimaries, transfer: 'bt709', fullRange: !vp8 && (space === 7 || bit(at + 3) === 1) };
}
/** VP8 / VP9 码流的一帧是否为关键帧 */
export function isVpxKey(vp8: boolean, d: Uint8Array): boolean {
  const b = d[0] ?? 0xff;
  if (vp8) return (b & 1) === 0;
  // 帧标志 2 位、profile 2 位（profile 3 多 1 位保留），之后是「重复显示已有帧」与「非关键帧」
  const at = (b & 0x30) === 0x30 ? 2 : 3;
  return ((b >> at) & 1) === 0 && ((b >> (at - 1)) & 1) === 0;
}
/** AudioSpecificConfig → 编码字符串、真实采样率与声道数（容器里的字段常不准） */
export function parseAac(asc: Uint8Array): { codec: string; sampleRate: number; channels: number } {
  let bit = 0;
  const read = (n: number) => { let v = 0; for (let i = 0; i < n; i++, bit++) v = (v << 1) | (((asc[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1); return v; };
  const type = () => { const t = read(5); return t === 31 ? 32 + read(6) : t; };
  const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
  const rate = () => { const i = read(4); return i === 15 ? read(24) : RATES[i] ?? 44100; };
  let object = type(), sampleRate = rate();
  const config = read(4);
  let channels = [0, 1, 2, 3, 4, 5, 6, 8][config] ?? 2;
  // HE-AAC：扩展采样率才是解码后的采样率
  if (object === 5 || object === 29) { sampleRate = rate(); if (object === 29) channels = 2; }
  return { codec: `mp4a.40.${object}`, sampleRate, channels: channels || 2 };
}
