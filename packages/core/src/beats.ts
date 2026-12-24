import type { AudioClip, Draft } from './schema/index.ts';
import { clipEnd, sourceToClipTime } from './time.ts';

/**
 * 音频片段的节拍在时间线上的时刻（升序，限于片段范围内）。
 * 优先用片段上已标的点，没有则用素材自带的节拍，因此刚加入的内置配乐无需先踩点就能用于卡点。
 */
export function clipBeats(draft: Pick<Draft, 'assets'>, clip: AudioClip): number[] {
  const beats = clip.beatsMs.length ? clip.beatsMs : draft.assets[clip.assetId]?.analysis?.beatsMs ?? [];
  return beats.map((b) => Math.round(clip.startMs + sourceToClipTime(clip, b))).filter((t) => t >= clip.startMs && t < clipEnd(clip)).sort((a, b) => a - b);
}
