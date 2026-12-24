import { audioAssetOf, call, catalog, clipEnd, getSequence, sequenceDuration, type AudioClip, type RawCall } from '@opencut/core';
import { services } from '@/app/services.ts';
import { duckKeyframes } from '../lib/duck.ts';
import { findSilences, mergeSpans, subtract, type Span } from '../lib/spans.ts';
import { clipsOf, Notice, requireClips, soundSegments, sourceSpan, toTimeline, type FeatureContext, type FeatureResult } from './common.ts';

/** 时间线上有人声（或其他原声）的区间。只看声音能量，不需要模型 */
export async function voiceSpans(ctx: FeatureContext, exceptIds: ReadonlySet<string> = new Set()): Promise<Span[]> {
  const segments = soundSegments(ctx).filter((s) => !exceptIds.has(s.id.split('/')[0]!)), out: Span[] = [];
  for (const [i, s] of segments.entries()) {
    ctx.job.update('分析声音', i / segments.length);
    const span = sourceSpan(s), pcm = await services().media.decodeAudio(ctx.draft.assets[s.assetId]!, { sampleRate: 16000, mono: true, fromMs: span.startMs, toMs: span.endMs });
    ctx.job.signal.throwIfAborted();
    const samples = pcm?.channels[0];
    if (!samples?.length || samples.every((v) => Math.abs(v) < 0.004)) continue;
    const quiet = findSilences(samples, pcm!.sampleRate, { minMs: 400, padMs: 60 });
    for (const q of subtract([{ startMs: 0, endMs: span.endMs - span.startMs }], quiet)) {
      const a = toTimeline(s, q.startMs + span.startMs), b = toTimeline(s, q.endMs + span.startMs);
      out.push({ startMs: Math.round(Math.min(a, b)), endMs: Math.round(Math.max(a, b)) });
    }
  }
  return mergeSpans(out, 120);
}

/** 内置配乐，或来自文件但没有逐字稿的长音频 */
export function musicClips(ctx: FeatureContext): AudioClip[] {
  return clipsOf(ctx.draft, ctx.sequenceId).filter((c): c is AudioClip => {
    const a = c.type === 'audio' && !c.disabled ? ctx.draft.assets[c.assetId] : undefined;
    return Boolean(a && (a.source.kind === 'resource' ? a.source.resourceId.startsWith('music_') : c.durationMs > 15_000 && !a.analysis?.transcript?.length && !c.linkId));
  });
}

/** 说话时自动压低配乐，停顿时恢复 */
export async function duckMusic(ctx: FeatureContext, p: { clipIds?: string[] | undefined; level?: number | undefined }): Promise<FeatureResult> {
  const music = p.clipIds?.length ? requireClips(ctx, p.clipIds, (c): c is AudioClip => c.type === 'audio', '音频') : musicClips(ctx);
  if (!music.length) throw new Notice('时间线上没有配乐');
  const speech = await voiceSpans(ctx, new Set(music.map((c) => c.id)));
  if (!speech.length) throw new Notice('没有听到人声，不需要压低配乐');
  const calls: RawCall[] = [];
  let points = 0;
  for (const c of music) {
    const base = c.audio.volume || 0.5, keys = duckKeyframes(speech, { startMs: c.startMs, endMs: clipEnd(c) }, { base, low: Math.min(base, p.level ?? 0.14) });
    if (!keys.length) continue;
    if (c.keyframes['audio.volume']) calls.push(call('remove_keyframes', { clipId: c.id, path: 'audio.volume' }));
    points += keys.length;
    calls.push(call('add_keyframes', { clipId: c.id, keyframes: keys.map((k) => ({ path: 'audio.volume', timeMs: k.timeMs, value: Math.round(k.value * 1000) / 1000 })) }));
  }
  if (!points) throw new Notice('配乐与人声没有重叠，不需要压低');
  return { calls, summary: '配乐会在说话时自动降低', label: '人声闪避' };
}

/** 从头铺满的配乐：不够长时在整小节处接上下一遍，结尾淡出。命令之间的引用从 offset 开始计 */
export function musicBedCalls(ctx: Pick<FeatureContext, 'draft' | 'sequenceId'>, musicId: string, o: { volume: number; totalMs?: number; offset?: number }): RawCall[] {
  const r = catalog.getOf('music', musicId);
  if (!r) throw new Notice(`没有配乐 ${musicId}`);
  const total = o.totalMs ?? sequenceDuration(getSequence(ctx.draft, ctx.sequenceId)!), calls: RawCall[] = [], bar = (60_000 / (r.bpm ?? 120)) * 4, usable = audioAssetOf(r).durationMs;
  if (total < 500) throw new Notice('时间线还是空的');
  // 每遍取整数个小节，接缝处仍在拍上
  const loop = Math.max(bar, Math.floor((usable - 1500) / bar) * bar);
  let track = -1;
  for (let at = 0; at < total - 300; at += loop) {
    const last = at + loop >= total - 300, durationMs = Math.round(Math.min(last ? usable : loop, total - at)), index = (o.offset ?? 0) + calls.length;
    calls.push({ name: 'add_clip', params: { assetId: musicId, atMs: Math.round(at), durationMs, sequenceId: ctx.sequenceId, trackId: track < 0 ? 'new' : `$${track}.trackId` } });
    if (track < 0) track = index;
    calls.push({ name: 'set_properties', params: { clipIds: [`$${index}.clipId`], properties: { 'audio.volume': o.volume, ...(at === 0 ? { 'audio.fadeInMs': 400 } : {}), ...(last ? { 'audio.fadeOutMs': Math.min(1800, Math.round(durationMs / 3)) } : {}) } } });
  }
  return calls;
}
