/** 编码数据包索引，按解码顺序排列。用定长数组存放，数小时素材也只占几十 MB。 */
export interface Packets {
  count: number;
  /** 在文件中的字节位置与长度 */
  offset: Float64Array<ArrayBuffer>;
  size: Uint32Array<ArrayBuffer>;
  /** 显示时刻与时长（微秒，整个文件从 0 开始；负值表示仅供解码预热，不显示） */
  pts: Float64Array<ArrayBuffer>;
  duration: Float64Array<ArrayBuffer>;
  key: Uint8Array<ArrayBuffer>;
}
export interface PcmFormat { bits: 8 | 16 | 24 | 32 | 64; float: boolean; bigEndian: boolean; /** WAV 的 8 位为无符号 */ unsigned: boolean }

interface TrackBase { codec: string; description: Uint8Array<ArrayBuffer> | null; packets: Packets; durationMs: number }
export interface VideoTrack extends TrackBase {
  kind: 'video';
  codedWidth: number; codedHeight: number;
  /** 显示尺寸：已计入像素宽高比和旋转 */
  width: number; height: number;
  rotation: 0 | 90 | 180 | 270;
  fps: number;
  /** 透明通道：与画面逐包对应的另一路码流 */
  alpha?: AlphaPackets;
  /** 容器写明的颜色信息；码流里没有时靠它 */
  color?: VideoColorSpaceInit;
}
/** 透明通道的数据包，下标与画面的数据包相同。size 为 0 表示该帧没有透明信息；关键帧的位置可能与画面不同 */
export interface AlphaPackets { codec: string; offset: Float64Array<ArrayBuffer>; size: Uint32Array<ArrayBuffer>; key: Uint8Array<ArrayBuffer> }
export interface AudioTrack extends TrackBase {
  kind: 'audio'; sampleRate: number; channels: number;
  /** 未压缩音频自行解析，不经解码器 */
  pcm: PcmFormat | null;
}
export interface MediaInfo {
  container: 'mp4' | 'matroska' | 'wav' | 'mp3';
  video: VideoTrack | null;
  audio: AudioTrack | null;
  /** 有但无法识别的编码，用于提示 */
  unsupported: string[];
  /** 其中属于声音的 */
  unsupportedAudio: string[];
}

export class PacketList {
  count = 0;
  private offset = new Float64Array(1024); private size = new Uint32Array(1024); private pts = new Float64Array(1024); private duration = new Float64Array(1024); private key = new Uint8Array(1024);
  push(offset: number, size: number, pts: number, duration: number, key: boolean): void {
    if (this.count === this.size.length) {
      const grow = <T extends Float64Array<ArrayBuffer> | Uint32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>>(a: T): T => { const b = new (a.constructor as new (n: number) => T)(a.length * 2); b.set(a); return b; };
      this.offset = grow(this.offset); this.size = grow(this.size); this.pts = grow(this.pts); this.duration = grow(this.duration); this.key = grow(this.key);
    }
    const i = this.count++;
    this.offset[i] = offset; this.size[i] = size; this.pts[i] = pts; this.duration[i] = duration; this.key[i] = key ? 1 : 0;
  }
  done(): Packets {
    const n = this.count;
    return { count: n, offset: this.offset.slice(0, n), size: this.size.slice(0, n), pts: this.pts.slice(0, n), duration: this.duration.slice(0, n), key: this.key.slice(0, n) };
  }
}

/** 最后一个数据包的显示结束时刻（微秒） */
export function packetsEnd(p: Packets): number {
  let end = 0;
  for (let i = Math.max(0, p.count - 64); i < p.count; i++) end = Math.max(end, p.pts[i]! + p.duration[i]!);
  return end;
}
/** 帧率：取最常见的帧间隔，可变帧率素材给出其标称值；常见的 NTSC 帧率保留小数 */
export function estimateFps(p: Packets): number {
  if (p.count < 2) return 0;
  const pts = p.pts.slice(0, 600).sort(), seen = new Map<number, number>();
  for (let i = 1; i < pts.length; i++) { const d = Math.round((pts[i]! - pts[i - 1]!) / 500); if (d > 0) seen.set(d, (seen.get(d) ?? 0) + 1); }
  let best = 0, votes = 0;
  // 毫秒时间戳（MKV/WebM）会在相邻两个间隔间抖动，合并统计
  for (const [d, n] of seen) { const total = n + (seen.get(d - 1) ?? 0) + (seen.get(d + 1) ?? 0) + (seen.get(d + 2) ?? 0); if (total > votes) { votes = total; best = d; } }
  if (!best) return 0;
  let sum = 0, n = 0;
  for (let i = 1; i < pts.length; i++) { const d = pts[i]! - pts[i - 1]!; if (Math.abs(d / 500 - best) <= 2.5) { sum += d; n++; } }
  const fps = 1e6 / (sum / Math.max(1, n));
  for (const common of [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120]) if (Math.abs(fps - common) < common * 0.0006) return common;
  return Math.round(fps * 100) / 100;
}
