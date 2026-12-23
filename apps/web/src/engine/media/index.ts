import type { AssetFiles, ContentRenderer, MatteProvider, MediaEngine, RenderEngine } from '@/contracts';
import { decodeAudio, renderAudio } from './audio.ts';
import { createExporter } from './exporter.ts';
import { ElementFrameSource } from './frames.ts';
import { createPlayer } from './player.ts';
import { probe } from './probe.ts';
import { createAnalysis } from './thumbnails.ts';

export interface MediaDeps { files: AssetFiles; render: RenderEngine; content: ContentRenderer; mattes: MatteProvider }

export function createMediaEngine(deps: MediaDeps): MediaEngine {
  const { files } = deps;
  const createFrameSource = () => new ElementFrameSource(files);
  return {
    probe, createFrameSource, ...createAnalysis(files, createFrameSource),
    decodeAudio: (asset, options) => decodeAudio(files, asset, options),
    renderAudio: (draft, options) => renderAudio(files, draft, options),
    player: createPlayer(deps, createFrameSource),
    exporter: createExporter(deps, createFrameSource),
  };
}
