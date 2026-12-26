import { Spinner } from '@/ui';
import { usePlayback } from '@/store';
import { graphicStore } from './edits.ts';
import css from './graphics.module.css';

/** 播放器角上的标识：眼前这一帧是改动后的预览，整段画面还没更新 */
export function StillBadge() {
  const still = graphicStore((s) => s.still), here = usePlayback((s) => still !== null && !s.playing && s.scrubMs === null && Math.abs(s.timeMs - still.timeMs) <= 1);
  if (!still || !here) return null;
  return <div className={css.still} data-testid="graphic-still" data-ready={still.url !== null || undefined}>{still.url === null && <Spinner />}{still.url === null ? '正在画预览' : '预览 · 整段画面稍后更新'}</div>;
}
