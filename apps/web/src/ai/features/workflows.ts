import {
  ROOT, alignToFrame, audioAssetOf, call, canvasSizeForAspect, catalog, clipEnd, getSequence, mainTrack, sequenceDuration, timelineSpeech, RATIO_VALUES,
  type Asset, type AudioResource, type Clip, type Draft, type RawCall, type VideoClip,
} from '@opencut/core';
import { services } from '@/app/services.ts';
import { excitement, groupSpans, hookScore, loudness, pickHighlights, type Moment } from '../lib/highlights.ts';
import { pickMusicStart, planMontage, shotsFrom, type Shot } from '../lib/montage.ts';
import { findSilences, subtract, type Span } from '../lib/spans.ts';
import { fillSlots, styleOf, type FilmStyle } from '../lib/styles.ts';
import type { AsrModel } from '../models/registry.ts';
import { autoCaptions, captionClips, timelineWords } from './captions.ts';
import { assetOf, clipsOf, hasSound, Notice, rangeCall, requireClips, seconds, soundSegments, sourceSpan, toTimeline, type FeatureContext, type FeatureResult } from './common.ts';
import { cutsOf, scanLooks } from './footage.ts';
import { isFootage } from './picture.ts';
import { Recipe } from './recipe.ts';
import { duckMusic, musicBedCalls, musicClips } from './sound-bed.ts';
import { cleanSpeech, enhanceVoice, removeSilence } from './speech.ts';
import { transcriptCall } from './transcript.ts';

const isPicture = (a: Asset | undefined): a is Asset => a?.type === 'video' || a?.type === 'image';
const mainClips = (draft: Draft): Clip[] => mainTrack(getSequence(draft, ROOT)!).clips;
const pictures = (draft: Draft): Asset[] => Object.values(draft.assets).filter(isPicture).filter((a) => a.folder !== '模板占位').sort((a, b) => a.addedAtMs - b.addedAtMs);
const rootOnly = (ctx: FeatureContext) => { if (ctx.sequenceId !== ROOT) throw new Notice('请先回到主时间线'); };
const round = (v: number) => Math.round(v * 10_000) / 10_000;
const today = () => { const d = new Date(); return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`; };
/** 默认草稿名（月日加时间）和占位名不适合当片名 */
const meaningful = (name: string) => name.trim() !== '' && !/^(\d+月\d+日.*|未命名.*|新草稿.*|草稿.*)$/.test(name.trim());

/** 片名：用户给的 > 草稿名 > 开头说的第一句短话 > 日期 */
export function titleFor(draft: Draft, given: string | undefined): string {
  if (given?.trim()) return given.trim();
  if (meaningful(draft.name)) return draft.name.trim();
  const spoken = [...captionClips(draft, ROOT).map((c) => c.text.content), ...timelineSpeech(draft).lines.map((l) => l.text)].slice(0, 6).map((t) => t.replace(/[，。！？,.!?\s]+$/, '').trim()).find((t) => t.length >= 4 && t.length <= 14);
  const d = new Date();
  return spoken ?? `${d.getMonth() + 1}月${d.getDate()}日`;
}

/** 让素材铺满画布的缩放倍数；scale=1 为完整放入 */
function coverScale(asset: Asset, canvas: { width: number; height: number }): number {
  const x = canvas.width / (asset.width || canvas.width), y = canvas.height / (asset.height || canvas.height);
  return Math.max(x, y) / Math.min(x, y);
}

/** 竖长的照片铺进横画面要裁掉上下：人脸多在偏上处，画面略向下移，少裁头顶 */
function focusY(asset: Asset, canvas: { width: number; height: number }, cover: number): number {
  const fit = Math.min(canvas.width / (asset.width || canvas.width), canvas.height / (asset.height || canvas.height)), spare = ((asset.height || canvas.height) * fit * cover) / canvas.height - 1;
  return spare > 0.3 ? round(Math.min(spare / 2, spare * 0.25)) : 0;
}
/** 内置配乐里最适合这条片子的起点，落在小节线上 */
async function musicStart(ctx: FeatureContext, music: AudioResource, targetMs: number): Promise<number> {
  const bar = (60_000 / (music.bpm ?? 120)) * 4, pcm = await services().media.decodeAudio({ ...audioAssetOf(music), id: music.id, folder: '', addedAtMs: 0 }, { sampleRate: 8000, mono: true });
  ctx.job.signal.throwIfAborted();
  const samples = pcm?.channels[0];
  if (!samples?.length) return 0;
  const bars = loudness(samples, pcm!.sampleRate, bar).slice(0, Math.floor((music.durationMs - 1500) / bar)), window = Math.ceil(targetMs / bar) + 1;
  return window >= bars.length ? 0 : Math.round(pickMusicStart(bars, window) * bar);
}

// ---------- 口播精剪 ----------

export interface TalkingHeadOptions { clean: boolean; captions: boolean; zoom: boolean; voice: boolean; music: boolean; style: string; model: AsrModel['id'] }
/** 口播一键精剪：剪掉口误和停顿 → 优化人声 → 推近镜头掩盖跳切 → 字幕 → 轻音乐并在说话时压低 */
export async function talkingHead(ctx: FeatureContext, p: TalkingHeadOptions): Promise<FeatureResult> {
  rootOnly(ctx);
  const r = new Recipe(ctx, [p.clean ? 5 : 1, 0.5, 0.5, 3, 1, 1]), style = styleOf(p.style);
  if (!mainClips(ctx.draft).length) {
    const first = pictures(ctx.draft).filter((a) => a.type === 'video' && a.hasAudio);
    if (!first.length) throw new Notice('请先导入一段有人说话的视频');
    r.apply(first.slice(0, 1).map((a) => call('add_clip', { assetId: a.id })));
  }
  if (!clipsOf(r.draft, ROOT).some((c) => hasSound(r.draft)(c) && !(c.type === 'audio' && r.draft.assets[c.assetId]?.source.kind === 'resource'))) throw new Notice('时间线上没有人声');
  const before = sequenceDuration(r.draft);
  if (p.clean) await r.step('剪掉口误和停顿', 5, (c) => cleanSpeech(c, { model: p.model, language: null }));
  else await r.step('剪掉停顿', 1, (c) => removeSilence(c, {}));
  if (p.voice) await r.step('优化人声', 0.5, (c) => enhanceVoice(c, {}));
  if (p.zoom) await r.step('推近镜头', 0.5, async (c) => punchIn(c));
  if (p.captions) await r.step('生成字幕', 3, (c) => autoCaptions(c, { model: p.model, language: null, replace: true, presetId: style.caption, highlight: { mode: 'color', color: '#ffd400', boxColor: '#ff3b5c' }, verbatim: p.clean }));
  if (p.music) await addMusic(r, style, 0.22);
  const after = sequenceDuration(r.draft);
  return r.finish('口播精剪', { beforeMs: before, afterMs: after });
}

/** 跳切处交替推近，让同一机位的剪切看起来像换了景别 */
function punchIn(ctx: FeatureContext): Pick<FeatureResult, 'calls' | 'summary'> {
  const clips = mainClips(ctx.draft), calls: RawCall[] = [];
  let near = false;
  clips.forEach((c, i) => {
    const last = clips[i - 1];
    // 只处理同一素材被剪开的地方；本来就不同的镜头不动
    if (c.type !== 'video' || last?.type !== 'video' || last.assetId !== c.assetId || last.transition || Math.abs(last.source.startMs + last.source.durationMs - c.source.startMs) < 40) { near = false; return; }
    // 太短的片段沿用前一个景别，避免画面来回闪
    if (last.durationMs >= 1200) near = !near;
    if (near && !['transform.scale', 'transform.y'].some((k) => c.keyframes[k])) calls.push(call('set_properties', { clipIds: [c.id], properties: { 'transform.scale': round(c.transform.scale * 1.12), 'transform.y': round(c.transform.y + 0.02) } }));
  });
  if (!calls.length) throw new Notice('没有需要掩盖的跳切');
  return { calls, summary: `${calls.length} 处跳切加了推近` };
}

/** 加配乐；已有配乐时只做人声闪避 */
async function addMusic(r: Recipe, style: FilmStyle, volume: number, musicId = style.music): Promise<void> {
  await r.step('添加配乐', 1, async (c) => {
    if (musicClips(c).length) throw new Notice('时间线上已有配乐');
    return { calls: musicBedCalls(c, musicId, { volume }), summary: `配乐「${catalog.get(musicId)!.name}」` };
  });
  await r.step('说话时压低配乐', 1, (c) => duckMusic(c, { level: Math.min(0.12, volume * 0.6) }));
}

// ---------- 自动包装 ----------

export interface PackageOptions { title?: string | undefined; style: string; music: boolean; musicId?: string | undefined; transitions: boolean; filter: boolean; ending: boolean }
/** 自动包装：片头标题与音效、统一滤镜、转场、配乐、片尾 */
export async function autoPackage(ctx: FeatureContext, p: PackageOptions): Promise<FeatureResult> {
  rootOnly(ctx);
  const clips = mainClips(ctx.draft), style = styleOf(p.style);
  if (!clips.some(isFootage)) throw new Notice('主轨上还没有画面');
  const r = new Recipe(ctx, [1, 1, 1, 1, 1, 1]), title = titleFor(ctx.draft, p.title), total = sequenceDuration(ctx.draft);
  await r.step('片头标题', 1, async () => ({ calls: titleCalls(style, title, total), summary: `标题「${title}」` }));
  if (p.filter) await r.step('统一滤镜', 1, async (c) => {
    const targets = mainClips(c.draft).filter(isFootage).filter((x) => !x.filter);
    if (!targets.length) throw new Notice('片段已有滤镜');
    return { calls: [call('set_filter', { clipIds: targets.map((x) => x.id), resourceId: style.filter[0], intensity: style.filter[1] })], summary: `滤镜「${catalog.get(style.filter[0])!.name}」` };
  });
  if (p.transitions) await r.step('镜头转场', 1, async (c) => transitionCalls(c.draft, style));
  if (p.ending) await r.step('片尾', 1, async (c) => {
    const end = sequenceDuration(c.draft), length = Math.min(2500, end * 0.3);
    if (end < 8000) throw new Notice('片子很短，不加片尾');
    return { calls: [call('add_text', { templateId: style.ending.template, templateSlots: fillSlots(style.ending.slots, { title, date: today() }), atMs: Math.round(end - length), durationMs: Math.round(length), trackId: 'new' })], summary: '片尾' };
  });
  if (p.music) await addMusic(r, style, clips.some((c) => hasSound(ctx.draft)(c)) ? 0.35 : 0.8, p.musicId);
  return r.finish(`自动包装 · ${style.name}`, { title, style: style.id });
}
function titleCalls(style: FilmStyle, title: string, totalMs: number, atMs = 0): RawCall[] {
  const length = Math.round(Math.min(3000, totalMs * 0.5));
  return [
    call('add_text', { templateId: style.title.template, templateSlots: fillSlots(style.title.slots, { title, date: today() }), atMs, durationMs: length, trackId: 'new' }),
    call('add_clip', { assetId: style.sting, atMs, trackId: 'new' }), { name: 'set_properties', params: { clipIds: ['$1.clipId'], properties: { 'audio.volume': 0.5 } } },
  ];
}
/** 只在换了素材的衔接处加转场，同一段素材的跳切保持硬切 */
function transitionCalls(draft: Draft, style: FilmStyle): Pick<FeatureResult, 'calls' | 'summary'> {
  const clips = mainClips(draft), calls: RawCall[] = [];
  clips.forEach((c, i) => {
    const next = clips[i + 1];
    if (!next || !isFootage(c) || !isFootage(next) || c.transition || c.assetId === next.assetId || next.startMs !== clipEnd(c)) return;
    const durationMs = Math.min(style.transitionMs, Math.floor(Math.min(c.durationMs, next.durationMs) * 0.5));
    if (durationMs >= 120) calls.push(call('add_transition', { clipIds: [c.id], resourceId: style.transitions[calls.length % style.transitions.length]!, durationMs }));
  });
  if (!calls.length) throw new Notice('没有需要转场的衔接处');
  return { calls, summary: `${calls.length} 处转场` };
}

// ---------- 卡点混剪 ----------

export interface MontageOptions { assetIds?: string[] | undefined; style: string; musicId?: string | undefined; targetMs?: number | undefined; title?: string | undefined; ratio?: string | undefined }
interface Source { asset: Asset; startMs: number; endMs: number }
/** 卡点混剪：从一组素材里挑出好看的部分，按音乐节拍排成一条片子。时间线上有片段时用它们，否则用全部素材 */
export async function beatMontage(ctx: FeatureContext, p: MontageOptions): Promise<FeatureResult> {
  rootOnly(ctx);
  const style = styleOf(p.style), existing = mainClips(ctx.draft).filter(isFootage);
  const whole = (a: Asset): Source => ({ asset: a, startMs: 0, endMs: a.type === 'image' ? 0 : a.durationMs });
  const sources: Source[] = p.assetIds?.length ? p.assetIds.map((id) => { const a = ctx.draft.assets[id]; if (!isPicture(a)) throw new Notice(`${id} 不是视频或图片素材`); return whole(a); })
    : existing.length ? existing.map((c) => ({ asset: assetOf(ctx.draft, c), startMs: c.type === 'video' ? c.source.startMs : 0, endMs: c.type === 'video' ? c.source.startMs + c.source.durationMs : 0 })) : pictures(ctx.draft).map(whole);
  if (!sources.length) throw new Notice('请先导入几段视频或图片');
  // 时间线上已有用户自己的音乐就按它的节拍来
  const own = musicClips(ctx).filter((c) => (ctx.draft.assets[c.assetId]?.analysis?.beatsMs?.length ?? 0) > 8)[0], musicId = p.musicId ?? (own ? null : style.music);
  const music = musicId ? catalog.getOf('music', musicId) : undefined;
  if (musicId && !music) throw new Notice(`没有配乐 ${musicId}，可用 search_resources 查找 kind=music`);
  const beat = 60_000 / (music?.bpm ?? 120), r = new Recipe(ctx, [6, 1, 1]);

  const shots: Shot[] = [];
  await r.step('挑选画面', 6, async (c) => {
    for (const [i, s] of sources.entries()) {
      const at = (v: number) => c.job.update(`${i + 1}/${sources.length}「${s.asset.name}」`, (i + v) / sources.length);
      if (s.asset.type === 'image') { for (let k = 0; k < 3; k++) shots.push({ assetId: s.asset.id, startMs: 0, endMs: 60_000, score: 0.7 - k * 0.2, still: true }); at(1); continue; }
      const range = { startMs: s.startMs, endMs: s.endMs }, looks = await scanLooks(s.asset, range, c.job, (v) => at(v * 0.6)), cuts = await cutsOf(s.asset, range, c.job, (v) => at(0.6 + v * 0.4));
      shots.push(...shotsFrom(s.asset.id, looks, range, cuts, Math.max(1500, beat * Math.max(...style.rhythm) * 1.1)));
    }
    if (!shots.length) throw new Notice('这些素材里没有可用的画面');
    return { calls: [], summary: '' };
  }, true);

  const material = new Set(shots.map((s) => s.assetId)).size, target = Math.min(p.targetMs ?? Math.min(30_000, Math.max(8000, material * beat * 5)), 90_000);
  const startMs = music ? (await musicStart(ctx, music, target)) : 0;
  const beats = own ? own.beatsMs.length > 8 ? own.beatsMs : ctx.draft.assets[own.assetId]!.analysis!.beatsMs! : Array.from({ length: Math.floor((music!.durationMs - 1500 - startMs) / beat) }, (_, i) => Math.round(i * beat));
  const origin = beats[0]!, plan = planMontage(shots, beats.map((b) => b - origin), style.rhythm, target);
  if (!plan.length) throw new Notice('素材太短，排不出卡点混剪');
  // 剪切点先对齐到帧再求时长，几十个镜头接起来误差也不累积
  const { fps } = ctx.draft.canvas, edges = [...plan.map((c) => c.atMs), plan.at(-1)!.atMs + plan.at(-1)!.durationMs].map((t) => alignToFrame(t, fps)), total = edges.at(-1)!;
  plan.forEach((c, i) => { c.durationMs = edges[i + 1]! - edges[i]!; });

  await r.step('按节拍剪接', 1, async (c) => {
    const calls: RawCall[] = [], old = mainClips(c.draft);
    if (old.length) calls.push(call('delete_clips', { clipIds: old.map((x) => x.id) }));
    if (!c.draft.settings.mainMagnetic) calls.push(call('set_settings', { mainMagnetic: true }));
    const empty = clipsOf(c.draft, ROOT).length === old.length, first = c.draft.assets[plan[0]!.assetId]!;
    const ratio = p.ratio ?? (empty && !old.length ? (first.height > first.width ? '9:16' : '16:9') : undefined), canvas = ratio ? canvasSizeForAspect(RATIO_VALUES[ratio] ?? 16 / 9) : c.draft.canvas;
    if (ratio) calls.push(call('set_canvas', { ratio: ratio as Draft['canvas']['ratio'] }));
    const added = calls.length;
    for (const cut of plan) calls.push(call('add_clip', { assetId: cut.assetId, trackId: 'main', ...(cut.still ? {} : { sourceStartMs: cut.sourceStartMs }), durationMs: cut.durationMs }));
    plan.forEach((cut, i) => {
      const id = `$${added + i}.clipId`, asset = c.draft.assets[cut.assetId]!, cover = coverScale(asset, canvas);
      calls.push({ name: 'set_properties', params: { clipIds: [id], properties: { 'transform.scale': round(cover), 'transform.y': focusY(asset, canvas, cover), ...(asset.hasAudio ? { 'audio.volume': 0.12 } : {}) } } });
      // 图片静止不动会显得呆板：交替推近和拉远
      if (cut.still || cut.durationMs > beat * 3) { const [a, b] = i % 2 ? [1.1, 1] : [1, 1.1]; calls.push({ name: 'add_keyframes', params: { clipId: id, keyframes: [{ path: 'transform.scale', timeMs: 0, value: round(cover * a), easing: 'linear' }, { path: 'transform.scale', timeMs: Math.max(1, cut.durationMs - 40), value: round(cover * b) }] } }); }
    });
    // 每逢长镜头开头用转场，其余保持硬切，才有卡点的力度
    let used = 0;
    plan.forEach((cut, i) => {
      const next = plan[i + 1];
      if (!next || next.durationMs < beat * 1.8 || i % 2 === 0) return;
      calls.push({ name: 'add_transition', params: { clipIds: [`$${added + i}.clipId`], resourceId: style.transitions[used++ % style.transitions.length]!, durationMs: Math.round(Math.min(style.transitionMs, cut.durationMs * 0.5, next.durationMs * 0.5)), audioCrossfade: false } });
    });
    return { calls, summary: `${plan.length} 个镜头，共 ${seconds(total)}` };
  }, true);

  await r.step('配乐与包装', 1, async (c) => {
    const calls: RawCall[] = [], span = sequenceDuration(getSequence(c.draft, ROOT)!), cut = Math.min(total, mainClips(c.draft).reduce((n, x) => Math.max(n, clipEnd(x)), 0) || span);
    if (own) calls.push(call('trim_clip', { clipId: own.id, endMs: Math.min(clipEnd(own), own.startMs + cut) }), call('set_properties', { clipIds: [own.id], properties: { 'audio.fadeOutMs': 1200 } }));
    else {
      calls.push(call('add_clip', { assetId: music!.id, atMs: 0, ...(startMs ? { sourceStartMs: startMs } : {}), durationMs: cut, trackId: 'new' }), { name: 'set_properties', params: { clipIds: ['$0.clipId'], properties: { 'audio.volume': 0.85, 'audio.fadeOutMs': 1200, ...(startMs ? { 'audio.fadeInMs': 120 } : {}) } } }, { name: 'set_beats', params: { clipId: '$0.clipId' } });
    }
    calls.push(call('add_filter_clip', { resourceId: style.filter[0], intensity: style.filter[1], atMs: 0, durationMs: cut }));
    const title = p.title?.trim() || (meaningful(c.draft.name) ? c.draft.name.trim() : '');
    if (title) { const offset = calls.length; calls.push(...titleCalls(style, title, cut).map((x) => ({ ...x, params: JSON.parse(JSON.stringify(x.params).replace(/"\$(\d+)\./g, (_, n: string) => `"$${Number(n) + offset}.`)) as Record<string, unknown> }))); }
    return { calls, summary: `${own ? '沿用你的音乐' : `配乐「${music!.name}」`}、滤镜「${catalog.get(style.filter[0])!.name}」${title ? `、标题「${title}」` : ''}` };
  });
  return r.finish(`卡点混剪 · ${style.name}`, { cuts: plan.length, durationMs: total });
}

// ---------- 长视频提取精华 ----------

export interface HighlightOptions { clipIds?: string[] | undefined; targetMs: number; captions: boolean; model: AsrModel['id']; useTranscript: boolean }
/** 长视频剪精华：按声音起伏、说话内容和画面变化给每一段打分，留下最精彩的几段，按原顺序接起来 */
export async function extractHighlights(ctx: FeatureContext, p: HighlightOptions): Promise<FeatureResult> {
  rootOnly(ctx);
  const r = new Recipe(ctx, [p.useTranscript ? 6 : 0.1, 3, 1, 2]);
  if (!mainClips(ctx.draft).length) {
    const longest = pictures(ctx.draft).filter((a) => a.type === 'video').sort((a, b) => b.durationMs - a.durationMs)[0];
    if (!longest) throw new Notice('请先导入一段视频');
    r.apply([call('add_clip', { assetId: longest.id })]);
  }
  const clips = p.clipIds?.length ? requireClips({ ...ctx, draft: r.draft }, p.clipIds, (c): c is VideoClip => c.type === 'video', '视频') : mainClips(r.draft).filter((c): c is VideoClip => c.type === 'video');
  if (!clips.length) throw new Notice('主轨上没有视频');
  const total = clips.reduce((n, c) => n + c.durationMs, 0);
  if (total <= p.targetMs * 1.15) throw new Notice(`选中的内容只有 ${seconds(total)}，不需要再缩短`);
  if (p.useTranscript) await r.step('听懂内容', 6, async (c) => {
    const { transcripts, words } = await timelineWords(c, { clipIds: clips.map((x) => x.id), model: p.model, language: null });
    if (!words.length) throw new Notice('没有识别到说话内容');
    return { calls: transcripts.map(([id, t]) => transcriptCall(c.draft.assets[id]!, t)), summary: '' };
  });
  let scored: object[] = [];
  await r.step('寻找精彩片段', 3, async (c) => {
    const moments = await scoreMoments(c, clips, p.targetMs), kept = pickHighlights(moments, p.targetMs);
    if (ctx.suggest) { const speech = timelineSpeech(c.draft).lines; scored = moments.map((m) => ({ startMs: Math.round(m.startMs), endMs: Math.round(m.endMs), score: Math.round(m.score * 100) / 100, keep: kept.some((k) => k.startMs === m.startMs), text: speech.filter((l) => l.startMs < m.endMs && l.endMs > m.startMs).map((l) => l.text).join('') })); }
    if (!kept.length) throw new Notice('没有找到可以保留的段落');
    const drop = clips.flatMap((x) => subtract([{ startMs: x.startMs, endMs: clipEnd(x) }], kept)).filter((s) => s.endMs - s.startMs > 60);
    return { calls: [rangeCall(c, clips, drop)], summary: `从 ${seconds(total)} 中留下 ${kept.length} 段，共 ${seconds(kept.reduce((n, k) => n + k.endMs - k.startMs, 0))}` };
  }, true);
  await r.step('衔接过渡', 1, async (c) => {
    const main = mainClips(c.draft), ids = main.filter((x, i) => isFootage(x) && !x.transition && main[i + 1] && Math.min(x.durationMs, main[i + 1]!.durationMs) > 800).map((x) => x.id);
    if (!ids.length) throw new Notice('只有一段，不需要过渡');
    return { calls: [call('add_transition', { clipIds: ids, resourceId: 'transition_dissolve', durationMs: 300 })], summary: '' };
  });
  if (p.captions) await r.step('生成字幕', 2, (c) => autoCaptions(c, { model: p.model, language: null, replace: true }));
  const result = r.finish('提取精华', { afterMs: sequenceDuration(r.draft) });
  return ctx.suggest ? { ...result, data: { moments: scored } } : result;
}

/** 把时间线上的视频切成一段段完整的话或镜头，并逐段打分 */
async function scoreMoments(ctx: FeatureContext, clips: readonly VideoClip[], targetMs: number): Promise<Moment[]> {
  const out: Moment[] = [], ids = clips.map((c) => c.id), speech = timelineSpeech(ctx.draft, ROOT, ids).lines, segments = soundSegments(ctx, ids), STEP = 100;
  for (const [i, clip] of clips.entries()) {
    ctx.job.update(`分析 ${i + 1}/${clips.length}`, i / clips.length);
    const own = speech.filter((l) => l.clipId === clip.id), segment = segments.find((s) => s.clip.id === clip.id), at = { startMs: clip.startMs, endMs: clipEnd(clip) };
    let levels: number[] = [], spoken: Span[] = [];
    if (segment) {
      const span = sourceSpan(segment), pcm = await services().media.decodeAudio(assetOf(ctx.draft, clip), { sampleRate: 16000, mono: true, fromMs: span.startMs, toMs: span.endMs }), samples = pcm?.channels[0];
      ctx.job.signal.throwIfAborted();
      if (samples?.length) {
        const map = (ms: number) => Math.round(toTimeline(segment, ms + span.startMs));
        // 响度先按素材时间量，再换到时间线，变速后仍对得上
        const raw = loudness(samples, pcm!.sampleRate, STEP);
        levels = Array.from({ length: Math.ceil(clip.durationMs / STEP) }, (_, k) => raw[Math.max(0, Math.min(raw.length - 1, Math.floor((segment.sourceAt(clip.startMs + k * STEP) - span.startMs) / STEP)))] ?? 0);
        spoken = subtract([{ startMs: 0, endMs: span.endMs - span.startMs }], findSilences(samples, pcm!.sampleRate, { minMs: 350, padMs: 80 })).map((s) => ({ startMs: map(s.startMs), endMs: map(s.endMs) }));
      }
    }
    const looks = await scanLooks(assetOf(ctx.draft, clip), { startMs: clip.source.startMs, endMs: clip.source.startMs + clip.source.durationMs }, ctx.job, (v) => ctx.job.update(`分析 ${i + 1}/${clips.length}`, (i + v) / clips.length));
    // 有文稿按整句，没有就按停顿，完全没有停顿时按固定长度
    const pieces = own.length ? own.map((l) => ({ startMs: l.startMs, endMs: l.endMs, text: l.text })) : spoken.length > 2 ? spoken : Array.from({ length: Math.ceil(clip.durationMs / 5000) }, (_, k) => ({ startMs: at.startMs + k * 5000, endMs: Math.min(at.endMs, at.startMs + (k + 1) * 5000) }));
    const usual = [...looks].map((l) => l.change).sort((a, b) => a - b)[looks.length >> 1] ?? 0;
    // 成片越短，每段也要越短，才容得下几处不同的内容
    for (const g of groupSpans(pieces, { minMs: Math.min(3000, targetMs / 5), maxMs: Math.max(3500, Math.min(12_000, targetMs / 4)) })) {
      const local = { startMs: g.startMs - at.startMs, endMs: g.endMs - at.startMs }, seen = looks.filter((_, k) => { const t = ((k + 0.5) / looks.length) * clip.durationMs; return t >= local.startMs && t < local.endMs; });
      const motion = seen.length && usual ? Math.min(1, seen.reduce((n, l) => n + l.change, 0) / seen.length / usual / 2) : 0.3, exposure = seen.length ? seen.reduce((n, l) => n + l.exposure, 0) / seen.length : 0.8;
      out.push({ startMs: Math.max(at.startMs, g.startMs - 80), endMs: Math.min(at.endMs, g.endMs + 120), ...(g.text ? { text: g.text } : {}), score: 0.5 * excitement(levels, STEP, local) + 0.2 * motion + 0.1 * exposure + hookScore(g.text) });
    }
  }
  return out;
}
