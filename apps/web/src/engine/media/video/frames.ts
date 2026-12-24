import type { FrameRequest, FrameSource, MediaFrame } from '@/contracts';
import { sourceKey } from '../audio/protocol.ts';
import { frameAt, type ImageSet } from './images.ts';
import type { MediaLibrary } from './library.ts';
import { VideoStream, type VideoIndex } from './stream.ts';

/** 同时保持的解码器数量；超出时关闭最久未用的。正在取帧或刚用过的不关，同屏图层再多也各有一路 */
const MAX_STREAMS = 12, KEEP_MS = 500;
/** 各路已解出的画面总量上限：4K 一帧约 12MB，几路就很可观 */
const MAX_BYTES = 640 << 20;
interface Entry { key: string; index: VideoIndex | null; stream: VideoStream | null; opening: Promise<void>; opened: boolean; used: number; busy: number; closed: boolean; queue: Promise<unknown> }
export interface FrameSourceOptions {
  /** 正放时提前解码的帧数 */
  ahead?: number;
  /** 有低分辨率代理时优先使用 */
  proxy?: boolean;
  /** 后台用途（缩略图）：给其他取帧让路，也不影响代理生成 */
  background?: boolean;
}

export class MediaFrameSource implements FrameSource {
  private readonly library: MediaLibrary;
  private readonly ahead: number;
  /** 可随时切换：播放和拖动时用代理，停下后换原片 */
  useProxy: boolean;
  private readonly streams = new Map<string, Entry>();
  private readonly background: boolean;
  private disposed = false;
  constructor(library: MediaLibrary, options: FrameSourceOptions = {}) { this.library = library; this.ahead = options.ahead ?? 6; this.useProxy = options.proxy ?? false; this.background = options.background ?? false; }

  /** 已打开的解码流数量 */
  get open(): number { return this.streams.size; }
  private entry(request: FrameRequest): Entry {
    const { asset } = request, proxy = this.useProxy ? this.library.proxy(asset) : null, key = sourceKey(asset) + (proxy ? '#proxy' : ''), id = request.stream + (proxy ? '#proxy' : '');
    let e = this.streams.get(id);
    if (e?.stream?.unreadable) { this.library.forget(asset); this.close(id); e = undefined; }
    // 文件丢失过：稍后重试，重新导入后可恢复
    if (e && (e.key !== key || (e.opened && !e.index && !this.library.missing(asset)))) { this.close(id); e = undefined; }
    if (!e) {
      const created: Entry = { key, index: null, stream: null, opened: false, used: 0, busy: 0, closed: false, queue: Promise.resolve(), opening: Promise.resolve() };
      const open = (index: VideoIndex | null) => { created.opened = true; if (index && !created.closed) { created.index = index; created.stream = new VideoStream(index, { ahead: this.ahead }); } };
      if (proxy) open(proxy); else created.opening = this.library.video(asset).then(open);
      this.streams.set(id, (e = created));
      this.limit();
    }
    e.used = performance.now();
    return e;
  }
  private limit(): void {
    let bytes = 0;
    for (const e of this.streams.values()) bytes += e.stream?.bytes ?? 0;
    if (this.streams.size <= MAX_STREAMS && bytes <= MAX_BYTES) return;
    const now = performance.now(), oldest = [...this.streams].filter(([, e]) => !e.busy && e.used && now - e.used > KEEP_MS).sort((x, y) => x[1].used - y[1].used);
    for (const [id, e] of oldest) { if (this.streams.size <= MAX_STREAMS && bytes <= MAX_BYTES) break; bytes -= e.stream?.bytes ?? 0; this.close(id); }
  }
  private wrap(e: Entry, request: FrameRequest, got: { frame: VideoFrame; rank: number } | null): MediaFrame | null {
    if (!got || !e.index) return null;
    const { track } = e.index, { asset } = request;
    // 代理只是像素更少，显示尺寸仍按原片
    return { source: got.frame, width: asset.width || track.width, height: asset.height || track.height, rotation: track.rotation, key: `${e.index.id}@${got.rank}` };
  }
  private still(request: FrameRequest, set: ImageSet | null): MediaFrame | null {
    if (!set) return null;
    const i = frameAt(set, request.sourceMs);
    return { source: set.frames[i]!.bitmap, width: set.width, height: set.height, rotation: 0, key: `${sourceKey(request.asset)}#${i}` };
  }
  async getFrame(request: FrameRequest): Promise<MediaFrame | null> {
    if (this.disposed) return null;
    const end = this.background ? null : this.library.activity.begin();
    try {
      if (request.asset.type === 'image') return this.still(request, await this.library.image(request.asset));
      if (request.asset.type !== 'video') return null;
      const e = this.entry(request);
      e.busy++;
      try {
        await e.opening;
        if (!e.stream) return null;
        // 同一路上的请求依次完成，前一次的帧在下一次开始前有效
        const job = e.queue.then(() => e.stream!.get(request.sourceMs));
        e.queue = job.catch(() => null);
        return this.wrap(e, request, await job);
      } finally { e.busy--; e.used = performance.now(); }
    } catch (error) { console.warn('取帧失败', request.asset.name, error); return null; } finally { end?.(); }
  }
  peekFrame(request: FrameRequest): MediaFrame | null {
    if (this.disposed) return null;
    if (!this.background) this.library.activity.touch();
    if (request.asset.type === 'image') { void this.library.image(request.asset); return this.still(request, this.library.peekImage(request.asset) ?? null); }
    if (request.asset.type !== 'video') return null;
    const e = this.entry(request);
    return e.stream ? this.wrap(e, request, e.stream.peek(request.sourceMs)) : null;
  }
  /** 画面已有相近的帧可用时，让未完成的精确取帧立即以最接近的一帧结束，用于拖动中放弃过时的位置 */
  hurry(): void { for (const e of this.streams.values()) e.stream?.hurry(); }
  /** 该素材此刻还在加载（而不是丢失或损坏），值得等一等 */
  isLoading(request: FrameRequest): boolean {
    if (request.asset.type === 'image') return this.library.peekImage(request.asset) === undefined;
    const e = this.streams.get(request.stream) ?? this.streams.get(`${request.stream}#proxy`);
    return !e || !e.opened || (e.stream !== null && !e.stream.broken);
  }
  private close(id: string): void {
    const e = this.streams.get(id);
    if (!e) return;
    e.closed = true; e.stream?.close();
    this.streams.delete(id);
  }
  /** 流名 # 之前是片段 ID，之后区分代理和同一片段的第几处使用 */
  retain(streams: ReadonlySet<string>): void { for (const id of [...this.streams.keys()]) if (!streams.has(id.split('#')[0]!)) this.close(id); }
  dispose(): void { this.disposed = true; for (const id of [...this.streams.keys()]) this.close(id); }
}
