import { call, catalog, clipEnd, isPictureClip, isVisualClip, mainTrack, type Clip, type RawCall, type Resource, type RunResult } from '@opencut/core';
import { create } from 'zustand';
import { currentSequence, dispatchAll, editorStore, markRecent, headTime, playbackStore, selectClips, selectTransition, selectedClips, uiStore } from '@/store';
import { patchRenderOptions } from './render-options.ts';
import { toast } from '@/ui/toast.tsx';

/** 可以从面板拖出或点「+」添加的东西 */
export type InsertItem = { kind: 'asset'; assetId: string } | { kind: 'resource'; resourceId: string };
export interface InsertTarget {
  atMs?: number;
  /** 轨道 ID、main、overlay、new */
  trackId?: string;
  newTrackIndex?: number;
  /** 落在哪个片段上：滤镜、特效、转场、动画、蒙版等直接作用于它 */
  clipId?: string;
  /** 用拖入的素材换掉这个片段，位置、时长和效果不变 */
  replaceClipId?: string;
}

/** 拖拽中的内容。HTML5 拖放在 dragover 阶段读不到数据，因此经由此处传递 */
export const dragStore = create<{ items: InsertItem[] | null; label: string }>(() => ({ items: null, label: '' }));
export function beginDrag(e: React.DragEvent, items: InsertItem[], label: string): void {
  e.dataTransfer.effectAllowed = 'copy';
  e.dataTransfer.setData('text/plain', label);
  dragStore.setState({ items, label });
  window.addEventListener('dragend', () => dragStore.setState({ items: null, label: '' }), { once: true });
}

/** 把拖入内容换算成命令，可直接用于 preview() 或提交；不适用时返回中文原因 */
export function insertCalls(items: readonly InsertItem[], target: InsertTarget = {}): RawCall[] | string {
  const { sequenceId, draft } = editorStore.getState();
  const place = {
    sequenceId, atMs: target.atMs ?? headTime(),
    ...(target.trackId ? { trackId: target.trackId } : {}), ...(target.newTrackIndex !== undefined ? { newTrackIndex: target.newTrackIndex } : {}),
  };
  if (target.replaceClipId) return replaceCalls(items, target.replaceClipId);
  const calls: RawCall[] = [];
  // 画面依次排开；声音另排一列，与画面同时开始
  const cursor = { picture: place.atMs, audio: place.atMs };
  for (const item of items) {
    if (item.kind === 'asset') {
      const asset = draft.assets[item.assetId];
      if (!asset) return '素材不存在';
      if (asset.type === 'lut') {
        const ids = pictureTargets(target.clipId).map((c) => c.id);
        if (!ids.length) return '请先选择要套用 LUT 的视频或图片片段';
        calls.push(call('set_color', { clipIds: ids, lut: { assetId: asset.id } }));
      } else if (asset.type === 'font') {
        calls.push(fontCall(asset.id, place, target));
      } else {
        const lane = asset.type === 'audio' ? 'audio' : 'picture';
        // 动效是透明的，放在画面之上
        calls.push(call('add_clip', { ...place, ...(asset.graphic && !target.trackId ? { trackId: 'overlay' } : {}), assetId: asset.id, atMs: cursor[lane] }));
        cursor[lane] += asset.durationMs || 5000;
      }
      continue;
    }
    const resource = catalog.get(item.resourceId);
    if (!resource) return '资源不存在';
    const made = resourceCalls(resource, place, target);
    if (typeof made === 'string') return made;
    calls.push(...made);
  }
  return calls;
}

/** 模板里还没换成自己素材的位置 */
export const isPlaceholder = (clip: Clip): boolean => clip.type === 'image' && editorStore.getState().draft.assets[clip.assetId]?.folder === '模板占位';
const isPictureItem = (item: InsertItem): item is Extract<InsertItem, { kind: 'asset' }> => item.kind === 'asset' && ['video', 'image'].includes(editorStore.getState().draft.assets[item.assetId]?.type ?? '');
/** 第一个素材换掉指定片段；模板占位连着的，其余素材依次填入后面的占位 */
function replaceCalls(items: readonly InsertItem[], clipId: string): RawCall[] | string {
  const track = currentSequence().tracks.find((t) => t.clips.some((c) => c.id === clipId));
  if (!track) return '片段不存在';
  const from = track.clips.findIndex((c) => c.id === clipId), slots = [track.clips[from]!, ...(isPlaceholder(track.clips[from]!) ? track.clips.slice(from + 1).filter(isPlaceholder) : [])];
  return items.slice(0, slots.length).flatMap((item, i) => (item.kind === 'asset' ? [call('replace_clip_asset', { clipId: slots[i]!.id, assetId: item.assetId })] : []));
}

/** 字体（内置或导入的）：有文字时换字体，否则新建一段用这个字体的文字 */
function fontCall(fontId: string, place: { sequenceId: string; atMs: number; trackId?: string }, target: InsertTarget): RawCall {
  const texts = (target.clipId ? currentClips().filter((c) => c.id === target.clipId) : selectedClips()).filter((c) => c.type === 'text').map((c) => c.id);
  return texts.length ? call('set_text_style', { clipIds: texts, style: { fontId } }) : call('add_text', { ...place, content: '默认文本', style: { fontId } });
}
function resourceCalls(r: Resource, place: { sequenceId: string; atMs: number; trackId?: string }, target: InsertTarget): RawCall[] | string {
  const chosen = () => (target.clipId ? currentClips().filter((c) => c.id === target.clipId) : selectedClips());
  switch (r.kind) {
    case 'filter':
      if (target.clipId) return [call('set_filter', { clipIds: [target.clipId], resourceId: r.id })];
      return [call('add_filter_clip', { ...place, resourceId: r.id })];
    case 'effect':
      if (target.clipId) return [call('add_effect', { clipIds: [target.clipId], resourceId: r.id })];
      return [call('add_effect_clip', { ...place, resourceId: r.id })];
    case 'transition': {
      const clip = transitionTarget(target.clipId, place.atMs);
      return clip ? [call('add_transition', { clipIds: [clip.id], resourceId: r.id })] : '转场需要加在两个相邻的片段之间';
    }
    case 'animation': {
      const ids = chosen().filter((c) => (r.target === 'text' ? c.type === 'text' : isVisualClip(c) && c.type !== 'text')).map((c) => c.id);
      return ids.length ? [call('set_animation', { clipIds: ids, slot: r.slot, resourceId: r.id })] : `请先选择要添加动画的${r.target === 'text' ? '文字' : '画面'}片段`;
    }
    case 'mask': {
      const ids = pictureTargets(target.clipId).map((c) => c.id);
      return ids.length ? [call('set_mask', { clipIds: ids, mask: { resourceId: r.id } })] : '请先选择视频或图片片段';
    }
    case 'sticker': return [call('add_sticker', { ...place, resourceId: r.id })];
    case 'textStyle': {
      const texts = chosen().filter((c) => c.type === 'text').map((c) => c.id);
      return texts.length ? [call('set_text_style', { clipIds: texts, presetId: r.id })] : [call('add_text', { ...place, content: '默认文本', presetId: r.id })];
    }
    case 'textTemplate': return [call('add_text', { ...place, templateId: r.id })];
    case 'font': {
      return [fontCall(r.id, place, target)];
    }
    case 'music': case 'sfx':
      return [call('add_clip', { ...place, assetId: r.id })];
    case 'voiceEffect': {
      const ids = chosen().filter((c) => 'audio' in c).map((c) => c.id);
      return ids.length ? [call('set_voice_effect', { clipIds: ids, resourceId: r.id })] : '请先选择有声音的片段';
    }
    case 'projectTemplate': return '请在「模板」面板中选择素材后套用';
    case 'speedCurve': {
      const ids = chosen().filter((c) => 'speed' in c).map((c) => c.id);
      return ids.length ? [call('set_speed', { clipIds: ids, presetId: r.id })] : '请先选择视频或音频片段';
    }
  }
}
const currentClips = (): Clip[] => currentSequence().tracks.flatMap((t) => t.clips);
const pictureTargets = (clipId?: string) => (clipId ? currentClips().filter((c) => c.id === clipId) : selectedClips()).filter(isPictureClip);

/** 点「+」加转场：指定片段或选中片段优先，否则取离播放头最近的衔接处 */
function transitionTarget(clipId: string | undefined, atMs: number): Clip | null {
  const sequence = currentSequence();
  const cuts = sequence.tracks.filter((t) => t.type === 'video' && !t.locked).flatMap((t) => t.clips.filter((c, i) => t.clips[i + 1]?.startMs === clipEnd(c)));
  const preferred = clipId ? [clipId] : [editorStore.getState().selectedTransition, ...editorStore.getState().selectedClipIds];
  const hit = cuts.find((c) => preferred.includes(c.id));
  if (hit || clipId) return hit ?? null;
  const main = new Set(mainTrack(sequence).clips.map((c) => c.id));
  return cuts.filter((c) => main.has(c.id)).sort((a, b) => Math.abs(clipEnd(a) - atMs) - Math.abs(clipEnd(b) - atMs))[0] ?? null;
}

/** 上一次点「+」放下的画面。播放头没动过时接着它往后放，成片顺序就是点击顺序，而不是倒过来 */
let latest: { headMs: number; clipId: string } | null = null;
function defaultTarget(items: readonly InsertItem[]): InsertTarget {
  if (!items.length || !items.every(isPictureItem)) return {};
  const [chosen, ...more] = selectedClips();
  if (chosen && !more.length && isPlaceholder(chosen)) return { replaceClipId: chosen.id };
  const after = latest?.headMs === headTime() ? mainTrack(currentSequence()).clips.find((c) => c.id === latest!.clipId) : undefined;
  return after ? { atMs: clipEnd(after) } : {};
}

/** 刚加上的文字：直接可以打字，动画文字先显示入场后的样子（播放或移动播放头后恢复正常） */
export function presentText(clipId: string): void {
  const timeMs = headTime();
  patchRenderOptions({ settled: { clipIds: new Set([clipId]), timeMs } });
  const stop = playbackStore.subscribe((s) => { if (s.playing || s.timeMs !== timeMs) { stop(); patchRenderOptions({ settled: undefined }); } });
  uiStore.getState().set({ inspectorTab: 'text' });
  // 等属性面板换成这段文字
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const field = document.querySelector<HTMLTextAreaElement | HTMLInputElement>('[data-testid="text-inspector"] [data-text-input]');
    if (field && editorStore.getState().selectedClipIds.includes(clipId)) { field.focus({ preventScroll: true }); field.select(); }
  }));
}

/** 添加到时间线并选中新内容。面板的「+」、双击与拖放共用。 */
export function insertItems(items: readonly InsertItem[], wanted: InsertTarget = {}): RunResult | null {
  const target = Object.keys(wanted).length ? wanted : defaultTarget(items);
  const calls = insertCalls(items, target);
  if (typeof calls === 'string') { toast.info(calls); return null; }
  const before = new Set(currentClips().map((c) => c.id));
  const r = dispatchAll(calls);
  if (!r.ok) return r;
  for (const item of items) if (item.kind === 'resource') markRecent(item.resourceId);
  if (calls[0]?.name === 'add_transition') selectTransition((calls[0].params as { clipIds: string[] }).clipIds[0]!);
  else {
    const added = currentClips().map((c) => c.id).filter((id) => !before.has(id));
    if (added.length) selectClips(added);
    const main = mainTrack(currentSequence()).clips.filter((c) => added.includes(c.id)).at(-1);
    if (main) latest = { headMs: headTime(), clipId: main.id };
    if (added.length === 1 && calls[0]?.name === 'add_text') presentText(added[0]!);
  }
  return r;
}
