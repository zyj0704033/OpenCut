import { call, catalog, clipEnd, isPictureClip, isVisualClip, mainTrack, type Clip, type RawCall, type Resource, type RunResult } from '@opencut/core';
import { create } from 'zustand';
import { currentSequence, dispatchAll, editorStore, markRecent, headTime, selectClips, selectTransition, selectedClips } from '@/store';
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
        calls.push(call('add_clip', { ...place, assetId: asset.id, atMs: cursor[lane] }));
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

/** 添加到时间线并选中新内容。面板的「+」、双击与拖放共用。 */
export function insertItems(items: readonly InsertItem[], target: InsertTarget = {}): RunResult | null {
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
  }
  return r;
}
