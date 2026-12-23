import { call, catalog, clipEnd, executeCommands, mainTrack, getSequence, sourceToClipTime, type AudioClip, type Clip, type RawCall, type TimedClip } from '@opencut/core';
import { services } from '@/app/services.ts';
import { detectBeats, pickBeats, type BeatDensity, type BeatResult } from '../lib/beats.ts';
import { assetOf, cacheKey, clipsOf, hasSound, Notice, readCache, requireClips, writeCache, type FeatureContext, type FeatureResult } from './common.ts';

export const DENSITY_LABELS: Record<BeatDensity, string> = { bar: '每小节', half: '每两拍', beat: '每拍', double: '每半拍' };

export async function analyzeBeats(ctx: FeatureContext, clip: { assetId: string }): Promise<BeatResult> {
  const asset = assetOf(ctx.draft, clip);
  // 内置配乐自带准确的节拍
  if (asset.source.kind === 'resource' && asset.analysis?.beatsMs?.length) return { beatsMs: asset.analysis.beatsMs, bpm: asset.analysis.bpm ?? 0, confidence: 1, downbeat: 0 };
  const key = cacheKey('beats', asset), known = await readCache<BeatResult>(key);
  if (known) return known;
  ctx.job.update('分析节拍');
  const pcm = await services().media.decodeAudio(asset, { sampleRate: 22050, mono: true });
  ctx.job.signal.throwIfAborted();
  if (!pcm) throw new Notice('该素材没有声音');
  const samples = pcm.channels[0]!, worker = new Worker(new URL('../worker/beats.worker.ts', import.meta.url), { type: 'module' });
  try {
    const result = await new Promise<BeatResult>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<BeatResult>) => resolve(e.data);
      worker.onerror = (e) => reject(new Error(e.message));
      ctx.job.signal.addEventListener('abort', () => reject(new DOMException('已取消', 'AbortError')), { once: true });
      worker.postMessage({ samples, sampleRate: pcm.sampleRate }, [samples.buffer]);
    });
    await writeCache(key, result);
    return result;
  } finally { worker.terminate(); }
}
const usable = (r: BeatResult) => { if (r.beatsMs.length < 4 || r.confidence < 0.08) throw new Notice('这段声音没有明显的节拍'); return r; };
/** 节拍点落在时间线上的时刻 */
const onTimeline = (clip: TimedClip, sourceMs: readonly number[]) => sourceMs.map((ms) => Math.round(clip.startMs + sourceToClipTime(clip, ms))).filter((t) => t >= clip.startMs && t <= clipEnd(clip)).sort((a, b) => a - b);
export const isMusic = (c: Clip): c is AudioClip => c.type === 'audio' && !c.reversed;

export async function markBeats(ctx: FeatureContext, p: { clipIds?: string[] | undefined; density?: BeatDensity }): Promise<FeatureResult> {
  const sounding = hasSound(ctx.draft);
  const clip = pickMusic(ctx, p.clipIds) ?? requireClips(ctx, p.clipIds, (c): c is Exclude<TimedClip, { type: 'compound' }> => sounding(c) && c.type !== 'compound', '有声音的片段')[0]!;
  const r = usable(await analyzeBeats(ctx, clip)), beats = pickBeats(r, p.density ?? 'beat'), asset = assetOf(ctx.draft, clip);
  const analysis = call('set_asset_analysis', { assetId: asset.id, analysis: { beatsMs: r.beatsMs, bpm: r.bpm } });
  const at = onTimeline(clip, beats);
  // 音频片段自带踩点；视频没有，用时间线标记代替
  const calls: RawCall[] = clip.type === 'audio' ? [analysis, call('set_beats', { clipId: clip.id, beatsMs: beats })] : [analysis, ...at.map((t, i) => call('add_marker', { timeMs: t, name: `节拍 ${i + 1}`, color: '#ffd84d', sequenceId: ctx.sequenceId }))];
  return { calls, summary: `${Math.round(r.bpm)} BPM，已标出 ${at.length} 个节拍点`, label: '标记节拍', data: { bpm: r.bpm, beatsMs: at.slice(0, 400) } };
}
/** 指定的音乐，否则取时间线上最长的音频 */
function pickMusic(ctx: FeatureContext, clipIds?: readonly string[]): AudioClip | null {
  const all = clipsOf(ctx.draft, ctx.sequenceId).filter((c): c is AudioClip => isMusic(c) && !c.disabled);
  return (clipIds?.length ? all.filter((c) => clipIds.includes(c.id)) : all).sort((a, b) => b.durationMs - a.durationMs)[0] ?? null;
}

/** 音乐卡点：按顺序把主轨片段裁到节拍上，让每次切换都踩在拍点 */
export async function syncToBeats(ctx: FeatureContext, p: { audioClipId?: string | undefined; density?: BeatDensity }): Promise<FeatureResult> {
  const music = pickMusic(ctx, p.audioClipId ? [p.audioClipId] : undefined);
  if (!music) throw new Notice('请先在时间线上添加音乐');
  const density = p.density ?? 'half';
  const track = mainTrack(getSequence(ctx.draft, ctx.sequenceId)!), clips = track.clips.filter((c) => c.type === 'video' || c.type === 'image');
  if (clips.length < 2) throw new Notice('主轨上至少要有两个视频或图片片段');
  const points = music.beatsMs.length > 3 && !p.density ? music.beatsMs : pickBeats(usable(await analyzeBeats(ctx, music)), density);
  const beats = onTimeline(music, points);
  if (beats.length < 2) throw new Notice('音乐与画面没有重叠的部分');

  // 逐条试运行：裁短一段后，后面的位置都会变
  let draft = ctx.draft, done = 0;
  const calls: RawCall[] = [];
  const apply = (c: RawCall): boolean => { const r = executeCommands(draft, [c], catalog); if (r.ok) { draft = r.draft; calls.push(c); } return r.ok; };
  if (!draft.settings.mainMagnetic) apply(call('set_settings', { mainMagnetic: true }));
  for (const { id } of clips) {
    const clip = mainTrack(getSequence(draft, ctx.sequenceId)!).clips.find((c) => c.id === id)!, end = clipEnd(clip);
    // 取原结尾之前最近的拍点；片段比一个拍距还短时不动它
    const target = beats.filter((b) => b > clip.startMs + 180 && b <= end + 20).at(-1) ?? (clip.type === 'image' ? beats.find((b) => b > clip.startMs + 180) : undefined);
    if (target === undefined || clip.startMs >= beats.at(-1)!) continue;
    if (Math.abs(target - end) < 20 || apply(call('trim_clip', { clipId: id, endMs: target }))) done++;
  }
  if (!done) throw new Notice('片段都比节拍间隔短，请换更密的节拍');
  if (!music.beatsMs.length) apply(call('set_beats', { clipId: music.id, beatsMs: points }));
  return { calls, summary: `已让 ${done} 个片段的切换点踩在节拍上`, label: '音乐卡点' };
}
