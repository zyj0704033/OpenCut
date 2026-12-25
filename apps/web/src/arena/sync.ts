/** 几个画面同步播放的计算，不含浏览器部分 */
export interface FrameState { timeMs: number; durationMs: number; playing: boolean }
export interface SyncState { playing: boolean; timeMs: number; durationMs: number }

/** 作为时间基准的那个：正在听的优先；它播完了而别的还在播时，取还在播的 */
const leaderOf = (frames: readonly FrameState[], listening: number): number => { const f = frames[listening]; return f && (f.playing || !frames.some((x) => x.playing)) ? listening : frames.findIndex((x) => x.playing); };

export function groupState(frames: readonly FrameState[], listening: number): SyncState {
  if (!frames.length) return { playing: false, timeMs: 0, durationMs: 0 };
  const playing = frames.some((f) => f.playing), durationMs = Math.max(...frames.map((f) => f.durationMs));
  // 停下时，正在听的可能较短、停在它自己的末帧，以走得最远的为准
  const timeMs = playing ? frames[leaderOf(frames, listening)]!.timeMs : Math.max(...frames.map((f) => f.timeMs));
  return { playing, timeMs, durationMs };
}

/** 差得不多就不动；纠正本身要重新解码、会再落后一点，因此两次纠正之间留足时间 */
const DRIFT_MS = 200, REST_MS = 4000;
/** 需要纠正的画面与目标时间。corrected 记录各画面上次纠正的时刻 */
export function planSync(frames: readonly FrameState[], listening: number, corrected: Map<number, number>, nowMs: number): { index: number; timeMs: number }[] {
  const leader = leaderOf(frames, listening), at = frames[leader];
  if (!at?.playing) return [];
  return frames.flatMap((f, index) => {
    if (index === leader || !f.playing || at.timeMs >= f.durationMs || Math.abs(f.timeMs - at.timeMs) <= DRIFT_MS || nowMs - (corrected.get(index) ?? -Infinity) < REST_MS) return [];
    corrected.set(index, nowMs);
    return [{ index, timeMs: at.timeMs }];
  });
}
