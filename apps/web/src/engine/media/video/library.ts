import type { Asset } from '@opencut/core';
import type { AssetFiles } from '@/contracts';
import { sourceKey } from '../audio/protocol.ts';
import { diskCache } from '../io/cache.ts';
import { openMedia } from '../io/open.ts';
import { loadImage, type ImageSet } from './images.ts';
import { VideoIndex } from './stream.ts';

const IMAGE_BYTES = 384 << 20;
/** 淘汰的图片过这么久才真正释放：此前取走它的渲染器、抠像都已用完 */
const IMAGE_GRACE = 30_000;

/** 前台取帧（播放器、截图、导出）的动静；生成代理、缩略图等后台工作据此让路 */
export class Activity {
  private pending = 0; private last = -Infinity;
  private readonly listeners = new Set<() => void>();
  onBusy(l: () => void): void { this.listeners.add(l); }
  /** 有画面正被使用但不必等待，如播放 */
  touch(): void { this.last = performance.now(); for (const l of this.listeners) l(); }
  begin(): () => void { this.pending++; this.touch(); return () => { this.pending--; this.touch(); }; }
  /** 距上次前台取帧的毫秒数，正在取帧时为 0 */
  get quietFor(): number { return this.pending ? 0 : performance.now() - this.last; }
  /** 等前台空下来；播放等长时间占用时最多等 limit 毫秒，保证后台工作仍在推进 */
  async quiet(limit = 600): Promise<void> { for (const until = performance.now() + limit; this.quietFor < 60 && performance.now() < until;) await new Promise((r) => setTimeout(r, 30)); }
}

/** 已打开的素材：视频索引与图片，所有取帧器共用一份 */
export class MediaLibrary {
  readonly files: AssetFiles;
  readonly activity = new Activity();
  private readonly videos = new Map<string, Promise<VideoIndex | null>>();
  private readonly proxies = new Map<string, VideoIndex>();
  private readonly images = new Map<string, Promise<ImageSet | null>>();
  /** 已解出的图片；null 表示丢失或损坏 */
  private readonly ready = new Map<string, ImageSet | null>();
  private readonly svg: ((blob: Blob) => Promise<ImageBitmap | null>) | undefined;
  /** 首次用到某个视频时通知，用于决定是否生成代理 */
  onVideo: ((asset: Asset, index: VideoIndex) => void) | null = null;
  constructor(files: AssetFiles, svg?: (blob: Blob) => Promise<ImageBitmap | null>) { this.files = files; this.svg = svg; }

  private load<T>(map: Map<string, Promise<T | null>>, key: string, create: () => Promise<T | null>): Promise<T | null> {
    let p = map.get(key);
    if (!p) {
      p = create().catch(() => null);
      map.set(key, p);
      // 文件丢失后可能被重新导入，失败只短暂记住
      void p.then((v) => { if (!v) this.ready.set(key, null); if (!v) setTimeout(() => { if (map.get(key) === p) { map.delete(key); this.ready.delete(key); } }, 1500); });
    }
    return p;
  }
  /** 刚查过、确认打不开的素材；稍后会再试 */
  missing(asset: Asset): boolean { return this.videos.has(sourceKey(asset)) && this.ready.get(sourceKey(asset)) === null; }
  /** 打开后文件又读不到了：下次重新打开 */
  forget(asset: Asset): void { const key = sourceKey(asset); this.videos.delete(key); this.ready.set(key, null); }
  /** 丢失的文件回来了：忘掉之前的失败 */
  restored(key: string): boolean { if (this.ready.get(key) !== null) return false; this.ready.delete(key); this.videos.delete(key); this.images.delete(key); return true; }
  video(asset: Asset): Promise<VideoIndex | null> {
    const key = sourceKey(asset);
    return this.load(this.videos, key, async () => {
      const blob = await this.files.get(asset), info = blob && (await openMedia(blob));
      if (!blob || !info?.video) return null;
      this.ready.delete(key);
      const index = new VideoIndex(blob, info.video);
      if (asset.source.kind === 'file' && !info.video.alpha) { const stored = await diskCache.get('proxy', key); if (stored) await this.addProxy(key, stored); }
      this.onVideo?.(asset, index);
      return index;
    });
  }
  async addProxy(key: string, blob: Blob): Promise<void> {
    const info = await openMedia(blob).catch(() => null);
    if (info?.video) this.proxies.set(key, new VideoIndex(blob, info.video));
  }
  /** 至今用邻近画面代替过的损坏帧数 */
  async substituted(): Promise<number> { let n = 0; for (const p of this.videos.values()) n += (await p)?.substituted.size ?? 0; return n; }
  /** 预览用的低分辨率版本，未生成时返回 null */
  proxy(asset: Asset): VideoIndex | null { return this.proxies.get(sourceKey(asset)) ?? null; }
  image(asset: Asset): Promise<ImageSet | null> {
    const key = sourceKey(asset), hit = this.images.get(key);
    // 重新插入以记录最近使用
    if (hit) { this.images.delete(key); this.images.set(key, hit); return hit; }
    return this.load(this.images, key, async () => {
      const blob = await this.files.get(asset), set = blob && (await loadImage(blob, this.svg).catch(() => null));
      this.ready.set(key, set);
      if (!set) return null;
      this.trim(key);
      return set;
    });
  }
  /** 已解出的图片，尚未就绪为 undefined，丢失或损坏为 null */
  peekImage(asset: Asset): ImageSet | null | undefined { return this.ready.get(sourceKey(asset)); }
  /** 照片很多时只保留最近用到的，其余从磁盘重新解码 */
  private trim(keep: string): void {
    const size = (s: ImageSet | null | undefined) => s?.frames.reduce((n, f) => n + f.bitmap.width * f.bitmap.height * 4, 0) ?? 0;
    let total = 0;
    for (const s of this.ready.values()) total += size(s);
    for (const k of [...this.images.keys()]) {
      if (total <= IMAGE_BYTES) break;
      const set = this.ready.get(k);
      if (k === keep || !set) continue;
      this.images.delete(k); this.ready.delete(k); total -= size(set);
      setTimeout(() => { for (const f of set.frames) f.bitmap.close(); }, IMAGE_GRACE);
    }
  }
}
