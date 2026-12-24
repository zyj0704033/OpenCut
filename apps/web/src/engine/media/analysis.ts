import type { Asset } from '@opencut/core';
import type { MediaEngine, Waveform } from '@/contracts';
import type { AudioEngine } from './audio/client.ts';
import { sourceKey } from './audio/protocol.ts';
import { MediaFrameSource } from './video/frames.ts';
import type { MediaLibrary } from './video/library.ts';

type Analysis = Pick<MediaEngine, 'getThumbnail' | 'peekThumbnail' | 'getWaveform' | 'peekWaveform' | 'onUpdate'>;
const HEIGHTS = [64, 160, 360], BUDGET = 160 << 20;
interface Job {
  asset: Asset; ms: number; height: number; key: string; urgent: number;
  /** 必须是准确的那一帧；否则可先用附近的关键帧顶替 */
  exact: boolean;
  /** 已有顶替图，空闲时再换成准确的 */
  refine: boolean;
  waiting: ((image: ImageBitmap | null) => void)[];
}

export function createAnalysis(library: MediaLibrary, audio: AudioEngine): Analysis {
  // 丢失的文件回来后重画缩略图与波形
  library.files.onAdded?.((key) => { for (const k of failed) if (k.startsWith(`${key}|`)) failed.delete(k); if (waves.get(key)?.wave === null) waves.delete(key); changed(); });
  const listeners = new Set<() => void>();
  let timer = 0;
  const changed = () => { if (!timer) timer = window.setTimeout(() => { timer = 0; listeners.forEach((l) => l()); }, 80); };

  // ---------- 缩略图 ----------
  const images = new Map<string, { image: ImageBitmap; exact: boolean }>(), failed = new Set<string>();
  let bytes = 0, order = 0, working = false;
  const jobs = new Map<string, Job>();
  const source = new MediaFrameSource(library, { ahead: 0, proxy: true, background: true });
  const store = (key: string, image: ImageBitmap, exact: boolean) => {
    const old = images.get(key);
    if (old) { bytes -= old.image.width * old.image.height * 4; images.delete(key); }
    images.set(key, { image, exact });
    bytes += image.width * image.height * 4;
    for (const [k, e] of images) { if (bytes <= BUDGET) break; if (k !== key) { bytes -= e.image.width * e.image.height * 4; images.delete(k); } }
  };
  const work = async () => {
    if (working) return;
    working = true;
    let last: Job | null = null;
    while (jobs.size) {
      await library.activity.quiet();
      // 最近请求的素材优先（通常正在屏幕上）；同一素材按时间先后，顺序解码最省
      const all = [...jobs.values()], fresh = all.filter((j) => !j.refine), pool = fresh.length ? fresh : all, newest = pool.reduce((a, b) => (b.urgent > a.urgent ? b : a));
      const same = pool.filter((j) => sourceKey(j.asset) === sourceKey(newest.asset)).sort((a, b) => a.ms - b.ms), at = last ? Math.max(0, same.findIndex((j) => j.ms >= last!.ms)) : 0, job: Job = same[at]!;
      jobs.delete(job.key); last = job;
      let image: ImageBitmap | null = null, exact = true;
      try {
        let { ms } = job;
        if (!job.exact && !job.refine && job.asset.type === 'video' && !library.proxy(job.asset)) {
          // 缩略图排得稀疏时（缩小查看长素材），先用误差不超过间隔四分之一的关键帧，几乎立即可得
          const gap = Math.min(ms - (same[at - 1]?.ms ?? -Infinity), (same[at + 1]?.ms ?? Infinity) - ms), near = Number.isFinite(gap) ? (await library.video(job.asset))?.keyNear(ms, gap / 4) ?? null : null;
          if (near !== null) { exact = Math.abs(near - ms) < 20; ms = near; }
        }
        const f = await source.getFrame({ asset: job.asset, sourceMs: ms, stream: 'thumbnail' });
        if (f) image = await shrink(f.source as ImageBitmap | VideoFrame, f.width, f.height, f.rotation, job.height);
      } catch { /* 视为没有缩略图 */ }
      if (image) { store(job.key, image, exact); changed(); } else { failed.add(job.key); setTimeout(() => failed.delete(job.key), 3000); }
      const again = jobs.get(job.key);
      if (image && !exact && !again) {
        jobs.set(job.key, { ...job, refine: true, waiting: [] });
        const old = [...jobs.values()].filter((j) => j.refine && !j.waiting.length);
        for (const j of old.slice(0, Math.max(0, old.length - 80))) jobs.delete(j.key);
      }
      for (const resolve of job.waiting) resolve(image);
      // 让出线程，避免连续生成时界面卡顿
      await new Promise((r) => setTimeout(r));
    }
    working = false;
  };
  const place = (asset: Asset, ms: number, height: number) => {
    const h = HEIGHTS.find((x) => height <= x) ?? 360, at = asset.type === 'image' && !asset.durationMs ? 0 : Math.round(Math.max(0, ms) / 100) * 100;
    return { h, at, key: `${sourceKey(asset)}|${at}|${h}` };
  };
  const enqueue = (asset: Asset, { h, at, key }: ReturnType<typeof place>, resolve?: Job['waiting'][number]) => {
    let job = jobs.get(key);
    if (!job) jobs.set(key, (job = { asset, ms: at, height: h, key, urgent: 0, exact: false, refine: false, waiting: [] }));
    job.urgent = ++order;
    if (resolve) { job.exact = true; job.refine = false; job.waiting.push(resolve); }
    void work();
  };
  const usable = (asset: Asset) => asset.type === 'video' || asset.type === 'image';
  const getThumbnail: Analysis['getThumbnail'] = (asset, ms, height) => {
    if (!usable(asset)) return Promise.resolve(null);
    const p = place(asset, ms, height), hit = images.get(p.key);
    if (hit?.exact) return Promise.resolve(hit.image);
    return new Promise((resolve) => enqueue(asset, p, resolve));
  };
  const peekThumbnail: Analysis['peekThumbnail'] = (asset, ms, height) => {
    if (!usable(asset)) return null;
    const p = place(asset, ms, height), hit = images.get(p.key);
    if (hit) { images.delete(p.key); images.set(p.key, hit); return hit.image; }
    if (!failed.has(p.key)) enqueue(asset, p);
    return null;
  };

  // ---------- 波形 ----------
  const waves = new Map<string, { promise: Promise<Waveform | null>; wave: Waveform | null }>();
  audio.onWave = (key, wave) => { const e = waves.get(key); if (e) { e.wave = wave; changed(); } };
  const getWaveform: Analysis['getWaveform'] = (asset) => {
    if (!asset.hasAudio && asset.type !== 'audio') return Promise.resolve(null);
    const key = sourceKey(asset), hit = waves.get(key);
    if (hit) return hit.promise;
    const entry: { promise: Promise<Waveform | null>; wave: Waveform | null } = { wave: null, promise: audio.analyze(asset).catch(() => null) };
    waves.set(key, entry);
    void entry.promise.then((w) => { entry.wave = w; if (w) changed(); else setTimeout(() => waves.delete(key), 3000); });
    return entry.promise;
  };
  return {
    getThumbnail, peekThumbnail, getWaveform,
    peekWaveform(asset) { void getWaveform(asset); return waves.get(sourceKey(asset))?.wave ?? null; },
    onUpdate(l) { listeners.add(l); return () => { listeners.delete(l); }; },
  };
}

/** 缩小并转正 */
async function shrink(source: ImageBitmap | VideoFrame, width: number, height: number, rotation: number, target: number): Promise<ImageBitmap> {
  const h = Math.max(1, Math.min(target, height)), w = Math.max(1, Math.round((h * width) / height));
  if (!rotation) return createImageBitmap(source, { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' });
  const canvas = new OffscreenCanvas(w, h), g = canvas.getContext('2d')!, turned = rotation % 180 !== 0;
  g.translate(w / 2, h / 2); g.rotate((rotation * Math.PI) / 180);
  g.drawImage(source, turned ? -h / 2 : -w / 2, turned ? -w / 2 : -h / 2, turned ? h : w, turned ? w : h);
  return canvas.transferToImageBitmap();
}
