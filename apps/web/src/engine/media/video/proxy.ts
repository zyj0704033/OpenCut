import type { Asset } from '@opencut/core';
import { sourceKey } from '../audio/protocol.ts';
import { diskCache } from '../io/cache.ts';
import type { MediaLibrary } from './library.ts';
import type { VideoIndex } from './stream.ts';

/** 超过 1080p 的素材自动在后台生成代理 */
const HEAVY_PIXELS = 1920 * 1088 * 1.1;
/** 倒放要成段解码，关键帧间隔过长的素材也值得生成代理 */
const LONG_GOP = 90;

/** 代理生成队列。只影响预览流畅度，导出始终使用原片。 */
export class ProxyBuilder {
  private readonly library: MediaLibrary;
  private worker: Worker | null = null;
  private readonly requested = new Set<string>();
  private readonly outstanding = new Set<string>();
  private paused = false;
  /** 有新的代理可用 */
  onReady: (() => void) | null = null;
  constructor(library: MediaLibrary) {
    this.library = library;
    library.onVideo = (asset, index) => { if (index.track.codedWidth * index.track.codedHeight > HEAVY_PIXELS) this.request(asset, index); };
  }
  /** 时间线上倒放使用了该素材 */
  reversed(asset: Asset): void { void this.library.video(asset).then((index) => { if (index && index.longestGop > LONG_GOP) this.request(asset, index); }); }
  private request(asset: Asset, index: VideoIndex): void {
    const key = sourceKey(asset);
    if (asset.source.kind !== 'file' || this.requested.has(key) || this.library.proxy(asset)) return;
    this.requested.add(key); this.outstanding.add(key);
    this.start().postMessage({ key, blob: index.blob });
  }
  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = (this.worker = new Worker(new URL('./proxy.worker.ts', import.meta.url), { type: 'module', name: 'opencut-proxy' }));
    worker.onmessage = ({ data }: MessageEvent<{ key: string; ok: boolean }>) => {
      void (async () => {
        if (data.ok) { const file = await diskCache.get('proxy', data.key); if (file) { await this.library.addProxy(data.key, file); this.onReady?.(); } }
        this.outstanding.delete(data.key);
        // 全部完成后释放线程与解码器
        if (!this.outstanding.size && this.worker === worker) { worker.terminate(); this.worker = null; }
      })();
    };
    worker.onerror = (e) => { e.preventDefault(); this.outstanding.clear(); worker.terminate(); this.worker = null; };
    if (this.paused) worker.postMessage({ pause: true });
    return worker;
  }
  /** 播放、导出期间让出算力 */
  pause(paused: boolean): void { if (paused === this.paused) return; this.paused = paused; this.worker?.postMessage({ pause: paused }); }
  dispose(): void { this.worker?.terminate(); this.worker = null; }
}
