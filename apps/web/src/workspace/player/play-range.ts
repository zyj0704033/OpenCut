import { services } from '@/app/services.ts';
import { editorStore, playbackStore } from '@/store';

let stop: (() => void) | null = null;
/** 播放一小段后自动停住，用于刚套用动画、转场时预览效果。用户插手（暂停、定位）即放弃 */
export async function playRange(fromMs: number, toMs: number): Promise<void> {
  stop?.();
  if (editorStore.getState().monitor.kind !== 'timeline') return;
  const { player } = services().media, back = fromMs;
  player.pause();
  let cancelled = false, unsubscribe = () => {};
  stop = () => { cancelled = true; unsubscribe(); stop = null; };
  await player.seek(Math.max(0, fromMs));
  if (cancelled) return;
  let started = false;
  unsubscribe = playbackStore.subscribe((s) => {
    if (s.playing) started = true;
    if (started && !s.playing) { stop?.(); return; }
    if (s.playing && s.timeMs >= toMs) { stop?.(); player.pause(); void player.seek(Math.min(toMs, Math.max(back, playbackStore.getState().durationMs - 1))); }
  });
  player.play();
}
