import { sourceToClipTime, type AudioClip } from '@opencut/core';
import css from './clip.module.css';

/** 片段内可见的节拍点（相对片段开头的毫秒） */
export function localBeats(clip: AudioClip, fromMs = 0, toMs = clip.durationMs): number[] {
  return clip.beatsMs.map((b) => sourceToClipTime(clip, b)).filter((t) => t >= Math.max(0, fromMs) && t <= Math.min(clip.durationMs, toMs));
}
/** 踩点标记：一个 SVG 路径画完所有圆点，几千个节拍也只有一个节点 */
export function Beats({ clip, px, from, to }: { clip: AudioClip; px: number; from: number; to: number }) {
  let last = -Infinity;
  const dots = localBeats(clip, from / px, to / px).map((t) => t * px - from).filter((x) => { if (x - last < 4) return false; last = x; return true; });
  return <svg className={css.beats} data-testid="beats" data-count={clip.beatsMs.length} style={{ left: from, width: Math.max(1, to - from) }}><path d={dots.map((x) => `M${x.toFixed(1)} 4h0`).join('')} /></svg>;
}
