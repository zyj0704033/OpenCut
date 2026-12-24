import { call, captionDefaults, clipEnd, evenWords, findClip, type CaptionHighlight, type Draft, type MediaSegment, type RawCall, type TextClip, type TextStylePatch } from '@opencut/core';
import { retimeWords, alignScript } from '../lib/align.ts';
import { captionWidth, segmentWords, segmentsToWords, tidyCues } from '../lib/segment.ts';
import { mergeSpans } from '../lib/spans.ts';
import type { Cue, Segment, TimedWord } from '../lib/words.ts';
import type { AsrModel } from '../models/registry.ts';
import { clipsOf, Notice, percent, soundSegments, sourceSpan, toTimeline, type FeatureContext, type FeatureResult } from './common.ts';
import { transcribeAsset, transcriptCall, type Transcript } from './transcript.ts';

export interface CaptionOptions {
  clipIds?: string[] | undefined;
  model: AsrModel['id'];
  language: string | null;
  /** 替换当前时间线已有的字幕 */
  replace: boolean;
  highlight?: CaptionHighlight | null;
  /** 没有旧字幕可沿用时，套用这个花字 */
  presetId?: string | undefined;
  /** 用保留语气词的方式识别；刚做过口误清理时可直接用同一份结果 */
  verbatim?: boolean;
  onPartial?: (lines: string[]) => void;
}
export const captionClips = (draft: Draft, sequenceId: string): TextClip[] => clipsOf(draft, sequenceId).filter((c): c is TextClip => c.type === 'text' && c.caption !== null).sort((a, b) => a.startMs - b.startMs);
export interface CaptionGroup { id: string; clips: TextClip[] }
export function captionGroups(draft: Draft, sequenceId: string): CaptionGroup[] {
  const map = new Map<string, TextClip[]>();
  for (const c of captionClips(draft, sequenceId)) { const id = c.caption!.groupId; if (map.has(id)) map.get(id)!.push(c); else map.set(id, [c]); }
  return [...map].map(([id, clips]) => ({ id, clips }));
}
const lineWidth = (ctx: FeatureContext): number => { const { fontSize, maxWidth } = captionDefaults(ctx.draft.canvas); return captionWidth(ctx.draft.canvas, fontSize, maxWidth); };

/** 识别时间线上的说话内容，词的时间换算到时间线 */
export async function timelineWords(ctx: FeatureContext, o: Pick<CaptionOptions, 'clipIds' | 'model' | 'language' | 'onPartial' | 'verbatim'>): Promise<{ words: TimedWord[]; language: string; transcripts: [string, Transcript][] }> {
  const segments = soundSegments(ctx, o.clipIds);
  if (!segments.length) throw new Notice(o.clipIds?.length ? '所选片段没有声音' : '时间线上没有可识别的声音，请先添加带人声的视频或音频');
  const byAsset = new Map<string, MediaSegment[]>();
  for (const s of segments) byAsset.set(s.assetId, [...(byAsset.get(s.assetId) ?? []), s]);
  const transcripts: [string, Transcript][] = [];
  const spans = new Map([...byAsset].map(([id, list]) => [id, mergeSpans(list.map(sourceSpan))]));
  const total = [...spans.values()].flat().reduce((n, s) => n + s.endMs - s.startMs, 0) || 1;
  let done = 0;
  for (const [id, list] of spans) {
    const size = list.reduce((n, s) => n + s.endMs - s.startMs, 0);
    const heard = transcripts.flatMap(([, t]) => t.segments.map((s) => s.text));
    transcripts.push([id, await transcribeAsset(ctx.draft.assets[id]!, list, ctx.job, { model: o.model, language: o.language, ...(o.verbatim ? { verbatim: true } : {}), from: done / total, to: (done + size) / total, onPartial: (p: Segment[]) => o.onPartial?.([...heard, ...p.map((s) => s.text)]) })]);
    done += size;
  }
  const words: TimedWord[] = [];
  for (const s of segments) {
    const { startMs, endMs } = sourceSpan(s), all = segmentsToWords(transcripts.find(([id]) => id === s.assetId)![1].segments);
    const mine = all.filter((w) => (w.startMs + w.endMs) / 2 >= startMs && (w.startMs + w.endMs) / 2 <= endMs)
      .map((w) => ({ text: w.text, startMs: Math.round(toTimeline(s, w.startMs)), endMs: Math.round(toTimeline(s, w.endMs)) }));
    // 两处同时说话时以先处理的为准，避免字幕交错
    words.push(...mine.filter((w) => !words.some((x) => x.endMs > w.startMs + 1 && x.startMs < w.endMs - 1)));
  }
  words.sort((a, b) => a.startMs - b.startMs);
  return { words, language: transcripts[0]![1].language, transcripts };
}

/** 字幕的收尾余量不超出内容结尾，否则成片末尾会多出黑画面 */
function withinContent(ctx: FeatureContext, cues: Cue[]): Cue[] {
  const end = Math.max(0, ...clipsOf(ctx.draft, ctx.sequenceId).filter((c) => !(c.type === 'text' && c.caption)).map(clipEnd));
  return cues.map((c) => ({ ...c, endMs: Math.max(c.startMs + 1, Math.min(c.endMs, end)) }));
}
export async function autoCaptions(ctx: FeatureContext, o: CaptionOptions): Promise<FeatureResult> {
  const { words, language, transcripts } = await timelineWords(ctx, o);
  if (!words.length) throw new Notice('没有识别到说话内容');
  const cues = withinContent(ctx, segmentWords(words, { maxWidth: lineWidth(ctx) }));
  return {
    calls: [...transcripts.map(([id, t]) => transcriptCall(ctx.draft.assets[id]!, t)), ...captionCalls(ctx, cues, { language, replace: o.replace, highlight: o.highlight ?? null, presetId: o.presetId })],
    summary: `已生成 ${cues.length} 条字幕`, label: '识别字幕',
    data: { language, captions: cues.slice(0, 200).map((c) => `${c.startMs}-${c.endMs} ${c.text}`) },
  };
}

export async function matchScript(ctx: FeatureContext, o: Pick<CaptionOptions, 'clipIds' | 'model' | 'language' | 'replace' | 'highlight' | 'onPartial'> & { script: string }): Promise<FeatureResult> {
  const lines = scriptLines(o.script, lineWidth(ctx));
  if (!lines.length) throw new Notice('请先输入文稿');
  const { words, language, transcripts } = await timelineWords(ctx, o);
  const { cues, score } = alignScript(lines, words);
  if (!cues.length || score < 0.25) throw new Notice('文稿与声音对不上，请检查是否选对了内容');
  const skipped = lines.length - cues.length;
  return {
    calls: [...transcripts.map(([id, t]) => transcriptCall(ctx.draft.assets[id]!, t)), ...captionCalls(ctx, withinContent(ctx, tidyCues(cues)), { language, replace: o.replace, highlight: o.highlight ?? null })],
    summary: `已匹配 ${cues.length} 条字幕，吻合度 ${percent(score)}${skipped ? `；${skipped} 行没有对应的声音，已略过` : ''}`, label: '文稿匹配',
  };
}
/** 用户换行处必断；一行过长时在标点或词边界再断 */
export function scriptLines(script: string, maxWidth: number): string[] {
  return script.split(/\n+/).map((l) => l.trim()).filter(Boolean).flatMap((line) =>
    segmentWords(evenWords(line, 0, 1000 * line.length).map((w) => ({ ...w })), { maxWidth, gapMs: Infinity, maxDurationMs: Infinity }).map((c) => c.text));
}

/** 替换时沿用旧字幕的样式和位置 */
export function captionCalls(ctx: FeatureContext, cues: readonly Cue[], o: { language: string; replace: boolean; highlight: CaptionHighlight | null; presetId?: string | undefined }): RawCall[] {
  const groups = o.replace ? captionGroups(ctx.draft, ctx.sequenceId) : [], old = groups[0]?.clips[0];
  const { presetId, ...style } = old?.text.style ?? {} as TextClip['text']['style'];
  const extra = groups.slice(1).flatMap((g) => g.clips.map((c) => c.id));
  return [
    ...(extra.length ? [call('delete_clips', { clipIds: extra })] : []),
    call('add_captions', {
      captions: cues.map((c) => ({ startMs: Math.max(0, Math.round(c.startMs)), endMs: Math.round(c.endMs), text: c.text, ...(c.words?.length ? { words: c.words } : {}) })),
      language: o.language, sequenceId: ctx.sequenceId, highlight: o.highlight ?? old?.caption?.highlight ?? null,
      ...(old ? { replaceGroupId: groups[0]!.id, style: { ...style, ...(presetId ? { presetId } : {}) } as TextStylePatch, y: old.transform.y } : o.presetId ? { presetId: o.presetId } : {}),
    }),
  ];
}
export const toCue = (c: TextClip): Cue => ({ startMs: c.startMs, endMs: clipEnd(c), text: c.text.content, ...(c.caption?.words.length ? { words: c.caption.words.map((w) => ({ text: w.text, startMs: w.startMs + c.startMs, endMs: w.endMs + c.startMs })) } : {}) });

/** 组内各条样式位置都一致、没有单独加动画或局部样式，可以整组重建而不丢东西 */
function uniform(group: CaptionGroup): boolean {
  const look = ({ text, transform, opacity, blendMode, animations, keyframes, disabled, groupId, linkId, caption }: TextClip) =>
    JSON.stringify([text.style, text.runs, text.template, transform, opacity, blendMode, animations, keyframes, disabled, groupId, linkId, caption!.highlight]);
  const first = group.clips[0]!, plain = !first.text.runs.length && !first.text.template && !Object.keys(first.keyframes).length && !first.groupId && !first.linkId && !first.disabled
    && first.opacity === 1 && first.blendMode === 'normal' && Object.values(first.animations).every((a) => a === null) && first.transform.rotation === 0;
  return plain && group.clips.every((c) => look(c) === look(first));
}
/**
 * 批量改字幕文字（校对、翻译、查找替换）。texts 为 片段 ID → 新文字，空字符串表示删除。
 * 样式统一的整组重建，逐词时间按新旧文字对齐保留；否则逐条改字，保住每条各自的样式。
 */
export function rewriteCaptions(ctx: Pick<FeatureContext, 'draft' | 'sequenceId'>, groupId: string, texts: ReadonlyMap<string, string>): RawCall[] {
  const group = captionGroups(ctx.draft, ctx.sequenceId).find((g) => g.id === groupId);
  if (!group) return [];
  const changed = group.clips.filter((c) => texts.has(c.id) && texts.get(c.id) !== c.text.content);
  if (!changed.length) return [];
  const timed = changed.some((c) => c.caption!.words.length && texts.get(c.id));
  if (!timed || !uniform(group)) {
    const removed = changed.filter((c) => !texts.get(c.id)).map((c) => c.id);
    return [...changed.filter((c) => texts.get(c.id)).map((c) => call('set_text', { clipId: c.id, content: texts.get(c.id)! })), ...(removed.length ? [call('delete_clips', { clipIds: removed })] : [])];
  }
  const first = group.clips[0]!, cues = group.clips.flatMap((c) => { const t = texts.get(c.id); return t === undefined ? [toCue(c)] : t ? [retext(toCue(c), t)] : []; });
  if (!cues.length) return [call('delete_clips', { clipIds: group.clips.map((c) => c.id) })];
  const { scale, x } = first.transform;
  const made = call('add_captions', {
    captions: cues.map((c) => ({ startMs: Math.round(c.startMs), endMs: Math.round(c.endMs), text: c.text, ...(c.words?.length ? { words: c.words } : {}) })),
    replaceGroupId: groupId, style: first.text.style as TextStylePatch, y: first.transform.y, language: first.caption!.language, highlight: first.caption!.highlight, sequenceId: ctx.sequenceId,
  });
  return scale === 1 && x === 0 ? [made] : [made, { name: 'set_text_style', params: { captionGroupId: '$0.captionGroupId', scale, x } }];
}
/** 改一条字幕的文字：没有样式差异时用逐词重新对齐，保住卡拉 OK 时间 */
export const retext = (cue: Cue, text: string): Cue => ({ ...cue, text, ...(cue.words?.length ? { words: retimeWords(text, cue.words, cue.startMs, cue.endMs) } : {}) });
export const trackOfGroup = (draft: Draft, group: CaptionGroup): string | null => findClip(draft, group.clips[0]!.id)?.track.id ?? null;
