import type { Clip, Draft } from './schema/index.ts';
import { isTimedClip } from './schema/index.ts';
import { sequenceDuration, sourceToClipTime } from './time.ts';

/** 裁剪可到达的片段内时刻 [最左, 最右]（相对当前开头，可为负）；无素材限制时为 ±Infinity。 */
export function trimBounds(draft: Draft, clip: Clip): [number, number] {
  const limit = sourceDurationOf(draft, clip);
  if (limit === Infinity || !isTimedClip(clip)) return [-Infinity, Infinity];
  const a = sourceToClipTime(clip, 0), b = sourceToClipTime(clip, limit);
  return [Math.min(a, b), Math.max(a, b)];
}
/** 素材可用总时长；没有素材时间的片段为 Infinity */
export function sourceDurationOf(draft: Draft, clip: Clip): number {
  if (clip.type === 'compound') { const c = draft.compounds[clip.compoundId]; return c ? sequenceDuration(c) : 0; }
  if (clip.type === 'video' && clip.freezeMs !== null) return Infinity;
  if (clip.type === 'video' || clip.type === 'audio') return draft.assets[clip.assetId]?.durationMs || clip.source.startMs + clip.source.durationMs;
  return Infinity;
}
