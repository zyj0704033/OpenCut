import type { Asset } from '@opencut/core';
import type { AssetFiles, FrameSource, MediaEngine, Waveform } from '@/contracts';
import { loadBuffer } from './audio.ts';

type Analysis = Pick<MediaEngine, 'getThumbnail' | 'peekThumbnail' | 'getWaveform' | 'peekWaveform' | 'onUpdate'>;
const PEAK_RATE = 100;

export function createAnalysis(files: AssetFiles, createFrames: () => FrameSource): Analysis {
  const listeners = new Set<() => void>();
  const images = new Map<string, Promise<ImageBitmap | null>>(), ready = new Map<string, ImageBitmap | null>();
  const waves = new Map<string, Promise<Waveform | null>>(), readyWaves = new Map<string, Waveform | null>();
  let frames: FrameSource | null = null, queue: Promise<unknown> = Promise.resolve(), timer = 0;
  const changed = () => { if (!timer) timer = window.setTimeout(() => { timer = 0; listeners.forEach((l) => l()); }, 80); };
  const bucket = (h: number) => (h <= 64 ? 64 : h <= 160 ? 160 : 360);
  const keyOf = (asset: Asset, ms: number, h: number) => `${JSON.stringify(asset.source)}|${Math.round(ms / 100)}|${bucket(h)}`;
  const getThumbnail: Analysis['getThumbnail'] = (asset, ms, height) => {
    const key = keyOf(asset, ms, height);
    let p = images.get(key);
    if (!p) {
      p = queue.then(async () => {
        frames ??= createFrames();
        const f = await frames.getFrame({ asset, sourceMs: ms, stream: asset.id });
        if (!f) return null;
        const h = Math.min(bucket(height), f.height);
        return createImageBitmap(f.source, { resizeHeight: h, resizeWidth: Math.max(1, Math.round((h * f.width) / f.height)), resizeQuality: 'medium' });
      }).catch(() => null);
      queue = p; images.set(key, p);
      void p.then((i) => { ready.set(key, i); changed(); });
    }
    return p;
  };
  const getWaveform: Analysis['getWaveform'] = (asset) => {
    const key = JSON.stringify(asset.source);
    let p = waves.get(key);
    if (!p) {
      p = loadBuffer(files, asset).then((b) => {
        if (!b) return null;
        const size = b.sampleRate / PEAK_RATE, peaks = new Float32Array(Math.ceil(b.length / size));
        for (let c = 0; c < b.numberOfChannels; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) { const k = Math.floor(i / size), v = Math.abs(d[i]!); if (v > peaks[k]!) peaks[k] = v; } }
        return { rate: PEAK_RATE, peaks };
      });
      waves.set(key, p);
      void p.then((w) => { readyWaves.set(key, w); changed(); });
    }
    return p;
  };
  return {
    getThumbnail, getWaveform,
    peekThumbnail(asset, ms, height) { void getThumbnail(asset, ms, height); return ready.get(keyOf(asset, ms, height)) ?? null; },
    peekWaveform(asset) { void getWaveform(asset); return readyWaves.get(JSON.stringify(asset.source)) ?? null; },
    onUpdate(l) { listeners.add(l); return () => { listeners.delete(l); }; },
  };
}
