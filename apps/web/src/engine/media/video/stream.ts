import { FRAME_TOLERANCE_MS } from '@opencut/core';
import { BlobReader } from '../io/reader.ts';
import type { VideoTrack } from '../io/types.ts';
import { AlphaChannel } from './alpha.ts';

/** 一个视频文件的帧索引，所有取帧器共享。帧以「显示序号」标识。 */
export class VideoIndex {
  readonly id: number;
  readonly blob: Blob;
  readonly track: VideoTrack;
  /** 按显示顺序排列的时刻（微秒） */
  readonly times: Float64Array;
  /** 显示序号 → 解码序号，及其逆 */
  readonly order: Uint32Array; readonly rank: Uint32Array;
  /** 数据损坏、只能用邻近画面代替的帧 */
  readonly substituted = new Set<number>();
  /** 关键帧的解码序号；显示时刻同样递增 */
  private readonly keys: number[] = [];
  private static next = 1;
  constructor(blob: Blob, track: VideoTrack) {
    this.id = VideoIndex.next++; this.blob = blob; this.track = track;
    const { pts, key, count } = track.packets;
    this.order = new Uint32Array(count);
    // 显示顺序与解码顺序只差几个位置，插入排序几乎是线性的；数小时的素材也只需几毫秒
    for (let i = 0; i < count; i++) { const t = pts[i]!; let k = i; while (k > 0 && pts[this.order[k - 1]!]! > t) { this.order[k] = this.order[k - 1]!; k--; } this.order[k] = i; }
    this.rank = new Uint32Array(count);
    this.times = new Float64Array(count);
    this.order.forEach((d, r) => { this.rank[d] = r; this.times[r] = pts[d]!; });
    for (let i = 0; i < count; i++) if (key[i]) this.keys.push(i);
    if (!this.keys.length && count) this.keys.push(0);
  }
  get count(): number { return this.times.length; }
  /** 某时刻应显示的帧 */
  at(sourceMs: number): number {
    const us = (sourceMs + FRAME_TOLERANCE_MS) * 1000;
    let lo = 0, hi = this.count;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.times[mid]! <= us) lo = mid + 1; else hi = mid; }
    return Math.max(0, lo - 1);
  }
  /** 解出该帧须从哪个关键帧开始（解码序号） */
  keyFor(rank: number): number {
    const decode = this.order[rank]!, pts = this.times[rank]!, { keys } = this, all = this.track.packets.pts;
    let lo = 0, hi = keys.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (keys[mid]! <= decode && all[keys[mid]!]! <= pts) lo = mid + 1; else hi = mid; }
    return keys[Math.max(0, lo - 1)]!;
  }
  /** 误差以内最近的关键帧时刻（毫秒），没有则为 null */
  keyNear(ms: number, tolerance: number): number | null {
    const { pts } = this.track.packets, us = ms * 1000;
    let lo = 0, hi = this.keys.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[this.keys[mid]!]! <= us) lo = mid + 1; else hi = mid; }
    let best: number | null = null;
    for (const k of [this.keys[lo - 1], this.keys[lo]]) if (k !== undefined) { const t = pts[k]! / 1000; if (Math.abs(t - ms) <= tolerance && (best === null || Math.abs(t - ms) < Math.abs(best - ms))) best = t; }
    return best;
  }
  /** 关键帧间隔的最大帧数 */
  get longestGop(): number { let m = 0; for (let i = 0; i < this.keys.length; i++) m = Math.max(m, (this.keys[i + 1] ?? this.count) - this.keys[i]!); return m; }
  get config(): VideoDecoderConfig {
    const { codec, description, codedWidth, codedHeight, color } = this.track;
    return { codec, codedWidth, codedHeight, ...(description ? { description } : {}), ...(color ? { colorSpace: color } : {}) };
  }
}

/** 倒放时成段解码的内存上限 */
const REVERSE_BYTES = 160 << 20;
/** 每像素占用的字节：4:2:0 画面，带透明时多一个平面 */
const pixelBytes = (track: VideoTrack): number => (track.alpha ? 2.5 : 1.5);
/** 解码器这么久没有任何进展，说明输出缓冲被占满 */
const STALL_MS = 500;

/**
 * 一路解码。请求给出想要的帧，内部维护它附近的一小段：正放时向前预读，倒放时整段解出再倒着取，
 * 逐帧后退也因此命中缓存。跳转时从最近的关键帧重新解码。
 */
export class VideoStream {
  readonly index: VideoIndex;
  private readonly ahead: number; private readonly reverseSpan: number; private readonly burst: number;
  private readonly reader: BlobReader;
  private readonly frames = new Map<number, VideoFrame>();
  private decoder: VideoDecoder | null = null;
  /** 下一个要送入的解码序号，与本轮起始关键帧 */
  private cursor = 0; private origin = 0; private running = false;
  /** 已送入、尚未输出 */
  private readonly pending = new Set<number>();
  /** 解码器跳过的坏帧，用前一帧代替 */
  private readonly lost = new Set<number>();
  private want = -1; private low = 0; private high = -1; private backward = false;
  private current: number | null = null;
  private waiters: { rank: number; resolve: () => void }[] = [];
  private pumping = false; private closed = false; private failures = 0;
  private wake: (() => void) | null = null;
  private progress = 0; private software = false; private switched = false; private stumbled = -1000;
  /** 带透明通道的素材另有一路解码 */
  private readonly alpha: AlphaChannel | null;
  constructor(index: VideoIndex, options: { ahead: number }) {
    this.index = index; this.ahead = options.ahead;
    this.reader = new BlobReader(index.blob, 1 << 21);
    this.burst = index.track.codedWidth * index.track.codedHeight > 1920 * 1088 ? 8 : 24;
    this.reverseSpan = Math.max(8, Math.min(48, Math.floor(REVERSE_BYTES / (index.track.codedWidth * index.track.codedHeight * pixelBytes(index.track)))));
    // 合成要读取像素，软件解码的画面本就在内存里，比从显卡取回快
    this.software = Boolean(index.track.alpha);
    this.alpha = index.track.alpha ? new AlphaChannel(index, {
      skip: (rank, more) => { const { wanted, catching } = this.judge(rank); return !wanted || (catching && more); },
      deliver: (frame, wanted) => this.receive(frame, wanted),
      restart: () => { this.running = false; this.pending.clear(); this.signal(); void this.pump(); },
    }) : null;
  }

  /** 已解出的画面占用的内存 */
  get bytes(): number { return this.frames.size * this.index.track.codedWidth * this.index.track.codedHeight * pixelBytes(this.index.track); }
  /** 以现有最接近的帧结束等待，之后仍继续解码 */
  hurry(): void { if (!this.frames.size) return; const { waiters } = this; this.waiters = []; for (const w of waiters) w.resolve(); }
  /** 想要的帧是否已经无法得到（文件损坏） */
  get broken(): boolean { return this.unreadable || this.failures > 3; }
  /** 使用期间文件被删除或无法读取，须重新打开素材 */
  unreadable = false;

  private aim(rank: number): void {
    if (rank === this.want) return;
    if (this.want >= 0 && rank !== this.want) this.backward = rank < this.want && this.want - rank < this.reverseSpan * 2;
    this.want = rank;
    if (this.backward) {
      this.high = rank + 1;
      // 正在解的这一段马上就会到它时继续等，不要另起一段从关键帧重来
      const coming = this.pending.has(rank) || (this.running && rank >= this.low && this.index.order[rank]! >= this.cursor);
      if (!this.frames.has(rank) && !coming) this.low = this.snap(rank - this.reverseSpan);
      else {
        // 剩余不足一半时提前解更早的一段
        let lowest = rank;
        while (lowest > this.low && (this.frames.has(lowest - 1) || this.pending.has(lowest - 1))) lowest--;
        if (lowest <= this.low && rank - this.low < this.reverseSpan / 2) this.low = this.snap(this.low - Math.ceil(this.reverseSpan / 2));
      }
    } else { this.low = Math.max(0, rank - 2); this.high = Math.min(this.index.count - 1, rank + this.ahead); }
    this.evict();
    this.signal();
    void this.pump();
  }
  /** 倒放时一段的起点尽量落在关键帧上，避免相邻两段重复解码 */
  private snap(low: number): number {
    if (low <= 0) return 0;
    const key = this.index.rank[this.index.keyFor(low)]!;
    return low - key <= this.reverseSpan / 2 ? key : low;
  }
  private evict(): void {
    const farthest = this.backward ? this.high : this.high + 24, nearest = this.best(this.want);
    for (const [r, f] of this.frames) if ((r < this.low || r > farthest) && r !== this.current && r !== nearest) { f.close(); this.frames.delete(r); }
  }
  private best(rank: number): number | null {
    if (this.frames.has(rank)) return rank;
    let below = -1, above = Infinity;
    for (const r of this.frames.keys()) { if (r < rank && r > below) below = r; if (r > rank && r < above) above = r; }
    return below >= 0 ? below : above < Infinity ? above : null;
  }
  private use(rank: number | null): { frame: VideoFrame; rank: number } | null {
    if (rank === null) return null;
    const before = this.current;
    this.current = rank;
    if (before !== null && before !== rank && (before < this.low || before > this.high + 24)) { this.frames.get(before)?.close(); this.frames.delete(before); }
    return { frame: this.frames.get(rank)!, rank };
  }

  /** 立即返回最接近的可用帧，并朝该时刻预读 */
  peek(sourceMs: number): { frame: VideoFrame; rank: number } | null {
    if (this.closed) return null;
    const rank = this.index.at(sourceMs);
    this.aim(rank);
    return this.use(this.best(rank));
  }
  /** 等到准确的那一帧；流被关闭或无法解码时返回最接近的帧或 null */
  async get(sourceMs: number): Promise<{ frame: VideoFrame; rank: number } | null> {
    if (this.closed || !this.index.count) return null;
    const rank = this.index.at(sourceMs);
    this.aim(rank);
    if (!this.frames.has(rank) && !this.lost.has(rank) && !this.broken) await new Promise<void>((resolve) => { this.waiters.push({ rank, resolve }); void this.pump(); });
    if (this.closed) return null;
    if (!this.frames.has(rank) && (this.lost.has(rank) || this.broken)) this.index.substituted.add(rank);
    return this.use(this.best(rank));
  }
  private settle(): void {
    const ready = this.waiters.filter((w) => this.closed || this.broken || this.frames.has(w.rank) || this.lost.has(w.rank));
    if (!ready.length) return;
    this.waiters = this.waiters.filter((w) => !ready.includes(w));
    for (const w of ready) w.resolve();
  }
  private signal(): void { const w = this.wake; this.wake = null; w?.(); }

  /** 下一个该解出的帧：先保证当前帧，再补齐窗口 */
  private next(): number | null {
    const missing = (r: number) => !this.frames.has(r) && !this.lost.has(r);
    if (missing(this.want)) return this.want;
    const waiting = this.waiters.find((w) => missing(w.rank));
    if (waiting) return waiting.rank;
    if (this.backward) { for (let r = this.low; r < this.want; r++) if (missing(r)) return r; return null; }
    for (let r = this.want + 1; r <= this.high; r++) if (missing(r)) return r;
    return null;
  }
  private start(key: number): void {
    if (!this.decoder || this.decoder.state === 'closed') {
      const decoder: VideoDecoder = new VideoDecoder({
        output: (frame) => { if (decoder !== this.decoder) frame.close(); else if (this.alpha) this.alpha.push(frame); else this.receive(frame); },
        error: (e) => {
          if (decoder !== this.decoder) return;
          this.decoder = null; this.running = false;
          // 长时间闲置的解码器会被浏览器收回，重建即可；硬件解码器打不开则改用软件解码
          if (e.name === 'QuotaExceededError') this.pending.clear();
          else if (!this.progress && !this.switched) { this.switched = true; this.software = !this.software; this.pending.clear(); }
          else this.stumble(e);
          this.settle(); this.signal(); void this.pump();
        },
      });
      this.decoder = decoder;
      decoder.addEventListener('dequeue', () => this.signal());
    } else this.decoder.reset();
    this.pending.clear();
    this.decoder.configure(this.software ? { ...this.index.config, hardwareAcceleration: 'prefer-software' } : this.index.config);
    this.alpha?.start(key, this.software ? 'prefer-software' : 'no-preference');
    this.cursor = this.origin = key; this.running = true;
  }
  /** 解码出错：偶发错误从关键帧重试；两次停在同一处才认定数据损坏 */
  private stumble(error: unknown): void {
    console.warn(`解码中断于第 ${this.cursor} 帧`, error);
    const repeated = Math.abs(this.cursor - this.stumbled) <= this.burst;
    this.stumbled = this.cursor;
    if (repeated) { this.failures++; this.abandon(); } else this.pending.clear();
  }
  /** 数据损坏：放弃这个关键帧区间余下的帧，由前一张好的画面代替，从下一个关键帧恢复 */
  private abandon(): void {
    const { key, count } = this.index.track.packets;
    for (const p of this.pending) this.lost.add(p);
    for (let i = Math.max(0, this.cursor - 1); i < count && (i === this.cursor - 1 || !key[i]); i++) this.lost.add(this.index.rank[i]!);
    this.pending.clear();
  }
  /** 解出的这一帧用不用得上 */
  private judge(rank: number): { wanted: boolean; catching: boolean } {
    const farthest = this.backward ? this.high : this.high + 24;
    // 解码跟不上播放时，追赶途中的帧虽已过时，仍比停在旧画面好
    // 定位后从关键帧解起的途中同理：越来越接近目标的帧可供界面先行显示
    const nearest = this.best(this.want), waited = this.waiters.some((w) => w.rank === rank), catching = rank < this.low && !this.backward && (nearest === null || this.want - rank < Math.abs(nearest - this.want));
    return { wanted: catching || (rank >= this.low && rank <= farthest) || waited, catching: catching && !waited };
  }
  private receive(frame: VideoFrame, usable = true): void {
    const rank = Math.round(frame.timestamp / 1000);
    this.progress++; this.failures = 0;
    this.pending.delete(rank);
    const first = this.index.rank[this.origin]!;
    // 输出按显示顺序：更早的还没出来就是解码器丢弃了
    for (const p of this.pending) if (p < rank) { this.pending.delete(p); if (p >= first) this.lost.add(p); }
    const { wanted, catching } = this.judge(rank);
    // 开放式 GOP 中早于关键帧的前导帧缺少参考，画面不可用
    if (rank < first || !usable || !wanted || this.frames.has(rank) || this.closed) frame.close();
    else { this.frames.set(rank, frame); if (catching) this.evict(); }
    this.settle(); this.signal();
  }
  private async pump(): Promise<void> {
    if (this.pumping || this.closed) return;
    this.pumping = true;
    try {
      while (!this.closed && !this.broken) {
        const need = this.next();
        if (need === null) break;
        const { index } = this, decode = index.order[need]!, key = index.keyFor(need);
        if (!this.running || (!this.pending.has(need) && (decode < this.cursor || need < index.rank[this.origin]!))) this.start(key);
        else if (key > this.cursor) { this.cursor = this.origin = key; this.alpha?.jump(key); }
        const decoder = this.decoder!;
        if (this.cursor >= index.count) {
          // 文件末尾：排空解码器。排空后必须从关键帧重新开始
          this.running = false;
          await decoder.flush().catch(() => undefined);
          await this.alpha?.finish();
          for (const p of this.pending) this.lost.add(p);
          this.pending.clear(); this.settle();
          continue;
        }
        // 离目标还远时多排一些，减少往返等待；中途的帧一出来就释放，不占内存
        const most = decode - this.cursor > this.burst ? this.burst : 4;
        if (decoder.decodeQueueSize >= most || (this.alpha && this.alpha.backlog > most + 4)) { await this.pause(); continue; }
        if (this.alpha) {
          try { await this.alpha.feed(this.cursor, this.reader); } catch (e) { console.warn('读取素材失败', e); this.unreadable = true; break; }
          if (this.closed || !this.running || decoder !== this.decoder) continue;
        }
        const i = this.cursor++, { offset, size, key: isKey, duration } = index.track.packets;
        let data = this.reader.peek(offset[i]!, size[i]!);
        try { data ??= await this.reader.read(offset[i]!, size[i]!); } catch (e) { console.warn('读取素材失败', e); this.unreadable = true; break; }
        // 读取期间可能已重新定位
        if (this.closed || decoder !== this.decoder || decoder.state !== 'configured' || i !== this.cursor - 1) continue;
        const rank = index.rank[i]!;
        this.pending.add(rank);
        try { decoder.decode(new EncodedVideoChunk({ type: isKey[i] ? 'key' : 'delta', timestamp: rank * 1000, duration: Math.max(0, Math.round(duration[i]!)), data })); }
        catch (e) { this.running = false; this.stumble(e); this.settle(); }
      }
    } finally {
      this.pumping = false;
      this.settle();
    }
    if (!this.closed && !this.broken && this.next() !== null) queueMicrotask(() => void this.pump());
  }
  /** 等解码器推进；长时间没有进展就释放部分预读帧，避免硬件解码器的输出缓冲耗尽 */
  private async pause(): Promise<void> {
    const before = this.progress;
    // 被唤醒说明仍在推进，只有等满时间才算停住
    const stalled = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { if (this.wake === done) this.wake = null; resolve(true); }, STALL_MS);
      const done = () => { clearTimeout(timer); resolve(false); };
      this.wake = done;
    });
    if (!stalled || this.progress !== before || this.decoder?.decodeQueueSize === 0) return;
    const spare = [...this.frames.keys()].filter((r) => r !== this.want && r !== this.current).sort((a, b) => Math.abs(b - this.want) - Math.abs(a - this.want));
    for (const r of spare.slice(0, Math.max(0, spare.length - 2))) { this.frames.get(r)!.close(); this.frames.delete(r); if (this.backward) this.low = Math.max(this.low, r + 1); else this.high = Math.min(this.high, Math.max(this.want, r - 1)); }
  }
  close(): void {
    this.closed = true;
    this.alpha?.close();
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.decoder = null;
    for (const f of this.frames.values()) f.close();
    this.frames.clear();
    this.settle(); this.signal();
  }
}
