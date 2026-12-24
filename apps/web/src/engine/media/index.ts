import type { AssetFiles, ContentRenderer, FaceProvider, MatteProvider, MediaEngine, RenderEngine } from '@/contracts';
import { createAnalysis } from './analysis.ts';
import { AudioEngine } from './audio/client.ts';
import { createCameraAnalyzer } from './camera.ts';
import { createExporter } from './exporter.ts';
import { diskCache } from './io/cache.ts';
import { pruneExports } from './io/sink.ts';
import { createPlayer } from './player.ts';
import { probe } from './probe.ts';
import { MediaFrameSource } from './video/frames.ts';
import { MediaLibrary } from './video/library.ts';
import { ProxyBuilder } from './video/proxy.ts';

export interface MediaDeps { files: AssetFiles; render: RenderEngine; content: ContentRenderer; mattes: MatteProvider; faces: FaceProvider }

export function createMediaEngine(deps: MediaDeps): MediaEngine {
  const library = new MediaLibrary(deps.files), audio = new AudioEngine(deps.files), proxies = new ProxyBuilder(library), player = createPlayer(deps, library, audio, proxies);
  deps.files.onAdded?.((key) => { audio.forget(key); if (library.restored(key)) player.refresh(); });
  // 启动后空闲时清理：已删除素材的缓存、一天前的导出文件
  setTimeout(() => { void diskCache.prune(); void pruneExports(0, 24 * 3600_000); }, 15_000);
  return {
    probe, ...createAnalysis(library, audio),
    createFrameSource: () => new MediaFrameSource(library),
    decodeAudio: audio.decode,
    renderAudio: audio.render,
    camera: createCameraAnalyzer(),
    player,
    exporter: createExporter(deps, { library, audio, proxies }),
  };
}
