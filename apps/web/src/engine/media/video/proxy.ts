import type { Asset } from '@opencut/core';
import { sourceKey } from '../audio/protocol.ts';
import { diskCache } from '../io/cache.ts';
import type { MediaLibrary } from './library.ts';
import type { VideoIndex } from './stream.ts';

/** 超过 1080p 的素材自动在后台生成代理 */
const HEAVY_PIXELS = 1920 * 1088 * 1.1;
/** 倒放要成段解码，关键帧间隔过长的素材也值得生成代理 */
const LONG_GOP = 90;
/** 前台安静这么久后才继续 */
const IDLE = 800;

/** 代理生成队列。只影响预览流畅度，导出始终使用原片。 */
export class ProxyBuilder {
  private readonly library: MediaLibrary;
  private worker: Worker | null = null;
  private readonly requested = new Set<string>();
  private readonly outstanding = new Set<string>();
  private paused = false; private holds = 0; private timer: ReturnType<typeof setTimeout> | undefined;
  /** 有新的代理可用 */
  onReady: (() => void) | null = null;
  constructor(library: MediaLibrary) {
    this.library = library;
    library.activity.onBusy(() => this.update());
    library.onVideo = (asset, index) => { if (index.track.codedWidth * index.track.codedHeight > HEAVY_PIXELS) this.request(asset, index); };
  }
  /** 时间线上倒放使用了该素材 */
  reversed(asset: Asset): void { void this.library.video(asset).then((index) => { if (index && index.longestGop > LONG_GOP) this.request(asset, index); }); }
  private request(asset: Asset, index: VideoIndex): void {
    const key = sourceKey(asset);
    // 代理的编码不带透明通道，透明素材始终用原片
    if (index.track.alpha || asset.source.kind !== 'file' || this.requested.has(key) || this.library.proxy(asset)) return;
    this.requested.add(key); this.outstanding.add(key);
    this.start().postMessage({ key, blob: index.blob });
    this.update();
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
  /** 导出期间让出算力，返回恢复函数 */
  hold(): () => void { this.holds++; this.update(); let held = true; return () => { if (held) { held = false; this.holds--; this.update(); } }; }
  /** 正在取帧、播放、拖动时暂停，操作间隙才生成：高分辨率素材的解码很容易占满机器，首帧和定位会因此慢几十倍 */
  private update(): void {
    clearTimeout(this.timer);
    if (!this.outstanding.size) return;
    const rest = this.holds ? Infinity : IDLE - this.library.activity.quietFor, paused = rest > 0;
    if (paused !== this.paused) { this.paused = paused; this.worker?.postMessage({ pause: paused }); }
    if (paused && rest < Infinity) this.timer = setTimeout(() => this.update(), Math.max(20, rest));
  }
  dispose(): void { clearTimeout(this.timer); this.worker?.terminate(); this.worker = null; }
}
