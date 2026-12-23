import { call, clipEnd, sourceToClipTime, type Asset, type VideoClip } from '@opencut/core';
import { services } from '@/app/services.ts';
import type { JobContext } from '../jobs.ts';
import { featureDistance, findCuts, frameFeature, type FrameFeature } from '../lib/scenes.ts';
import { cacheKey, readCache, requireClips, sampleFrames, smallSize, writeCache, type FeatureContext, type FeatureResult, Notice } from './common.ts';

const STEP_MS = 120;
/** 找出素材某区间内的镜头切换点（切换后第一帧的素材时刻） */
export async function detectCuts(asset: Asset, range: { startMs: number; endMs: number }, job: JobContext, sensitivity = 0.5, progress: (r: number) => void = () => undefined): Promise<number[]> {
  const key = cacheKey('cuts', asset, range.startMs, range.endMs, sensitivity), known = await readCache<number[]>(key);
  if (known) return known;
  const size = smallSize(asset, 64), frame = 1000 / (asset.fps || 30), frames = services().media.createFrameSource();
  try {
    const step = Math.max(STEP_MS, frame), times: number[] = [];
    for (let t = range.startMs; t < range.endMs - frame / 2; t += step) times.push(t);
    const features: FrameFeature[] = [];
    await sampleFrames(asset, times, size, job, (p, t, i) => { features.push(frameFeature(t, p.data, size.width, size.height)); progress((i / times.length) * 0.85); }, frames);
    const cuts: number[] = [], found = findCuts(features, sensitivity);
    for (const [i, { index }] of found.entries()) {
      // 在两次采样之间二分，定位到帧
      const before = features[index - 1]!, after = features[index]!;
      let lo = before.timeMs, hi = after.timeMs;
      while (hi - lo > frame * 0.6) {
        const mid = (lo + hi) / 2;
        let f: FrameFeature | null = null;
        await sampleFrames(asset, [mid], size, job, (p, t) => { f = frameFeature(t, p.data, size.width, size.height); }, frames);
        if (!f) break;
        if (featureDistance(f, before) <= featureDistance(f, after)) lo = mid; else hi = mid;
      }
      cuts.push(Math.round(Math.round(hi / frame) * frame));
      progress(0.85 + (0.15 * (i + 1)) / found.length);
    }
    const out = cuts.filter((c) => c > range.startMs + frame && c < range.endMs - frame);
    await writeCache(key, out);
    return out;
  } finally { frames.dispose(); }
}
export const videoClip = (c: { type: string }): c is VideoClip => c.type === 'video' && (c as VideoClip).freezeMs === null;

export async function splitScenes(ctx: FeatureContext, p: { clipIds?: string[] | undefined; sensitivity?: number }): Promise<FeatureResult> {
  const clips = requireClips(ctx, p.clipIds, videoClip, '视频'), calls: FeatureResult['calls'] = [], points: number[] = [];
  const shots = new Map<string, { startMs: number; endMs: number }[]>();
  for (const [i, clip] of clips.entries()) {
    const asset = ctx.draft.assets[clip.assetId]!, range = { startMs: clip.source.startMs, endMs: clip.source.startMs + clip.source.durationMs };
    const cuts = await detectCuts(asset, range, ctx.job, p.sensitivity ?? 0.5, (r) => ctx.job.update('逐帧比对画面', (i + r) / clips.length));
    const edges = [range.startMs, ...cuts, range.endMs];
    shots.set(asset.id, [...(shots.get(asset.id) ?? []), ...edges.slice(1).map((e, k) => ({ startMs: edges[k]!, endMs: e }))]);
    // 从后往前切：左段保留原 ID，前面的切点仍指向它
    const at = cuts.map((c) => Math.round(clip.startMs + sourceToClipTime(clip, c))).filter((t) => t > clip.startMs && t < clipEnd(clip)).sort((a, b) => b - a);
    for (const t of at) calls.push(call('split_clips', { clipIds: [clip.id], atMs: t, sequenceId: ctx.sequenceId }));
    points.push(...at);
  }
  if (!points.length) throw new Notice('没有检测到镜头切换');
  for (const [assetId, list] of shots) calls.push(call('set_asset_analysis', { assetId, analysis: { shots: [...list].sort((a, b) => a.startMs - b.startMs) } }));
  return { calls, summary: `检测到 ${points.length} 处镜头切换，已自动分割`, label: '智能镜头分割', data: { cutsMs: points.sort((a, b) => a - b) } };
}
