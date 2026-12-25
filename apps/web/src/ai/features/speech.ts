import { call, type AudioClip, type Clip, type RawCall, type VideoClip } from '@opencut/core';
import { services } from '@/app/services.ts';
import { findSilences, mergeSpans, type Span } from '../lib/spans.ts';
import { analyzeSpeech, cutRanges, readableSpeech, type MarkKind, type SpeechToken } from '../lib/speech-edit.ts';
import { segmentsToWords } from '../lib/segment.ts';
import type { AsrModel } from '../models/registry.ts';
import { assetOf, hasSound, Notice, rangeCall, requireClips, seconds, soundSegments, sourceSpan, toTimeline, within, type FeatureContext, type FeatureResult } from './common.ts';
import { knownTranscript, storedTranscript, transcribeAsset } from './transcript.ts';

const lengthOf = (spans: readonly Span[]) => spans.reduce((n, s) => n + s.endMs - s.startMs, 0);

/** 智能去静音：只看声音能量，不需要模型 */
export async function removeSilence(ctx: FeatureContext, p: { clipIds?: string[] | undefined; minSilenceMs?: number; paddingMs?: number }): Promise<FeatureResult> {
  const clips = requireClips(ctx, p.clipIds, hasSound(ctx.draft), '有声音的片段');
  const segments = soundSegments(ctx, p.clipIds), ranges: Span[] = [];
  for (const [i, s] of segments.entries()) {
    ctx.job.update('分析声音', i / segments.length);
    const span = sourceSpan(s);
    const pcm = await services().media.decodeAudio(ctx.draft.assets[s.assetId]!, { sampleRate: 16000, mono: true, fromMs: span.startMs, toMs: span.endMs });
    ctx.job.signal.throwIfAborted();
    if (!pcm) continue;
    for (const q of findSilences(pcm.channels[0]!, pcm.sampleRate, { minMs: p.minSilenceMs ?? 500, padMs: p.paddingMs ?? 120 })) {
      const a = toTimeline(s, q.startMs + span.startMs), b = toTimeline(s, q.endMs + span.startMs);
      ranges.push({ startMs: Math.round(Math.min(a, b)), endMs: Math.round(Math.max(a, b)) });
    }
  }
  // 几段声音同时存在时，只有都安静才算静音
  const quiet = subtractSound(ranges, segments).filter((r) => r.endMs - r.startMs > 100);
  if (!quiet.length) throw new Notice('没有找到明显的静音段');
  return { calls: [rangeCall(ctx, clips, quiet)], summary: `已剪掉 ${quiet.length} 段静音，共 ${seconds(lengthOf(quiet))}`, label: '智能去静音', data: { removed: quiet.slice(0, 100) } };
}
function subtractSound(ranges: Span[], segments: readonly { startMs: number; endMs: number }[]): Span[] {
  const need = (t: number) => segments.filter((s) => s.startMs <= t && s.endMs > t).length;
  const have = (t: number) => ranges.filter((r) => r.startMs <= t && r.endMs > t).length;
  const points = [...new Set([...ranges, ...segments].flatMap((x) => [x.startMs, x.endMs]))].sort((a, b) => a - b), out: Span[] = [];
  for (let i = 0; i + 1 < points.length; i++) { const mid = (points[i]! + points[i + 1]!) / 2, n = need(mid); if (n > 0 && have(mid) >= n) out.push({ startMs: points[i]!, endMs: points[i + 1]! }); }
  return mergeSpans(out);
}

export const isSpeechClip = (c: Clip): c is VideoClip | AudioClip => c.type === 'video' || c.type === 'audio';
/** 文稿剪辑的数据：某个片段的逐词文稿，标出语气词、重复与停顿 */
export async function speechTokens(ctx: FeatureContext, clipId: string, o: { model: AsrModel['id']; language: string | null; /** 有现成的字幕文稿时直接用 */ reuse?: boolean; onReused?: () => void; onPartial?: (text: string) => void }): Promise<SpeechToken[]> {
  const [segment] = soundSegments(ctx, [clipId]);
  if (!segment) throw new Notice('该片段没有声音，或是倒放片段');
  const span = sourceSpan(segment), asset = assetOf(ctx.draft, segment.clip);
  if (o.reuse) {
    const t = await knownTranscript(asset, span, { ...o, verbatim: true });
    if (t) return analyzeSpeech(segmentsToWords(t.segments), span);
    // 字幕用的文稿会省去语气词，但足以按文字剪辑
    const loose = (await knownTranscript(asset, span, { ...o, verbatim: false })) ?? storedTranscript(asset, span);
    if (loose) { o.onReused?.(); return analyzeSpeech(segmentsToWords(loose.segments), span); }
  }
  const t = await transcribeAsset(asset, [span], ctx.job, { ...o, verbatim: true, onPartial: (s) => o.onPartial?.(s.map((x) => x.text).join('')) });
  return analyzeSpeech(segmentsToWords(t.segments), span);
}
/** 把文稿上删掉的部分换算成时间线剪切 */
export function speechCuts(ctx: FeatureContext, clipId: string, tokens: readonly SpeechToken[], removed: ReadonlySet<number>): { call: RawCall; ranges: Span[] } | null {
  const [segment] = soundSegments(ctx, [clipId]), clip = requireClips(ctx, [clipId], isSpeechClip, '视频或音频')[0]!;
  if (!segment) return null;
  const ranges = mergeSpans(cutRanges(tokens, removed).map((r) => within(clip, { startMs: toTimeline(segment, r.startMs), endMs: toTimeline(segment, r.endMs) })).filter((r) => r.endMs > r.startMs));
  return ranges.length ? { call: rangeCall(ctx, [clip], ranges), ranges } : null;
}
export async function cleanSpeech(ctx: FeatureContext, p: { clipIds?: string[] | undefined; include?: MarkKind[]; model: AsrModel['id']; language: string | null }): Promise<FeatureResult> {
  const clips = requireClips(ctx, p.clipIds, (c): c is VideoClip | AudioClip => isSpeechClip(c) && hasSound(ctx.draft)(c) && !c.reversed, '有声音的视频或音频');
  const include = new Set(p.include ?? ['filler', 'repeat', 'pause']), count: Record<MarkKind, number> = { filler: 0, repeat: 0, pause: 0 }, ranges: Span[] = [], cut: string[] = [], lines: string[] = [];
  for (const clip of clips) {
    const tokens = await speechTokens(ctx, clip.id, p);
    const removed = new Set(tokens.flatMap((t, i) => (t.mark && include.has(t.mark) ? [i] : [])));
    for (const i of removed) { count[tokens[i]!.mark!]++; if (tokens[i]!.kind === 'word') cut.push(tokens[i]!.text); }
    ranges.push(...(speechCuts(ctx, clip.id, tokens, removed)?.ranges ?? []));
    const [segment] = ctx.suggest ? soundSegments(ctx, [clip.id]) : [];
    if (segment) lines.push(`片段 ${clip.id}：`, ...readableSpeech(tokens, (ms) => Math.round(toTimeline(segment, ms))));
  }
  const evidence = { transcript: lines, format: '每行为「起-止 时间线毫秒 文字」，方括号里是规则标出的删除建议。没标出的也可能该删，标出的也可能该留' };
  if (!ranges.length && ctx.suggest) return { calls: [], label: '清理口误', summary: '规则没有标出要删的内容', data: evidence };
  if (!ranges.length) throw new Notice('没有找到需要清理的语气词、重复或停顿');
  const merged = mergeSpans(ranges);
  return {
    calls: [rangeCall(ctx, clips, merged)], label: '清理口误',
    summary: `已清理 ${[count.filler && `${count.filler} 处语气词`, count.repeat && `${count.repeat} 处重复`, count.pause && `${count.pause} 处停顿`].filter(Boolean).join('、')}，共 ${seconds(lengthOf(merged))}`,
    data: ctx.suggest ? evidence : { removedWords: cut },
  };
}
/** 一键优化人声：降噪并统一响度，处理在播放和导出的同一条声音链路上完成 */
export async function enhanceVoice(ctx: FeatureContext, p: { clipIds?: string[] | undefined; denoise?: boolean; normalize?: boolean }): Promise<FeatureResult> {
  const clips = requireClips(ctx, p.clipIds, hasSound(ctx.draft), '有声音的片段');
  const properties = { ...(p.denoise !== false ? { 'audio.denoise': true } : {}), ...(p.normalize !== false ? { 'audio.normalize': true } : {}) };
  return { calls: [call('set_properties', { clipIds: clips.map((c) => c.id), properties })], summary: `已为 ${clips.length} 个片段${p.denoise !== false ? '降噪' : ''}${p.denoise !== false && p.normalize !== false ? '并' : ''}${p.normalize !== false ? '统一响度' : ''}`, label: '优化人声' };
}
