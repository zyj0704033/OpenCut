import type { BlobReader } from '../io/reader.ts';
import type { VideoIndex } from './stream.ts';

/** 浏览器的解码器不输出透明通道：它作为另一路灰度画面单独解码，再与画面合成一帧。类型声明里还没有带透明的平面格式 */
const PLANAR: Record<string, [shiftX: number, shiftY: number]> = { I420: [1, 1], I422: [1, 0], I444: [0, 0] };

class Merger {
  /** 合成用的内存反复使用；VideoFrame 构造时会自己拷贝一份 */
  private memory = new Uint8Array(0);
  private room(size: number): Uint8Array<ArrayBuffer> { if (this.memory.length < size) this.memory = new Uint8Array(size); return this.memory.subarray(0, size) as Uint8Array<ArrayBuffer>; }

  async merge(color: VideoFrame, alpha: VideoFrame): Promise<VideoFrame> {
    const { width, height } = color.visibleRect!, size = width * height, shift = PLANAR[color.format ?? ''];
    if (alpha.visibleRect!.width !== width || alpha.visibleRect!.height !== height) return color.clone();
    const init = { codedWidth: width, codedHeight: height, displayWidth: color.displayWidth, displayHeight: color.displayHeight, timestamp: color.timestamp, ...(color.duration !== null ? { duration: color.duration } : {}) };
    if (shift && alpha.format && alpha.format in PLANAR) {
      const [ax, ay] = PLANAR[alpha.format]!, stride = (width + shift[0]) >> shift[0], plane = stride * ((height + shift[1]) >> shift[1]), alphaStride = (width + ax) >> ax, at = size + plane * 2, spare = at + size;
      // 灰度码流的色度没有内容，写到末尾丢弃
      const data = this.room(spare + alphaStride * ((height + ay) >> ay) * 2), layout = [{ offset: 0, stride: width }, { offset: size, stride }, { offset: size + plane, stride }];
      await color.copyTo(data, { layout });
      await alpha.copyTo(data, { layout: [{ offset: at, stride: width }, { offset: spare, stride: alphaStride }, { offset: spare + (data.length - spare) / 2, stride: alphaStride }] });
      return new VideoFrame(data, { ...init, format: `${color.format}A` as VideoPixelFormat, layout: [...layout, { offset: at, stride: width }], colorSpace: color.colorSpace });
    }
    // 10 位或显卡解出的画面：转成 RGBA 再写入透明度
    const data = this.room(size * 4 + alpha.allocationSize()), gray = data.subarray(size * 4);
    await color.copyTo(data.subarray(0, size * 4), { format: 'RGBA', colorSpace: 'srgb' });
    const [plane] = await alpha.copyTo(gray), depth = Number(/P(1[02])$/.exec(alpha.format ?? '')?.[1] ?? 8), step = depth > 8 ? 2 : 1, max = 2 ** depth - 1;
    for (let y = 0, i = 3; y < height; y++) for (let x = 0, k = plane!.offset + y * plane!.stride; x < width; x++, k += step, i += 4) data[i] = step === 1 ? gray[k]! : ((gray[k]! | (gray[k + 1]! << 8)) * 255) / max;
    return new VideoFrame(data.subarray(0, size * 4), { ...init, format: 'RGBA' });
  }
}

export interface AlphaHost {
  /** 这一帧已经用不上，不必合成 */
  skip(rank: number, more: boolean): boolean;
  deliver(frame: VideoFrame, wanted: boolean): void;
  /** 解码器中断：须从关键帧重新开始 */
  restart(): void;
}
/** 与画面同步推进的透明通道解码器。关键帧位置与画面各自独立，因此有自己的进度 */
export class AlphaChannel {
  private readonly index: VideoIndex; private readonly host: AlphaHost;
  private readonly merger = new Merger();
  private decoder: VideoDecoder | null = null;
  private cursor = 0;
  /** 早于它的帧只供解码，不会有对应的画面 */
  private floor = 0;
  private generation = 0; private ended = false; private failures = 0;
  private readonly ready = new Map<number, VideoFrame>();
  /** 已解出的最大序号；画面等的帧小于它却没出现，就是被解码器丢弃了 */
  private reached = -1;
  /** 最近一张透明度，个别帧解不出时沿用 */
  private last: VideoFrame | null = null;
  private colors: VideoFrame[] = [];
  private job: Promise<void> = Promise.resolve();
  constructor(index: VideoIndex, host: AlphaHost) { this.index = index; this.host = host; }

  /** 尚未合成的帧数 */
  get backlog(): number { return this.colors.length + (this.decoder?.decodeQueueSize ?? 0); }
  private get dead(): boolean { return this.failures > 2; }
  private keyBefore(decode: number): number { const { key, size } = this.index.track.alpha!; let i = decode; while (i > 0 && !(key[i] && size[i])) i--; return i; }

  start(key: number, acceleration: HardwareAcceleration): void {
    this.clear();
    this.cursor = this.keyBefore(key); this.floor = this.index.rank[key]!; this.ended = false; this.reached = -1;
    if (this.dead) return;
    if (!this.decoder || this.decoder.state === 'closed') {
      const decoder: VideoDecoder = new VideoDecoder({
        output: (frame) => {
          if (decoder !== this.decoder) { frame.close(); return; }
          const rank = Math.round(frame.timestamp / 1000);
          this.reached = rank;
          // 起步途中只需留最近一张
          if (rank < this.floor) { for (const f of this.ready.values()) f.close(); this.ready.clear(); }
          this.ready.set(rank, frame);
          this.run();
        },
        error: (e) => {
          if (decoder !== this.decoder) return;
          this.decoder = null;
          // 闲置的解码器会被浏览器收回，重建即可；反复出错则沿用已有的透明度
          if (e.name !== 'QuotaExceededError') { this.failures++; console.warn('透明通道解码中断', e); }
          this.host.restart();
        },
      });
      this.decoder = decoder;
    } else this.decoder.reset();
    const { codedWidth, codedHeight, alpha } = this.index.track;
    this.decoder.configure({ codec: alpha!.codec, codedWidth, codedHeight, hardwareAcceleration: acceleration });
  }
  /** 画面跳到了更后面的关键帧 */
  jump(key: number): void { this.cursor = Math.max(this.cursor, this.keyBefore(key)); this.floor = this.index.rank[key]!; }
  /** 送入直到第 decode 个数据包（含） */
  async feed(decode: number, reader: BlobReader): Promise<void> {
    const { offset, size, key } = this.index.track.alpha!, mine = this.generation;
    while (this.cursor <= decode) {
      const i = this.cursor++, { decoder } = this;
      if (!size[i] || !decoder || this.dead) continue;
      while (decoder.decodeQueueSize > 32 && mine === this.generation) await new Promise((r) => setTimeout(r, 2));
      const data = reader.peek(offset[i]!, size[i]!) ?? await reader.read(offset[i]!, size[i]!);
      if (mine !== this.generation || decoder !== this.decoder || decoder.state !== 'configured') return;
      try { decoder.decode(new EncodedVideoChunk({ type: key[i] ? 'key' : 'delta', timestamp: this.index.rank[i]! * 1000, data })); }
      catch (e) { console.warn('透明通道数据损坏', e); this.failures = Infinity; this.run(); }
    }
  }
  /** 收下解出的画面，等到对应的透明度后合成 */
  push(frame: VideoFrame): void { this.colors.push(frame); this.run(); }
  /** 画面已全部解出：等余下的合成完 */
  async finish(): Promise<void> {
    if (this.decoder?.state === 'configured') await this.decoder.flush().catch(() => undefined);
    this.ended = true;
    this.run();
    await this.job;
  }

  private run(): void { this.job = this.job.then(() => this.drain()); }
  private keep(frame: VideoFrame): void { this.last?.close(); this.last = frame; }
  private async drain(): Promise<void> {
    while (this.colors.length) {
      const color = this.colors[0]!, rank = Math.round(color.timestamp / 1000), has = this.index.track.alpha!.size[this.index.order[rank]!]! > 0;
      if (has && !this.ready.has(rank) && this.reached < rank && !this.ended && !this.dead && this.decoder) return;
      this.colors.shift();
      for (const [r, f] of this.ready) if (r <= rank) { this.ready.delete(r); this.keep(f); }
      if (this.host.skip(rank, this.colors.length > 0)) { this.host.deliver(color, false); continue; }
      if (!has || !this.last) { this.host.deliver(color, true); continue; }
      const mine = this.generation, merged = await this.merger.merge(color, this.last).catch((e: unknown) => { if (mine === this.generation) console.warn('透明画面合成失败', e); return null; });
      if (mine !== this.generation) { merged?.close(); color.close(); return; }
      if (merged) { color.close(); this.host.deliver(merged, true); } else this.host.deliver(color, true);
    }
  }
  private clear(): void {
    this.generation++;
    for (const f of [...this.colors, ...this.ready.values()]) f.close();
    this.colors = []; this.ready.clear();
    this.last?.close(); this.last = null;
  }
  close(): void { this.clear(); if (this.decoder && this.decoder.state !== 'closed') this.decoder.close(); this.decoder = null; }
}
