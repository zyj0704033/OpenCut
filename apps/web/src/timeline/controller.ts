import {
  CLIP_LABELS, alignToFrame, call, clipBeats, clipEnd, collectSnapPoints, contains, formatTimecode, isPictureClip, isTimedClip, nearestSnap, snapRange, catalog,
  type Asset, type Clip, type RawCall, type Resource, type SnapPoint, type Track,
} from '@opencut/core';
import { seekTimeline } from '@/app/seek.ts';
import { insertCalls, insertItems, isPlaceholder, type InsertItem, type InsertTarget } from '@/app/insert.ts';
import { services } from '@/app/services.ts';
import { isMac } from '@/app/shortcuts.ts';
import {
  cancelPreview, clearSelection, commitPreview, currentSequence, dispatch, editorStore, enterCompound, headTime, preview, selectClips, selectKeyframes, selectTransition, uiStore,
  type KeyframeRef,
} from '@/store';
import { drags, startDrag, type DragHandlers, type DragPoint } from './drag.ts';
import { dropType, insertionY, levelToVolume, magnetIndex, reorderTracks, resolveDrop, rowAt, shortDuration, signedDuration, volumeToLevel, type DropTarget, type Row } from './geometry.ts';
import { isMagneticTrack, split } from './edits.ts';
import { pictureAt } from './media.ts';
import { volumeArea, volumeLineY } from './paint.ts';
import { committedTracks, dom, ghost, heightOf, pxPerMs, rowsOf, setBubble, setHeight, setView, timeAt, timeToX, view, yAt } from './view.ts';
import { clipTitle } from './clip-view.tsx';

type Press = { clientX: number; clientY: number; button: number; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean; target: EventTarget | null };

const SNAP_PX = 8;
const fps = () => editorStore.getState().draft.canvas.fps;
/** 按住 Ctrl/⌘ 拖动时临时反转吸附开关 */
function snapsFor(exclude: Iterable<string>, playhead = true): SnapPoint[] {
  const { committed, sequenceId } = editorStore.getState(), skip = new Set(exclude);
  const points = collectSnapPoints(committed, { sequenceId, excludeClipIds: skip, ...(playhead ? { playheadMs: headTime() } : {}) });
  // 配乐自带的节拍：还没踩点也能吸附；拍子挤在一起时不吸，否则处处都粘手
  for (const track of committedTracks()) for (const c of track.clips) {
    if (c.type !== 'audio' || c.beatsMs.length || skip.has(c.id)) continue;
    const beats = clipBeats(committed, c);
    if (beats.length > 1 && ((beats.at(-1)! - beats[0]!) / (beats.length - 1)) * pxPerMs() >= SNAP_PX * 5) points.push(...beats.map((ms): SnapPoint => ({ ms, kind: 'beat', id: c.id })));
  }
  return points;
}
const snapping = (p: Pick<DragPoint, 'mod'>) => uiStore.getState().snapping !== p.mod;

let settleTimer = 0;
/** 结束拖动：清掉临时状态，让位动画再保留片刻 */
function finish(): void {
  setView({ drag: null, snapMs: null, marquee: null });
  ghost.setState({ items: [] });
  setBubble(null);
  services().media.player.scrub(null);
  clearTimeout(settleTimer);
  settleTimer = window.setTimeout(() => setView({ animate: false }), 220);
}
const cancel = () => { cancelPreview(); finish(); };

// ---------- 指针入口 ----------

export function onTracksPointerDown(e: Press & { preventDefault(): void }): void {
  // 先让正在编辑的输入框提交，再改变选中，避免改到别的片段上
  if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) document.activeElement.blur();
  // Mac 上 Ctrl+点按等于右键，交给右键菜单
  if (e.button !== 0 || (isMac && e.ctrlKey)) return;
  const el = e.target as HTMLElement, part = el.closest<HTMLElement>('[data-part]')?.dataset.part;
  const transition = el.closest<HTMLElement>('[data-transition]')?.dataset.transition;
  if (transition) { startTransition(e, transition, part); return; }
  const id = el.closest<HTMLElement>('[data-clip]')?.dataset.clip, track = committedTracks().find((t) => t.clips.some((c) => c.id === id)), clip = track?.clips.find((c) => c.id === id);
  if (!clip || !track) { startMarquee(e); return; }
  if (view.getState().tool === 'blade') { cutAt(clip, e); return; }
  if (track.locked) { startMarquee(e, clip.id); return; }
  if (part === 'start' || part === 'end') { startTrim(e, track, clip, part); return; }
  if (part === 'fadeIn' || part === 'fadeOut') { startFade(e, clip, part); return; }
  if (part === 'key') { startKeys(e, clip, Number(el.closest<HTMLElement>('[data-ms]')!.dataset.ms)); return; }
  if (onVolumeLine(clip, e)) { startVolume(e, track, clip); return; }
  startMove(e, track, clip);
}

/** 双击：复合片段进入内部；音量线上加关键帧 */
export function onTracksDoubleClick(e: Press): void {
  const id = (e.target as HTMLElement).closest<HTMLElement>('[data-clip]')?.dataset.clip, clip = id ? currentSequence().tracks.flatMap((t) => t.clips).find((c) => c.id === id) : undefined;
  if (!clip || view.getState().tool === 'blade') return;
  if (clip.type === 'compound') { enterCompound(clip.compoundId); return; }
  if (onVolumeLine(clip, e)) {
    const timeMs = alignToFrame(timeAt(e.clientX), fps()) - clip.startMs;
    preview([call('add_keyframes', { clipId: clip.id, keyframes: [{ path: 'audio.volume', timeMs }] })]); commitPreview({ label: '添加音量关键帧' });
    return;
  }
  if (clip.type === 'text') uiStore.getState().set({ inspectorTab: 'text' });
}

function cutAt(clip: Clip, e: Press): void {
  const ms = bladeTime(e.clientX, e.ctrlKey || e.metaKey);
  if (contains(clip, ms)) split([clip.id], ms);
}
/** 分割工具的落刀时刻：靠近播放头、标记、节拍时吸附 */
export function bladeTime(clientX: number, mod = false): number {
  const at = Math.max(0, timeAt(clientX)), hit = snapping({ mod }) ? nearestSnap(at, snapsFor([]).filter((p) => p.kind !== 'clip'), 6 / pxPerMs()) : null;
  return alignToFrame(hit?.ms ?? at, fps());
}

// ---------- 播放头 ----------

export function startScrub(e: Press): void {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  if (e.button !== 0) return;
  const seek = (ms: number) => void seekTimeline(Math.max(0, ms));
  seek(timeAt(e.clientX));
  const points = snapsFor([], false);
  startDrag(e, {
    threshold: 2, cursor: 'ew-resize', autoScroll: 'x',
    onMove(p) {
      const at = timeAt(p.clientX), hit = snapping(p) ? nearestSnap(at, points, 5 / pxPerMs()) : null;
      setView({ snapMs: hit?.ms ?? null });
      seek(hit?.ms ?? at);
    },
    onEnd: finish, onCancel: finish,
  });
}

// ---------- 框选 ----------

function startMarquee(e: Press, clickClip?: string): void {
  const add = e.shiftKey || e.ctrlKey || e.metaKey, before = add ? editorStore.getState().selectedClipIds : [];
  const x0 = timeAt(e.clientX), y0 = yAt(e.clientY), rows = rowsOf(committedTracks()).filter((r) => !r.track.locked);
  let last = '';
  startDrag(e, {
    threshold: 4, autoScroll: 'both',
    onStart: () => { if (!add) clearSelection(); },
    onMove(p) {
      const x1 = timeAt(p.clientX), y1 = yAt(p.clientY), [a, b] = [Math.min(x0, x1), Math.max(x0, x1)], [top, bottom] = [Math.min(y0, y1), Math.max(y0, y1)];
      setView({ marquee: { left: timeToX(a), top, width: (b - a) * pxPerMs(), height: bottom - top } });
      const ids = rows.filter((r) => r.top < bottom && r.top + r.height > top).flatMap((r) => r.track.clips.filter((c) => c.startMs < b && clipEnd(c) > a).map((c) => c.id));
      const next = [...new Set([...before, ...ids])], key = next.join();
      if (key !== last) { last = key; selectClips(next); }
    },
    onEnd: finish, onCancel: finish,
    onClick(ev) {
      if (clickClip) { selectClips([clickClip]); return; }
      if (add) return;
      clearSelection();
      void seekTimeline(Math.max(0, timeAt(ev.clientX)));
    },
  });
}

// ---------- 移动 ----------

const trackIdFor = (t: DropTarget) => (t.kind === 'new' ? 'new' : t.main ? 'main' : t.trackId);

const startMove = (e: Press, track: Track, clip: Clip): void => { startDrag(e, moveHandlers(e, track, clip)); };
function moveHandlers(e: Press, track: Track, clip: Clip): DragHandlers {
  const modifier = e.shiftKey || e.ctrlKey || e.metaKey, was = editorStore.getState().selectedClipIds.includes(clip.id);
  if (!was) selectClips([clip.id], modifier ? 'toggle' : 'replace');
  const rows = committedTracks(), layout = rowsOf(rows), locked = new Set(rows.filter((t) => t.locked).flatMap((t) => t.clips.map((c) => c.id)));
  const chosen = editorStore.getState().selectedClipIds.filter((id) => !locked.has(id)), ids = new Set(chosen.includes(clip.id) ? chosen : [clip.id]);
  // 复制与移动都按「轨道顺序、开始时间」排列，与 duplicate_clips 的返回顺序一致
  const moving = rows.flatMap((t) => t.clips.filter((c) => ids.has(c.id)).map((c) => ({ clip: c, track: t })));
  const type = dropType(clip.type), home = layout.find((r) => r.track.id === track.id)!, offsetY = yAt(e.clientY) - home.top;
  const earliest = Math.min(...moving.map((m) => m.clip.startMs)), points = snapsFor(ids), mainTrack = rows.find((t) => t.main)!, magnetic = isMagneticTrack(mainTrack);
  const rowOf = (id: string) => layout.find((r) => r.track.id === id)!;

  const plan = (p: DragPoint) => {
    const raw = Math.max(p.dx / pxPerMs(), -earliest);
    // 纵向挪动很小时视为留在原轨，避免横向拖动时误触轨道缝隙
    const target: DropTarget = Math.abs(p.dy) < 10 ? { kind: 'track', trackId: track.id, main: track.main } : resolveDrop(layout, yAt(p.clientY), type);
    const toMagnet = magnetic && target.kind === 'track' && target.main;
    let delta = raw, snap: SnapPoint | null = null;
    if (!toMagnet && snapping(p)) { const s = snapRange(clip.startMs + raw, clip.durationMs, points, SNAP_PX / pxPerMs()); if (s.snap && s.startMs - clip.startMs >= -earliest) { delta = s.startMs - clip.startMs; snap = s.snap; } }
    const index = toMagnet ? magnetIndex(mainTrack.clips, p.alt ? new Set() : ids, timeAt(p.clientX)) : undefined;
    const moves = moving.map((m, i) => ({
      clipId: p.alt ? `$0.clipIds.${i}` : m.clip.id, startMs: Math.max(0, Math.round(m.clip.startMs + delta)),
      ...(m.track.id === track.id ? { trackId: trackIdFor(target) } : {}), ...(index !== undefined && (m.track.id === track.id || m.track.main) ? { index } : {}),
    }));
    const calls: RawCall[] = [
      ...(p.alt ? [call('duplicate_clips', { clipIds: [...ids], atMs: Math.round(earliest + Math.max(0, delta)) })] : []),
      { name: 'move_clips', params: { moves, ...(target.kind === 'new' ? { newTrackIndex: target.index } : {}) } },
    ];
    return { calls, target, toMagnet, delta, snap };
  };

  let copying = false, fresh: string[] = [];
  return {
    cursor: 'grabbing', autoScroll: 'both',
    onStart: () => setView({ animate: true }),
    onMove(p) {
      const { calls, target, toMagnet, delta, snap } = plan(p), r = preview(calls);
      copying = p.alt;
      const live = currentSequence().tracks, known = new Set(rows.flatMap((t) => t.clips.map((c) => c.id)));
      fresh = copying ? live.flatMap((t) => t.clips.filter((c) => !known.has(c.id)).map((c) => c.id)) : [...ids];
      const grabbed = copying ? null : live.find((t) => t.clips.some((c) => c.id === clip.id));
      const landed = grabbed && layout.find((x) => x.track.id === grabbed.id), created = live.find((t) => !rows.some((x) => x.id === t.id));
      const y = yAt(p.clientY) - offsetY, exact = Boolean(landed) && !toMagnet && target.kind === 'track' && target.trackId === landed!.track.id;
      setView({
        drag: { kind: 'move', rows, ids: new Set(fresh), pinned: null, insertY: r.ok && created ? insertionY(layout, live, created.id) : null, floating: !exact, targetClipId: null },
        snapMs: snap && r.ok ? snap.ms : null,
      });
      ghost.setState({
        items: exact ? [] : moving.slice(0, 40).map((m) => ({ clip: m.clip, height: rowOf(m.track.id).height, dx: (m.clip.startMs - clip.startMs) * pxPerMs(), dy: rowOf(m.track.id).top - home.top })),
        x: timeToX(clip.startMs + (toMagnet ? p.dx / pxPerMs() : delta)), y: Math.abs(p.dy) < 10 ? home.top - (toMagnet ? 5 : 0) : y,
      });
      setBubble({ kind: 'info', clientX: p.clientX, title: `${copying ? '复制到 ' : ''}${formatTimecode(moved(clip.id)?.startMs ?? clip.startMs + delta, fps())}`, ...(toMagnet ? {} : { detail: signed(delta) }) });
    },
    onEnd() { const done = commitPreview({ label: copying ? '拖动复制' : '移动片段' }); if (done?.ok && copying) selectClips(fresh); finish(); },
    onCancel: cancel,
    onClick() {
      if (modifier) { if (was) selectClips([clip.id], 'toggle'); return; }
      if (editorStore.getState().selectedClipIds.length > 1 || editorStore.getState().selectedTransition) selectClips([clip.id]);
    },
  };
}
const moved = (id: string): Clip | undefined => currentSequence().tracks.flatMap((t) => t.clips).find((c) => c.id === id);
const signed = (ms: number) => signedDuration(ms, fps());

// ---------- 裁剪 ----------

function startTrim(e: Press, track: Track, clip: Clip, edge: 'start' | 'end'): void {
  if (!editorStore.getState().selectedClipIds.includes(clip.id)) selectClips([clip.id]);
  const rows = committedTracks(), from = edge === 'start' ? clip.startMs : clipEnd(clip), points = snapsFor(partners(rows, clip)), magnetic = isMagneticTrack(track), first = track.clips[0]?.id === clip.id;
  startDrag(e, {
    threshold: 2, cursor: 'ew-resize', autoScroll: 'x',
    onMove(p) {
      const at = from + p.dx / pxPerMs(), hit = snapping(p) ? nearestSnap(at, points, SNAP_PX / pxPerMs()) : null, want = Math.round(hit?.ms ?? at);
      // Shift：波纹裁剪，后续片段跟随移动
      const r = preview([call('trim_clip', { clipId: clip.id, ...(edge === 'start' ? { startMs: magnetic ? want : Math.max(0, want) } : { endMs: Math.max(0, want) }), ripple: p.shift })]);
      if (!r.ok) return;
      const result = r.results[0] as { startMs: number; endMs: number; limited: boolean }, next = moved(clip.id);
      const reached = edge === 'start' ? result.startMs : result.endMs;
      // 磁吸主轨裁左边缘：其他片段原地不动，松手后再补位，手感与拖动方向一致
      const pin = magnetic && edge === 'start' && !(first && result.startMs < 0);
      const pinned = pin ? new Map(rows.flatMap((t) => t.clips).filter((c) => c.id === clip.id || (clip.linkId && c.linkId === clip.linkId && Math.abs(c.startMs - clip.startMs) <= 1)).map((c) => [c.id, result.startMs])) : null;
      setView({ drag: { kind: 'trim', rows, ids: new Set([clip.id]), pinned, insertY: null, floating: false, targetClipId: null }, snapMs: hit && Math.abs(hit.ms - reached) <= 1 ? hit.ms : null });
      if (!next) return;
      const picture = pictureAt(editorStore.getState().draft, next, edge === 'start' ? 0 : Math.max(0, next.durationMs - 1000 / fps()));
      setBubble({
        kind: 'info', clientX: p.clientX, title: shortDuration(next.durationMs), detail: signed(next.durationMs - clip.durationMs), warn: result.limited && Math.abs(want - reached) * pxPerMs() > 2,
        ...(picture ? { frame: { asset: picture.asset, ms: Math.max(0, picture.ms) } } : {}),
      });
      // 播放器同步显示正在裁的这一端
      services().media.player.scrub(edge === 'start' ? next.startMs : Math.max(next.startMs, clipEnd(next) - 1000 / fps()));
    },
    onEnd() { setView({ animate: magnetic }); commitPreview({ label: '裁剪片段' }); finish(); },
    onCancel: cancel,
  });
}
const partners = (rows: readonly Track[], clip: Clip) => (clip.linkId ? rows.flatMap((t) => t.clips.filter((c) => c.linkId === clip.linkId).map((c) => c.id)) : [clip.id]);

// ---------- 淡入淡出、音量、关键帧 ----------

function startFade(e: Press, clip: Clip, part: 'fadeIn' | 'fadeOut'): void {
  if (!isTimedClip(clip)) return;
  selectClips([clip.id]);
  const path = part === 'fadeIn' ? 'audio.fadeInMs' : 'audio.fadeOutMs', base = part === 'fadeIn' ? clip.audio.fadeInMs : clip.audio.fadeOutMs, other = part === 'fadeIn' ? clip.audio.fadeOutMs : clip.audio.fadeInMs;
  startDrag(e, {
    threshold: 2, cursor: 'ew-resize',
    onMove(p) {
      const value = Math.round(Math.min(60_000, clip.durationMs - other, Math.max(0, base + (part === 'fadeIn' ? 1 : -1) * (p.dx / pxPerMs()))) / 10) * 10;
      preview([call('set_properties', { clipIds: [clip.id], properties: { [path]: value } })]);
      setBubble({ kind: 'info', clientX: p.clientX, title: `${part === 'fadeIn' ? '淡入' : '淡出'} ${shortDuration(value)}` });
    },
    onEnd() { commitPreview({ label: part === 'fadeIn' ? '调整淡入' : '调整淡出' }); finish(); }, onCancel: cancel,
  });
}

/** 指针所在片段的音量线区域，换算到片段内坐标 */
function volumeZone(clip: Clip, clientY: number): { top: number; bottom: number; y: number } | null {
  const row = rowAt(rowsOf(currentSequence().tracks), yAt(clientY)), asset = 'assetId' in clip ? editorStore.getState().draft.assets[clip.assetId] : undefined;
  const zone = row?.track.clips.some((c) => c.id === clip.id) ? volumeArea(clip, asset, row.height) : null;
  return zone && { ...zone, y: yAt(clientY) - row!.top };
}
/** 指针是否压在音量线上（音频片段，或视频片段底部的波形条） */
export function onVolumeLine(clip: Clip, e: { clientX: number; clientY: number }): boolean {
  if ((clip.type !== 'audio' && clip.type !== 'video') || clip.durationMs * pxPerMs() < 24) return false;
  const zone = volumeZone(clip, e.clientY);
  return zone !== null && zone.y >= zone.top - 2 && Math.abs(zone.y - volumeLineY(clip, timeAt(e.clientX) - clip.startMs, zone)) <= (clip.type === 'audio' ? 4 : 3);
}
const decibels = (gain: number) => (gain <= 0.001 ? '静音' : `${gain >= 1 ? '+' : ''}${(20 * Math.log10(gain)).toFixed(1)} dB`);
/** 波形条只有十几像素高：按至少这么多像素换算，指针每动一像素音量变化不至于太大 */
const VOLUME_SPAN = 48;
function startVolume(e: Press, track: Track, clip: Clip): void {
  if (!isTimedClip(clip)) return;
  const zone = volumeZone(clip, e.clientY)!, span = Math.max(VOLUME_SPAN, zone.bottom - zone.top);
  selectClips([clip.id]);
  const frames = clip.keyframes['audio.volume'], shifted = (gain: number, p: DragPoint) => {
    const raw = levelToVolume(Math.min(1, Math.max(0, volumeToLevel(gain) - p.dy / span)));
    // 接近原声时吸附到 0dB
    return Math.abs(20 * Math.log10(Math.max(raw, 1e-3))) < 0.8 ? 1 : Math.round(raw * 1000) / 1000;
  };
  startDrag(e, {
    threshold: 3, cursor: 'ns-resize',
    // 横着拖说明想移动片段，不是调音量
    onStart: (p) => { if (Math.abs(p.dx) > Math.abs(p.dy) * 1.2) return moveHandlers(e, track, clip); },
    onMove(p) {
      preview([frames ? call('update_keyframes', { clipId: clip.id, keyframes: frames.map((k) => ({ path: 'audio.volume', timeMs: k.timeMs, value: shifted(k.value, p) })) })
        : call('set_properties', { clipIds: [clip.id], properties: { 'audio.volume': shifted(clip.audio.volume, p) } })]);
      setBubble({ kind: 'info', clientX: p.clientX, title: `音量 ${decibels(shifted(frames?.[0]?.value ?? clip.audio.volume, p))}` });
    },
    onEnd() { commitPreview({ label: '调整音量' }); finish(); }, onCancel: cancel,
  });
}

/** 某时刻的全部关键帧 */
export const keysAt = (clip: Clip, ms: number): KeyframeRef[] => Object.entries(clip.keyframes).flatMap(([path, list]) => (list.some((k) => k.timeMs === ms) ? [{ clipId: clip.id, path, timeMs: ms }] : []));
function startKeys(e: Press, clip: Clip, ms: number): void {
  const add = e.shiftKey || e.ctrlKey || e.metaKey, old = editorStore.getState().selectedKeyframes, own = keysAt(clip, ms);
  const already = old.some((k) => k.clipId === clip.id && k.timeMs === ms);
  const keys = already ? old.filter((k) => k.clipId === clip.id) : add ? [...old.filter((k) => k.clipId === clip.id), ...own] : own;
  if (!editorStore.getState().selectedClipIds.includes(clip.id)) selectClips([clip.id]);
  selectKeyframes(keys);
  const zone = volumeZone(clip, e.clientY), span = zone && Math.max(VOLUME_SPAN, zone.bottom - zone.top);
  const points = snapsFor([]), low = Math.min(...keys.map((k) => k.timeMs)), high = Math.max(...keys.map((k) => k.timeMs));
  let shift = 0;
  startDrag(e, {
    cursor: 'grabbing',
    onMove(p) {
      // 主要在上下拖时只改数值，时间不跟着抖
      const dx = span && Math.abs(p.dx) < 6 && Math.abs(p.dy) > Math.abs(p.dx) ? 0 : p.dx;
      const at = clip.startMs + ms + dx / pxPerMs(), hit = dx && snapping(p) ? nearestSnap(at, points, 6 / pxPerMs()) : null;
      shift = alignToFrame(hit?.ms ?? Math.max(0, at), fps()) - clip.startMs - ms;
      shift = Math.min(clip.durationMs - high, Math.max(-low, shift));
      const volume = (k: KeyframeRef) => span && k.path === 'audio.volume' && Math.abs(p.dy) > 3 ? { value: levelToVolume(Math.min(1, Math.max(0, volumeToLevel(clip.keyframes[k.path]!.find((f) => f.timeMs === k.timeMs)!.value) - p.dy / span))) } : {};
      const r = preview([call('update_keyframes', { clipId: clip.id, keyframes: keys.map((k) => ({ path: k.path, timeMs: k.timeMs, toMs: k.timeMs + shift, ...volume(k) })) })]);
      if (r.ok) selectKeyframes(keys.map((k) => ({ ...k, timeMs: k.timeMs + shift })));
      setView({ snapMs: hit?.ms ?? null });
      const value = keys.length === 1 && 'value' in volume(keys[0]!) ? decibels((volume(keys[0]!) as { value: number }).value) : undefined;
      setBubble({ kind: 'info', clientX: p.clientX, title: `关键帧 ${formatTimecode(clip.startMs + ms + shift, fps())}`, ...(value ? { detail: value } : {}) });
    },
    onEnd() { commitPreview({ label: '移动关键帧' }); selectKeyframes(keys.map((k) => ({ ...k, timeMs: k.timeMs + shift }))); finish(); },
    onCancel() { cancel(); selectKeyframes(keys); },
    onClick() { if (already && add) selectKeyframes(old.filter((k) => !(k.clipId === clip.id && k.timeMs === ms))); else { if (already) selectKeyframes(own); void seekTimeline(clip.startMs + ms); } },
  });
}

// ---------- 转场 ----------

function startTransition(e: Press, clipId: string, part: string | undefined): void {
  const track = committedTracks().find((t) => t.clips.some((c) => c.id === clipId)), clip = track?.clips.find((c) => c.id === clipId);
  if (!clip || !isPictureClip(clip) || !clip.transition) return;
  selectTransition(clipId);
  if ((part !== 'transitionStart' && part !== 'transitionEnd') || track!.locked) return;
  const base = clip.transition.durationMs, side = part === 'transitionEnd' ? 1 : -1;
  startDrag(e, {
    threshold: 2, cursor: 'ew-resize',
    onMove(p) {
      const want = Math.max(100, Math.round(base + (side * 2 * p.dx) / pxPerMs())), r = preview([call('update_transition', { clipId, durationMs: want })]);
      if (!r.ok) return;
      const { durationMs } = r.results[0] as { durationMs: number };
      setBubble({ kind: 'info', clientX: p.clientX, title: `转场 ${shortDuration(durationMs)}`, warn: durationMs < want });
    },
    onEnd() { commitPreview({ label: '调整转场时长' }); selectTransition(clipId); finish(); }, onCancel: cancel,
  });
}

// ---------- 轨道头：换位与调高 ----------

export function onHeadPointerDown(e: Press, track: Track): void {
  const el = e.target as HTMLElement;
  if (e.button !== 0 || (isMac && e.ctrlKey) || el.closest('button')) return;
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  if (el.closest('[data-part=resize]')) { startResize(e, track); return; }
  const rows = rowsOf(currentSequence().tracks), row = rows.find((r) => r.track.id === track.id)!, reach = rows.filter((r) => !r.track.main && (r.track.type === 'audio') === (track.type === 'audio')), scrolled = dom.scroll?.scrollTop ?? 0;
  if (track.main || track.locked || reach.length < 2) {
    startDrag(e, { cursor: 'not-allowed', onMove: (p) => setBubble({ kind: 'info', clientX: p.clientX, title: track.main ? '主轨的位置固定' : track.locked ? '轨道已锁定，不能移动' : track.type === 'audio' ? '只有一条音频轨，无需排序' : '主轨上方只有这一条轨道', warn: true }), onEnd: finish, onCancel: finish });
    return;
  }
  // 限制在可换位的范围内，不会拖到主轨另一侧
  const low = reach[0]!.top - row.top, high = reach.at(-1)!.top + reach.at(-1)!.height - row.top - row.height;
  let index = row.index, dy = 0;
  startDrag(e, {
    cursor: 'grabbing', autoScroll: 'y',
    onMove(p) {
      dy = Math.min(high, Math.max(low, p.dy + (dom.scroll?.scrollTop ?? 0) - scrolled));
      const next = reorderTracks(rows, track.id, dy);
      index = next.index;
      setView({ trackDrag: { id: track.id, dy, offsets: next.offsets } });
    },
    onEnd() {
      const target = reorderTracks(rows, track.id, dy).offsets.get(track.id) ?? 0;
      setView({ trackDrag: null });
      if (index !== row.index) dispatch('move_track', { trackId: track.id, index }, { label: '调整轨道顺序' });
      finish();
      // 从松手处滑到落点
      requestAnimationFrame(() => dom.tracks?.querySelector(`[data-row="${track.id}"]`)?.animate([{ translate: `0 ${dy - target}px` }, { translate: '0 0' }], { duration: 160, easing: 'cubic-bezier(0.2, 0.7, 0.3, 1)' }));
    },
    onCancel() { setView({ trackDrag: null }); finish(); },
  });
}
function startResize(e: Press, track: Track): void {
  // 轨道整体居中时，加高的一半会向上长；换算后底边才跟得住指针
  const from = heightOf(track), free = Math.max(0, 2 * ((dom.tracks?.offsetTop ?? 14) - 14)), grown = (dy: number) => (dy <= free / 2 ? (free ? 2 * dy : dy) : dy + free / 2);
  startDrag(e, { threshold: 1, cursor: 'ns-resize', onMove: (p) => setHeight(track, from + grown(p.dy)), onEnd: finish, onCancel() { setHeight(track, from); finish(); } });
}

// ---------- 从面板或桌面拖入 ----------

const needsClip = new Set<Resource['kind']>(['animation', 'mask', 'voiceEffect', 'speedCurve']);
/** 资源拖到时间线某处的含义：作用于指针下的片段，还是新建片段 */
function dropPlan(item: InsertItem, { clientX, clientY, altKey }: DropPoint, free: boolean): { target: InsertTarget; targetClipId: string | null; snap: SnapPoint | null } {
  const rows = rowsOf(committedTracks()), y = yAt(clientY), at = Math.max(0, timeAt(clientX)), row = rowAt(rows, y);
  const under = row?.track.locked ? undefined : row?.track.clips.find((c) => contains(c, at));
  const { draft } = editorStore.getState(), resource = item.kind === 'resource' ? catalog.get(item.resourceId) : undefined, asset = item.kind === 'asset' ? draft.assets[item.assetId] : undefined, font = resource?.kind === 'font' || asset?.type === 'font';
  if (resource?.kind === 'transition') {
    const cut = nearestCut(rows, row, at);
    return { target: { atMs: Math.round(at), ...(cut ? { clipId: cut.id } : {}) }, targetClipId: cut?.id ?? null, snap: null };
  }
  // 占位图等着被换掉；其他片段按住 Alt 才替换，平时照常插入
  if (under && asset && replaceable(under, asset) && (altKey || isPlaceholder(under))) return { target: { replaceClipId: under.id }, targetClipId: under.id, snap: null };
  const applies = resource ? needsClip.has(resource.kind) || (under && isPictureClip(under) && (resource.kind === 'filter' || resource.kind === 'effect')) || (under?.type === 'text' && (resource.kind === 'textStyle' || font)) : asset?.type === 'lut' || (font && under?.type === 'text');
  if (applies) return { target: { clipId: under?.id ?? 'none' }, targetClipId: under?.id ?? null, snap: null };
  const type = resource ? ({ music: 'audio', sfx: 'audio', sticker: 'sticker', filter: 'filter', effect: 'effect' } as const)[resource.kind as 'music'] ?? 'text' : font ? 'text' : asset?.type === 'audio' ? 'audio' : 'video';
  const where = resolveDrop(rows, y, type), magnet = where.kind === 'track' && where.main && isMagneticTrack(rows.find((r) => r.track.main)!.track);
  const snap = !magnet && free ? nearestSnap(at, snapsFor([]), SNAP_PX / pxPerMs()) : null;
  return {
    target: { atMs: Math.round(snap?.ms ?? at), ...(where.kind === 'new' ? { trackId: 'new', newTrackIndex: where.index } : { trackId: where.main ? 'main' : where.trackId }), ...(resource?.kind === 'textStyle' || font ? { clipId: 'none' } : {}) },
    targetClipId: null, snap,
  };
}
/** 换素材要求同类：画面换画面，声音换声音 */
const replaceable = (clip: Clip, asset: Asset): boolean => ((clip.type === 'video' || clip.type === 'image') && (asset.type === 'video' || asset.type === 'image')) || (clip.type === 'audio' && asset.type === 'audio');
interface DropPoint { clientX: number; clientY: number; ctrlKey: boolean; metaKey: boolean; altKey: boolean }
function nearestCut(rows: readonly Row[], row: Row | undefined, at: number): Clip | null {
  const list = (row && row.track.type === 'video' ? [row.track] : rows.filter((r) => r.track.main).map((r) => r.track)).filter((t) => !t.locked);
  const cuts = list.flatMap((t) => t.clips.filter((c, i) => isPictureClip(c) && t.clips[i + 1]?.startMs === clipEnd(c)));
  return cuts.sort((a, b) => Math.abs(clipEnd(a) - at) - Math.abs(clipEnd(b) - at))[0] ?? null;
}

export function dragItems(items: readonly InsertItem[], e: DropPoint): void {
  const rows = committedTracks(), { target, targetClipId, snap } = dropPlan(items[0]!, e, snapping({ mod: e.ctrlKey || e.metaKey })), calls = insertCalls(items, target);
  const known = new Set(rows.flatMap((t) => t.clips.map((c) => c.id)));
  if (typeof calls === 'string') {
    cancelPreview();
    setView({ drag: null, snapMs: null });
    setBubble({ kind: 'info', clientX: e.clientX, title: calls, warn: true });
    return;
  }
  const r = preview(calls), live = currentSequence().tracks, fresh = r.ok ? live.flatMap((t) => t.clips.filter((c) => !known.has(c.id)).map((c) => c.id)) : [];
  const created = r.ok ? live.find((t) => !rows.some((x) => x.id === t.id)) : undefined;
  setView({
    animate: true, snapMs: snap?.ms ?? null,
    drag: { kind: 'drop', rows, ids: new Set(fresh), pinned: null, insertY: created ? insertionY(rowsOf(rows), live, created.id) : null, floating: false, targetClipId },
  });
  const item = items[0]!, asset = item.kind === 'asset' ? editorStore.getState().draft.assets[item.assetId] : undefined, over = rowAt(rowsOf(rows), yAt(e.clientY))?.track.clips.find((c) => contains(c, timeAt(e.clientX))), hint = Boolean(asset && over && replaceable(over, asset));
  const on = targetClipId ? rows.flatMap((t) => t.clips).find((c) => c.id === targetClipId) : undefined, first = fresh.length ? moved(fresh[0]!) : undefined;
  setBubble(!r.ok ? { kind: 'info', clientX: e.clientX, title: r.error.message, warn: true }
    : on ? { kind: 'info', clientX: e.clientX, title: calls[0]?.name === 'add_transition' ? '添加到此处衔接' : target.replaceClipId ? `替换「${clipTitle(on).slice(0, 14)}」` : `应用到${CLIP_LABELS[on.type]}「${clipTitle(on).slice(0, 14)}」` }
      : { kind: 'info', clientX: e.clientX, title: formatTimecode(first?.startMs ?? target.atMs ?? 0, fps()), ...(first ? { detail: hint ? '按住 Alt 可替换此片段' : shortDuration(first.durationMs) } : {}) });
}
export function leaveItems(): void { if (view.getState().drag?.kind === 'drop' || editorStore.getState().previewing) cancelPreview(); finish(); }
export function dropItems(items: readonly InsertItem[], e: DropPoint): void {
  const { target } = dropPlan(items[0]!, e, snapping({ mod: e.ctrlKey || e.metaKey }));
  cancelPreview(); finish();
  insertItems(items, target);
}
/** 桌面文件拖入时只知道位置，不知道内容 */
export function dragFiles(e: { clientX: number }): void { setBubble({ kind: 'info', clientX: e.clientX, title: '松开后导入并添加到时间线' }); }

export const interacting = (): boolean => drags.active || view.getState().drag !== null;
