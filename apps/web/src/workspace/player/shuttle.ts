import { services } from '@/app/services.ts';
import { playbackStore } from '@/store';

/** J K L 穿梭：L 前进、J 后退，重复按加速，K 停止 */
const SPEEDS = [1, 2, 4];
let reverse = 0, normalRate: number | null = null;

export function stopShuttle(): void {
  reverse = 0;
  if (normalRate !== null) { playbackStore.setState({ rate: normalRate }); normalRate = null; }
}
export function shuttleStop(): void { services().media.player.pause(); stopShuttle(); }
export function shuttleForward(): void {
  const { player } = services().media, state = playbackStore.getState();
  if (reverse) stopShuttle();
  if (!state.playing) { stopShuttle(); player.play(); return; }
  normalRate ??= state.rate;
  playbackStore.setState({ rate: SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.findIndex((s) => s > state.rate) < 0 ? SPEEDS.length - 1 : SPEEDS.findIndex((s) => s > state.rate))]! });
}
/** 播放器只支持正向播放，倒放以逐次定位实现：来不及画的帧自动跳过，速度始终准确 */
export function shuttleBackward(): void {
  const { player } = services().media;
  if (reverse) { reverse = SPEEDS[Math.min(SPEEDS.length - 1, SPEEDS.indexOf(reverse) + 1)]!; return; }
  player.pause(); stopShuttle();
  reverse = SPEEDS[0]!;
  let last = performance.now(), at = playbackStore.getState().timeMs, expected = at;
  void (async () => {
    while (reverse) {
      await new Promise((r) => requestAnimationFrame(r));
      const state = playbackStore.getState();
      // 期间被别处播放或定位则让出控制
      if (!reverse || state.playing || Math.abs(state.timeMs - expected) > 1) { reverse = 0; return; }
      const now = performance.now();
      at = Math.max(0, at - (now - last) * reverse); last = now;
      await player.seek(at);
      expected = playbackStore.getState().timeMs;
      if (at <= 0) reverse = 0;
    }
  })();
}
/** 正常暂停后恢复原倍速 */
playbackStore.subscribe((s, p) => { if (p.playing && !s.playing && normalRate !== null) setTimeout(() => { if (!playbackStore.getState().playing) stopShuttle(); }, 300); });
