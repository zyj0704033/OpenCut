import type { Asset, Draft } from '@opencut/core';
import { featureDistance, frameFeature, type FrameFeature } from '../lib/scenes.ts';
import { measureFrame, type FrameLook } from '../lib/montage.ts';
import type { JobContext } from '../jobs.ts';
import { cacheKey, Notice, readCache, sampleFrames, smallSize, writeCache } from './common.ts';
import { detectCuts } from './scenes.ts';

/** 抽样浏览一段素材：每处是否清晰、曝光是否正常、动得多不多。结果存在本机 */
export async function scanLooks(asset: Asset, range: { startMs: number; endMs: number }, job: JobContext, progress: (r: number) => void = () => undefined): Promise<FrameLook[]> {
  const key = cacheKey('looks', asset, range.startMs, range.endMs), known = await readCache<FrameLook[]>(key);
  if (known) return known;
  const length = range.endMs - range.startMs, count = Math.max(1, Math.min(160, Math.round(length / 500))), size = smallSize(asset, 96), out: FrameLook[] = [];
  let last: FrameFeature | null = null;
  await sampleFrames(asset, Array.from({ length: count }, (_, i) => Math.round(range.startMs + (length * (i + 0.5)) / count)), size, job, ({ data }, timeMs, i) => {
    const feature = frameFeature(timeMs, data, size.width, size.height);
    out.push({ timeMs, ...measureFrame(data, size.width, size.height), change: last ? featureDistance(last, feature) : 0 });
    last = feature;
    progress((i + 1) / count);
  });
  if (out[1]) out[0]!.change = out[1].change;
  await writeCache(key, out);
  return out;
}
/** 画面切换点。逐帧比对较慢，太长的素材只用已有的分析结果 */
export async function cutsOf(asset: Asset, range: { startMs: number; endMs: number }, job: JobContext, progress?: (r: number) => void): Promise<number[]> {
  const known = asset.analysis?.shots;
  if (known?.length) return known.slice(1).map((s) => s.startMs).filter((t) => t > range.startMs && t < range.endMs);
  return range.endMs - range.startMs > 180_000 ? [] : detectCuts(asset, range, job, 0.5, progress);
}

/** 把素材按时间铺成一张带时刻标注的缩略图拼图，让能看图的模型一眼看完整段内容 */
export async function contactSheet(draft: Draft, assetId: string, job: JobContext, o: { count: number; fromMs?: number | undefined; toMs?: number | undefined }): Promise<{ blob: Blob; timesMs: number[] }> {
  const asset = draft.assets[assetId];
  if (!asset || (asset.type !== 'video' && asset.type !== 'image')) throw new Notice(`${assetId} 不是视频或图片素材，现有：${Object.values(draft.assets).filter((a) => a.type === 'video' || a.type === 'image').map((a) => `${a.id}(${a.name})`).join(', ') || '无'}`);
  const from = o.fromMs ?? 0, to = Math.min(o.toMs ?? asset.durationMs, asset.durationMs || Infinity), count = asset.type === 'image' ? 1 : o.count;
  if (asset.type === 'video' && to - from < 1) throw new Notice(`时间范围无效，素材长 ${asset.durationMs}ms`);
  const times = Array.from({ length: count }, (_, i) => (asset.type === 'image' ? 0 : Math.round(from + ((to - from) * (i + 0.5)) / count)));
  const cell = smallSize(asset, asset.height > asset.width ? 240 : 256), columns = count === 1 ? 1 : Math.min(count, asset.height > asset.width ? 6 : 4), rows = Math.ceil(count / columns), gap = 4;
  const sheet = new OffscreenCanvas(columns * (cell.width + gap) - gap, rows * (cell.height + gap) - gap), g = sheet.getContext('2d')!;
  g.fillStyle = '#111'; g.fillRect(0, 0, sheet.width, sheet.height);
  g.font = '600 15px sans-serif'; g.textBaseline = 'top';
  await sampleFrames(asset, times, cell, job, (pixels, timeMs, i) => {
    const x = (i % columns) * (cell.width + gap), y = Math.floor(i / columns) * (cell.height + gap), label = `${(timeMs / 1000).toFixed(1)}s`;
    g.putImageData(pixels, x, y);
    g.fillStyle = 'rgba(0,0,0,.7)'; g.fillRect(x, y, g.measureText(label).width + 10, 21);
    g.fillStyle = '#fff'; g.fillText(label, x + 5, y + 3);
    job.update('浏览素材', (i + 1) / count);
  });
  return { blob: await sheet.convertToBlob({ type: 'image/jpeg', quality: 0.8 }), timesMs: times };
}
