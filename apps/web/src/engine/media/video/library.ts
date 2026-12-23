import type { Asset } from '@opencut/core';
import type { AssetFiles } from '@/contracts';
import { sourceKey } from '../audio/protocol.ts';
import { diskCache } from '../io/cache.ts';
import { openMedia } from '../io/open.ts';
import { loadImage, type ImageSet } from './images.ts';
import { VideoIndex } from './stream.ts';

const IMAGE_BYTES = 512 << 20;

/** 已打开的素材：视频索引与图片，所有取帧器共用一份 */
export class MediaLibrary {
  readonly files: AssetFiles;
  private readonly videos = new Map<string, Promise<VideoIndex | null>>();
  private readonly proxies = new Map<string, VideoIndex>();
  private readonly images = new Map<string, Promise<ImageSet | null>>();
  private readonly imageBytes = new Map<string, number>();
  /** 首次用到某个视频时通知，用于决定是否生成代理 */
  onVideo: ((asset: Asset, index: VideoIndex) => void) | null = null;
  constructor(files: AssetFiles) { this.files = files; }

  private load<T>(map: Map<string, Promise<T | null>>, key: string, create: () => Promise<T | null>): Promise<T | null> {
    let p = map.get(key);
    if (!p) {
      p = create().catch(() => null);
      map.set(key, p);
      // 文件丢失后可能被重新导入，失败只短暂记住
      void p.then((v) => { if (!v) setTimeout(() => { if (map.get(key) === p) map.delete(key); }, 1500); });
    }
    return p;
  }
  video(asset: Asset): Promise<VideoIndex | null> {
    const key = sourceKey(asset);
    return this.load(this.videos, key, async () => {
      const blob = await this.files.get(asset), info = blob && (await openMedia(blob));
      if (!blob || !info?.video) return null;
      const index = new VideoIndex(blob, info.video);
      if (asset.source.kind === 'file') { const stored = await diskCache.get('proxy', key); if (stored) await this.addProxy(key, stored); }
      this.onVideo?.(asset, index);
      return index;
    });
  }
  async addProxy(key: string, blob: Blob): Promise<void> {
    const info = await openMedia(blob).catch(() => null);
    if (info?.video) this.proxies.set(key, new VideoIndex(blob, info.video));
  }
  /** 预览用的低分辨率版本，未生成时返回 null */
  proxy(asset: Asset): VideoIndex | null { return this.proxies.get(sourceKey(asset)) ?? null; }
  image(asset: Asset): Promise<ImageSet | null> {
    const key = sourceKey(asset), hit = this.images.get(key);
    // 重新插入以记录最近使用
    if (hit) { this.images.delete(key); this.images.set(key, hit); return hit; }
    return this.load(this.images, key, async () => {
      const blob = await this.files.get(asset), set = blob && (await loadImage(blob));
      if (!set) return null;
      this.imageBytes.set(key, set.frames.reduce((n, f) => n + f.bitmap.width * f.bitmap.height * 4, 0));
      let total = 0;
      for (const n of this.imageBytes.values()) total += n;
      // 淘汰后由垃圾回收释放：可能仍有渲染器在引用
      for (const k of this.images.keys()) { if (total <= IMAGE_BYTES) break; const n = this.imageBytes.get(k); if (k === key || n === undefined) continue; this.images.delete(k); this.imageBytes.delete(k); total -= n; }
      return set;
    });
  }
}
