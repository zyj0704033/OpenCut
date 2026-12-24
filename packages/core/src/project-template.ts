import type { ResourceCatalog } from './catalog/catalog.ts';
import type { ProjectTemplateResource } from './catalog/types.ts';
import { RATIO_VALUES, canvasSizeForAspect, type Size } from './geometry.ts';
import type { Asset, Draft } from './schema/index.ts';
import { clipEnd, frameToMs, nearestFrame } from './time.ts';

interface Call { name: string; params: Record<string, unknown> }
const call = (name: string, params: Record<string, unknown>): Call => ({ name, params });
const audioOf = (catalog: ResourceCatalog, id: string) => catalog.getOf('music', id) ?? catalog.getOf('sfx', id);

/** 每拍毫秒 */
export const projectTemplateBeat = (t: ProjectTemplateResource, catalog: ResourceCatalog): number => 60_000 / (audioOf(catalog, t.music)?.bpm ?? 120);
export const projectTemplateDuration = (t: ProjectTemplateResource, catalog: ResourceCatalog): number => Math.round(t.slots.reduce((n, s) => n + s.beats, 0) * projectTemplateBeat(t, catalog));
export const projectTemplateSize = (t: ProjectTemplateResource): Size => canvasSizeForAspect(RATIO_VALUES[t.ratio] ?? 16 / 9);

type Media = Pick<Asset, 'id' | 'type' | 'width' | 'height' | 'durationMs'>;

/**
 * 把模板展开为一组命令，接在主轨末尾；草稿为空时同时设置画布比例。纯函数。
 * media 与模板的 slots 一一对应。
 */
export function projectTemplateCalls(t: ProjectTemplateResource, draft: Draft, media: readonly Media[], catalog: ResourceCatalog): Call[] {
  if (media.length !== t.slots.length) throw new Error(`模板需要 ${t.slots.length} 个素材，收到 ${media.length} 个`);
  const calls: Call[] = [], push = (c: Call): number => calls.push(c) - 1;
  const last = draft.tracks.find((track) => track.main)!.clips.at(-1), base = last ? clipEnd(last) : 0, empty = draft.tracks.every((track) => !track.clips.length), { fps } = draft.canvas;
  if (empty) push(call('set_canvas', { ratio: t.ratio }));
  const size = empty ? projectTemplateSize(t) : draft.canvas, beat = projectTemplateBeat(t, catalog);
  // 剪切点先对齐到帧再求时长，累计误差不超过半帧
  const at = (beats: number) => base + frameToMs(nearestFrame(beats * beat, fps), fps);
  const span = (from: number, beats: number) => ({ atMs: at(from), durationMs: at(from + beats) - at(from) });
  const place = { sequenceId: 'root' };

  const clips: number[] = [], starts: number[] = [];
  let cursor = 0;
  t.slots.forEach((slot, i) => {
    const asset = media[i]!, { durationMs } = span(cursor, slot.beats), timed = asset.type === 'video';
    starts.push(cursor); cursor += slot.beats;
    const index = push(call('add_clip', { ...place, assetId: asset.id, trackId: 'main', durationMs: timed ? Math.min(durationMs, asset.durationMs) : durationMs }));
    clips.push(index);
    const id = `$${index}.clipId`;
    // 视频不够长就放慢到刚好填满，保住后面的卡点
    if (timed && asset.durationMs < durationMs) push({ name: 'set_speed', params: { clipIds: [id], durationMs } });
    if (timed) push({ name: 'set_properties', params: { clipIds: [id], properties: { 'audio.volume': t.voiceVolume ?? 0.3 } } });
    // 铺满画面，并留出运镜余量
    const fit = asset.width && asset.height ? Math.min(size.width / asset.width, size.height / asset.height) : 1, cover = asset.width && asset.height ? Math.max(size.width / (asset.width * fit), size.height / (asset.height * fit)) : 1, drift = 0.03;
    const from = slot.move === 'out' ? cover * 1.12 : slot.move === 'in' ? cover : cover * (1 + drift * 2.2), to = slot.move === 'in' ? cover * 1.12 : slot.move === 'out' ? cover : from;
    push({ name: 'set_properties', params: { clipIds: [id], properties: { 'transform.scale': from } } });
    // 片段对齐到帧后可能短 1 毫秒，末尾关键帧略微提前
    const key = (path: string, a: number, b: number) => [{ path, timeMs: 0, value: a, easing: 'linear' }, { path, timeMs: durationMs - 2, value: b }];
    if (slot.move === 'in' || slot.move === 'out') push({ name: 'add_keyframes', params: { clipId: id, keyframes: key('transform.scale', from, to) } });
    else if (slot.move) { const s = slot.move === 'left' || slot.move === 'up' ? 1 : -1; push({ name: 'add_keyframes', params: { clipId: id, keyframes: key(slot.move === 'left' || slot.move === 'right' ? 'transform.x' : 'transform.y', drift * s, -drift * s) } }); }
    if (slot.enter) push({ name: 'set_animation', params: { clipIds: [id], slot: 'in', resourceId: slot.enter, durationMs: Math.min(400, Math.round(durationMs * 0.6)) } });
    if (slot.effect) push({ name: 'add_effect', params: { clipIds: [id], resourceId: slot.effect } });
  });
  t.slots.forEach((slot, i) => { if (slot.transition && i < t.slots.length - 1) push({ name: 'add_transition', params: { clipIds: [`$${clips[i]}.clipId`], resourceId: slot.transition, durationMs: Math.min(slot.transitionMs ?? 600, Math.round(Math.min(slot.beats, t.slots[i + 1]!.beats) * beat * 0.7)) } }); });
  // 从下到上：滤镜、特效、贴纸、文字，后建的轨道在上层
  if (t.filter) push(call('add_filter_clip', { ...place, ...span(0, cursor), resourceId: t.filter[0], intensity: t.filter[1] }));
  for (const e of t.effects ?? []) push(call('add_effect_clip', { ...place, ...span(e.at, e.beats), resourceId: e.id, params: e.params ?? {} }));
  for (const s of t.stickers ?? []) push(call('add_sticker', { ...place, ...span(s.at, s.beats), resourceId: s.id, params: s.params ?? {}, x: s.x ?? 0, y: s.y ?? 0, scale: s.scale ?? 1 }));
  for (const x of t.texts) {
    const index = push(call('add_text', {
      ...place, ...span(x.at, x.beats), x: x.x ?? 0, y: x.y ?? 0, scale: x.scale ?? 1,
      ...(x.template ? { templateId: x.template, templateSlots: x.slots ?? [] } : { content: x.content ?? '', style: { fontSize: x.size ?? 8, ...(x.font ? { fontId: x.font } : {}), ...(x.vertical ? { direction: 'vertical' as const, align: 'left' as const } : {}) }, ...(x.style ? { presetId: x.style } : {}) }),
    }));
    // 逐拍闪过的短字，进出场只占三分之一，留出看清的时间
    const { durationMs: shown } = span(x.at, x.beats), short = (slot: string) => (slot !== 'loop' && shown < 900 ? { durationMs: Math.round(shown / 3) } : {});
    for (const [slot, id] of [['in', x.enter], ['out', x.exit], ['loop', x.loop]] as const) if (id) push({ name: 'set_animation', params: { clipIds: [`$${index}.clipId`], slot, resourceId: id, ...short(slot) } });
  }
  const audio = (id: string, from: number, o: { volume: number; sourceStartMs?: number; durationMs?: number; fadeOutMs?: number }) => {
    const r = audioOf(catalog, id); if (!r) throw new Error(`没有音频 ${id}`);
    const clip = push({ name: 'add_clip', params: { ...place, assetId: r.id, atMs: at(from), ...(o.sourceStartMs ? { sourceStartMs: o.sourceStartMs } : {}), ...(o.durationMs ? { durationMs: o.durationMs } : {}) } });
    push({ name: 'set_properties', params: { clipIds: [`$${clip}.clipId`], properties: { 'audio.volume': o.volume, ...(o.fadeOutMs ? { 'audio.fadeOutMs': o.fadeOutMs } : {}) } } });
  };
  audio(t.music, 0, { volume: t.musicVolume ?? 0.8, sourceStartMs: Math.round((t.musicBeat ?? 0) * beat), durationMs: at(cursor) - at(0), fadeOutMs: 1200 });
  for (const s of t.sounds ?? []) audio(s.id, s.at, { volume: s.volume ?? 0.7 });
  return calls;
}
