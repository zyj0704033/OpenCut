import { sourceToClipTime, type Asset, type AudioClip } from '@opencut/core';
import css from './clip.module.css';

/** 要显示的节拍（素材时刻）：片段上已踩的点，没有则用配乐自带的节拍 */
export const beatsOf = (clip: AudioClip, asset: Asset | undefined): readonly number[] => (clip.beatsMs.length ? clip.beatsMs : asset?.analysis?.beatsMs ?? []);
/** 踩点标记：一个 SVG 路径画完所有圆点，几千个节拍也只有一个节点。配乐自带、尚未踩点的画得淡一些 */
export function Beats({ clip, beats, px, from, to }: { clip: AudioClip; beats: readonly number[]; px: number; from: number; to: number }) {
  let last = -Infinity;
  const [low, high] = [Math.max(0, from / px), Math.min(clip.durationMs, to / px)];
  const dots = beats.map((b) => sourceToClipTime(clip, b)).filter((t) => t >= low && t <= high).map((t) => t * px - from).filter((x) => { if (x - last < 5) return false; last = x; return true; });
  return <svg className={css.beats} data-testid="beats" data-count={beats.length} data-own={clip.beatsMs.length > 0 || undefined} style={{ left: from, width: Math.max(1, to - from) }}><path d={dots.map((x) => `M${x.toFixed(1)} 4h0`).join('')} /></svg>;
}
