import type { Draft } from './schema/index.ts';
import { ROOT } from './schema/index.ts';
import { getSequence } from './scene.ts';
import { clipEnd, sourceToClipTime } from './time.ts';
import type { Box } from './geometry.ts';
import { boxBounds } from './geometry.ts';

export interface SnapPoint { ms: number; kind: 'zero' | 'playhead' | 'clip' | 'marker' | 'beat' | 'keyframe'; id?: string }

/** 时间线上可吸附的时刻，升序去重。拖动中的片段应通过 excludeClipIds 排除。 */
export function collectSnapPoints(draft: Draft, options: { sequenceId?: string; excludeClipIds?: Iterable<string>; playheadMs?: number } = {}): SnapPoint[] {
  const sequence = getSequence(draft, options.sequenceId ?? ROOT);
  const excluded = new Set(options.excludeClipIds ?? []);
  const points: SnapPoint[] = [{ ms: 0, kind: 'zero' }];
  if (options.playheadMs !== undefined) points.push({ ms: options.playheadMs, kind: 'playhead' });
  for (const marker of sequence?.markers ?? []) points.push({ ms: marker.timeMs, kind: 'marker', id: marker.id });
  for (const track of sequence?.tracks ?? []) for (const clip of track.clips) {
    if (excluded.has(clip.id)) continue;
    points.push({ ms: clip.startMs, kind: 'clip', id: clip.id }, { ms: clipEnd(clip), kind: 'clip', id: clip.id });
    if (clip.type === 'audio') for (const beat of clip.beatsMs) {
      const local = Math.round(sourceToClipTime(clip, beat));
      if (local > 0 && local < clip.durationMs) points.push({ ms: clip.startMs + local, kind: 'beat', id: clip.id });
    }
  }
  const seen = new Set<number>();
  return points.sort((a, b) => a.ms - b.ms).filter((p) => !seen.has(p.ms) && seen.add(p.ms));
}

export function nearestSnap(ms: number, points: readonly SnapPoint[], thresholdMs: number): SnapPoint | null {
  let best: SnapPoint | null = null, distance = thresholdMs;
  for (const p of points) {
    const d = Math.abs(p.ms - ms);
    if (d <= distance && (d < distance || !best)) { best = p; distance = d; }
  }
  return best;
}

/** 移动一段区间：头尾任一边靠近吸附点即吸附，取偏差最小者。 */
export function snapRange(startMs: number, durationMs: number, points: readonly SnapPoint[], thresholdMs: number): { startMs: number; snap: SnapPoint | null } {
  const head = nearestSnap(startMs, points, thresholdMs), tail = nearestSnap(startMs + durationMs, points, thresholdMs);
  const dHead = head ? Math.abs(head.ms - startMs) : Infinity, dTail = tail ? Math.abs(tail.ms - startMs - durationMs) : Infinity;
  if (head && dHead <= dTail) return { startMs: head.ms, snap: head };
  if (tail && tail.ms >= durationMs) return { startMs: tail.ms - durationMs, snap: tail };
  return { startMs, snap: null };
}

export interface Guide { axis: 'x' | 'y'; /** 画布像素位置 */ at: number }
/** 画布拖动吸附：边缘与中心对齐画布和其他元素。返回应叠加的位移和要画的参考线。 */
export function snapBox(box: Box, canvas: { width: number; height: number }, others: readonly Box[], thresholdPx: number): { dx: number; dy: number; guides: Guide[] } {
  const own = boxBounds(box);
  const bounds = others.map(boxBounds);
  const solve = (axis: 'x' | 'y') => {
    const horizontal = axis === 'x';
    const candidates = horizontal ? [own.left, box.cx, own.right] : [own.top, box.cy, own.bottom];
    const size = horizontal ? canvas.width : canvas.height;
    const targets = [0, size / 2, size, ...others.map((o) => (horizontal ? o.cx : o.cy)), ...bounds.flatMap((b) => (horizontal ? [b.left, b.right] : [b.top, b.bottom]))];
    let best = { delta: 0, distance: Infinity, at: 0 };
    for (const target of targets) for (const c of candidates) {
      const distance = Math.abs(target - c);
      if (distance <= thresholdPx && distance < best.distance) best = { delta: target - c, distance, at: target };
    }
    return best;
  };
  const x = solve('x'), y = solve('y');
  const guides: Guide[] = [];
  if (x.distance < Infinity) guides.push({ axis: 'x', at: x.at });
  if (y.distance < Infinity) guides.push({ axis: 'y', at: y.at });
  return { dx: x.delta, dy: y.delta, guides };
}
/** 旋转吸附到 45° 的倍数 */
export function snapRotation(degrees: number, threshold = 3): number {
  const nearest = Math.round(degrees / 45) * 45;
  return Math.abs(degrees - nearest) <= threshold ? nearest : degrees;
}
