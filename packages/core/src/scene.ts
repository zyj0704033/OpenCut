import {
  ROOT, isTimedClip,
  type Asset, type AudioClip, type AudioProps, type Background, type Clip, type CompoundClip, type Draft, type Sequence, type Track, type Transition, type VideoClip,
} from './schema/index.ts';
import { activeAnimations, evaluateClip, evaluateGain, type ActiveAnimation } from './evaluate.ts';
import { clipEnd, clipRateAt, clipToSourceTime, contains, frameToMs, msToFrame, sourceToClipTime } from './time.ts';

export function getSequence(draft: Draft, sequenceId: string = ROOT): Sequence | undefined {
  return sequenceId === ROOT ? draft : draft.compounds[sequenceId];
}
export const mainTrack = (sequence: Pick<Sequence, 'tracks'>): Track => sequence.tracks.find((t) => t.main)!;

export interface ClipLocation { sequenceId: string; track: Track; trackIndex: number; clip: Clip; index: number }
/** 在主时间线和所有复合片段中查找片段。 */
export function findClip(draft: Draft, clipId: string): ClipLocation | undefined {
  const look = (sequenceId: string, tracks: Track[]): ClipLocation | undefined => {
    for (let trackIndex = 0; trackIndex < tracks.length; trackIndex++) {
      const track = tracks[trackIndex]!;
      const index = track.clips.findIndex((c) => c.id === clipId);
      if (index >= 0) return { sequenceId, track, trackIndex, clip: track.clips[index]!, index };
    }
    return undefined;
  };
  const found = look(ROOT, draft.tracks);
  if (found) return found;
  for (const id in draft.compounds) {
    const inner = look(id, draft.compounds[id]!.tracks);
    if (inner) return inner;
  }
  return undefined;
}
export function findTrack(draft: Draft, trackId: string): { sequenceId: string; track: Track; index: number } | undefined {
  for (const [sequenceId, tracks] of [[ROOT, draft.tracks] as const, ...Object.values(draft.compounds).map((c) => [c.id, c.tracks] as const)]) {
    const index = tracks.findIndex((t) => t.id === trackId);
    if (index >= 0) return { sequenceId, track: tracks[index]!, index };
  }
  return undefined;
}

// ---------- 画面 ----------

/** 某时刻要画的一个片段。clip 已代入关键帧；其余时间量都已换算好，渲染时无需再理解变速、倒放、定格。 */
export interface SceneLayer<C extends Clip = Clip> {
  clip: C;
  trackId: string;
  /** 片段内时刻（浮点毫秒）；转场中可小于 0 或超过片段时长 */
  localMs: number;
  /** 视频/动图应取的素材时刻；静态图、文字等为 0 */
  sourceMs: number;
  asset: Asset | null;
  animations: ActiveAnimation[];
  /** 复合片段的内部画面，透明背景 */
  children: Scene | null;
}
export type SceneItem =
  | { kind: 'layer'; layer: SceneLayer }
  /** 转场期间，前后两个片段合并为一项 */
  | { kind: 'transition'; transition: Transition; progress: number; from: SceneLayer; to: SceneLayer; trackId: string };
export interface Scene {
  timeMs: number;
  width: number;
  height: number;
  /** null 表示透明（复合片段内部） */
  background: Background | null;
  /** background 为 blur 时用于放大模糊的图层 */
  backgroundLayer: SceneLayer | null;
  /** 从下到上。effect/filter/adjustment 图层作用于已画好的全部内容 */
  items: SceneItem[];
}

/** 帧网格上的毫秒值还原为精确时刻，避免 33ms 与 33.33ms 之差导致取错素材帧 */
function exact(ms: number, fps: number): number {
  const n = Math.round((ms * fps) / 1000);
  return frameToMs(n, fps) === ms ? (n * 1000) / fps : ms;
}

/**
 * 取素材帧的统一规则：显示时间戳 <= sourceMs + 该容差 的最后一帧。素材入点是整数毫秒，必须容忍取整误差。
 */
export const FRAME_TOLERANCE_MS = 0.75;

function makeLayer(draft: Draft, clip: Clip, trackId: string, timeMs: number, extended: boolean, depth: number): SceneLayer {
  const { fps } = draft.canvas;
  const localMs = exact(timeMs, fps) - exact(clip.startMs, fps);
  const asset = 'assetId' in clip ? draft.assets[clip.assetId] ?? null : null;
  let sourceMs = 0;
  let children: Scene | null = null;
  if (clip.type === 'image' && asset && asset.durationMs > 0) sourceMs = ((localMs % asset.durationMs) + asset.durationMs) % asset.durationMs;
  if (clip.type === 'video' && clip.freezeMs !== null) sourceMs = clip.freezeMs;
  else if (isTimedClip(clip)) {
    sourceMs = clipToSourceTime(clip, localMs);
    const { startMs, durationMs } = clip.source;
    // 转场取用选区外的余量；余量用尽则停在素材首尾帧
    const [lo, hi] = extended ? [0, (asset?.durationMs || startMs + durationMs) - 1] : [startMs, startMs + durationMs - 1];
    sourceMs = Math.min(Math.max(sourceMs, lo), Math.max(lo, hi));
    if (clip.type === 'compound' && depth < 8) children = sceneOf(draft, clip.compoundId, sourceMs, false, depth + 1);
  }
  return { clip: evaluateClip(clip, localMs), trackId, localMs, sourceMs, asset, children, animations: activeAnimations(clip, localMs) };
}

/** 转场覆盖的时间窗；与下一片段不相邻时为 null */
export function transitionWindow(clip: Clip, next: Clip | undefined): { startMs: number; endMs: number; cutMs: number } | null {
  if (!('transition' in clip) || !clip.transition || !next || !('transition' in next) || clipEnd(clip) !== next.startMs) return null;
  const cutMs = next.startMs, startMs = cutMs - Math.floor(clip.transition.durationMs / 2);
  return { startMs, endMs: startMs + clip.transition.durationMs, cutMs };
}

function sceneOf(draft: Draft, sequenceId: string, time: number, root: boolean, depth: number): Scene | null {
  const sequence = getSequence(draft, sequenceId);
  if (!sequence) return null;
  const { width, height, fps, background } = draft.canvas;
  const timeMs = frameToMs(msToFrame(time, fps), fps);
  const items: SceneItem[] = [];
  let mainLayer: SceneLayer | null = null;
  for (const track of sequence.tracks) {
    if (track.type === 'audio' || track.hidden) continue;
    const clips = track.clips.filter((c) => !c.disabled);
    const layer = (clip: Clip, extended = false) => makeLayer(draft, clip, track.id, timeMs, extended, depth);
    const index = clips.findIndex((c) => contains(c, timeMs));
    if (index < 0) continue;
    const clip = clips[index]!;
    let item: SceneItem | null = null;
    // 当前片段与前后邻居之间可能正在转场；时长已被限制，两个转场不会重叠
    for (const i of [index - 1, index]) {
      const a = clips[i], b = clips[i + 1];
      const range = a && transitionWindow(a, b);
      if (range && b && 'transition' in a && a.transition && timeMs >= range.startMs && timeMs < range.endMs) {
        const progress = (timeMs - range.startMs) / a.transition.durationMs;
        item = { kind: 'transition', transition: a.transition, progress, from: layer(a, true), to: layer(b, true), trackId: track.id };
      }
    }
    item ??= { kind: 'layer', layer: layer(clip) };
    if (track.main) mainLayer = item.kind === 'layer' ? item.layer : item.progress < 0.5 ? item.from : item.to;
    items.push(item);
  }
  const own = mainLayer && 'background' in mainLayer.clip ? mainLayer.clip.background : null;
  return {
    timeMs, width, height, items,
    background: root ? own ?? background : null,
    backgroundLayer: root && (own ?? background).type === 'blur' ? mainLayer : null,
  };
}

/**
 * 某时刻的完整画面描述，预览、导出、缩略图共用。时间会落到所在帧。
 * sequenceId 传复合片段 ID 时，渲染其内部时间线（进入复合片段编辑时使用），此时同样有画布背景。
 */
export function buildScene(draft: Draft, sequenceId: string, timeMs: number): Scene {
  return sceneOf(draft, sequenceId, timeMs, true, 0) ?? {
    timeMs, width: draft.canvas.width, height: draft.canvas.height, background: draft.canvas.background, backgroundLayer: null, items: [],
  };
}

/** 封面叠加层等单个片段 → 图层（不在时间线上的片段也可渲染） */
export const layerForClip = (draft: Draft, clip: Clip, localMs = 0): SceneLayer =>
  makeLayer(draft, clip, '', clip.startMs + localMs, false, 0);

/** 遍历场景中的所有图层（含复合片段内部） */
export function forEachLayer(scene: Scene, visit: (layer: SceneLayer) => void): void {
  for (const item of scene.items) {
    for (const layer of item.kind === 'layer' ? [item.layer] : [item.from, item.to]) {
      visit(layer);
      if (layer.children) forEachLayer(layer.children, visit);
    }
  }
}

// ---------- 媒体时间表（声音播放、视频预加载） ----------

/** 摊平后的一段素材播放，复合片段已展开，全部时刻以根时间线毫秒计。 */
export interface MediaSegment {
  /** 稳定标识：片段 ID 路径，如 clip_9/clip_2 */
  id: string;
  clip: VideoClip | AudioClip;
  assetId: string;
  startMs: number;
  endMs: number;
  /** 根时刻 → 素材时刻 */
  sourceAt(rootMs: number): number;
  /** 根时刻的实际播放速率（正数，含外层复合片段变速） */
  rateAt(rootMs: number): number;
  /** 恒定速率时给出该值，曲线变速为 null */
  constantRate: number | null;
  reversed: boolean;
  /** 根时刻的线性增益，已含音量关键帧、淡入淡出和外层复合片段 */
  gainAt(rootMs: number): number;
  /** 声音处理参数；pitch 已累加外层复合片段 */
  audio: AudioProps;
}

interface Outer { toLocal(rootMs: number): number; toRoot(localMs: number): number; rate(rootMs: number): number; gain(rootMs: number): number; constant: number | null; reversed: boolean; startMs: number; endMs: number; pitch: number; path: string }
const IDENTITY: Outer = { toLocal: (t) => t, toRoot: (t) => t, rate: () => 1, gain: () => 1, constant: 1, reversed: false, startMs: 0, endMs: Infinity, pitch: 0, path: '' };

function collect(draft: Draft, sequenceId: string, kind: 'audio' | 'video', outer: Outer, depth: number, out: MediaSegment[]): void {
  const sequence = getSequence(draft, sequenceId);
  if (!sequence || depth > 8) return;
  for (const track of sequence.tracks) {
    if (kind === 'audio' ? track.muted : track.hidden || track.type !== 'video') continue;
    for (const clip of track.clips) {
      if (clip.disabled || !isTimedClip(clip)) continue;
      if (clip.type === 'video' && kind === 'audio' && (clip.freezeMs !== null || clip.audioDetached || !draft.assets[clip.assetId]?.hasAudio)) continue;
      const a = outer.toRoot(clip.startMs), b = outer.toRoot(clipEnd(clip));
      const startMs = Math.max(outer.startMs, Math.min(a, b)), endMs = Math.min(outer.endMs, Math.max(a, b));
      if (endMs - startMs < 1) continue;
      const local = (t: number) => outer.toLocal(t) - clip.startMs;
      const shared = {
        startMs, endMs,
        rate: (t: number) => outer.rate(t) * clipRateAt(clip, local(t)),
        gain: (t: number) => outer.gain(t) * evaluateGain(clip, Math.min(clip.durationMs, Math.max(0, local(t)))),
        constant: outer.constant !== null && clip.speed.mode === 'constant' ? outer.constant * clip.speed.rate : null,
        reversed: outer.reversed !== clip.reversed,
        pitch: outer.pitch + clip.audio.pitch,
        path: outer.path + clip.id,
      };
      if (clip.type === 'compound') {
        nest(draft, clip, kind, outer, { ...shared, path: `${shared.path}/`, toLocal: (t) => clipToSourceTime(clip, local(t)), toRoot: (s) => outer.toRoot(clip.startMs + sourceToClipTime(clip, s)) }, depth, out);
      } else {
        const freeze = clip.type === 'video' ? clip.freezeMs : null;
        out.push({
          id: shared.path, clip, assetId: clip.assetId, startMs, endMs, reversed: shared.reversed,
          constantRate: shared.constant, rateAt: shared.rate, gainAt: shared.gain,
          sourceAt: (t) => freeze ?? clipToSourceTime(clip, local(t)),
          audio: { ...clip.audio, pitch: shared.pitch },
        });
      }
    }
  }
}
function nest(draft: Draft, clip: CompoundClip, kind: 'audio' | 'video', outer: Outer, inner: Outer, depth: number, out: MediaSegment[]): void {
  if (kind === 'audio' && clip.audio.muted) return;
  collect(draft, clip.compoundId, kind, inner, depth + 1, out);
}

const bySegmentStart = (a: MediaSegment, b: MediaSegment) => a.startMs - b.startMs;
/** 全部会发声的片段（轨道静音、已分离音频、定格、无音轨的视频已剔除；片段静音体现在 gainAt）。 */
export function collectAudio(draft: Draft, sequenceId: string = ROOT): MediaSegment[] {
  const out: MediaSegment[] = [];
  collect(draft, sequenceId, 'audio', IDENTITY, 0, out);
  return out.sort(bySegmentStart);
}
/** 全部需要解码的视频片段，供播放前预加载。 */
export function collectVideo(draft: Draft, sequenceId: string = ROOT): MediaSegment[] {
  const out: MediaSegment[] = [];
  collect(draft, sequenceId, 'video', IDENTITY, 0, out);
  return out.sort(bySegmentStart);
}
