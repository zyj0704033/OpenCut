import { cancelPreview, commitPreview, editorStore, preview } from '@/store';
import type { RawCall, CommandCall } from '@opencut/core';

type Calls = readonly (CommandCall | RawCall)[];
export interface DragHandlers {
  /** 返回要预览的命令；null 表示本次不变 */
  move(e: { x: number; y: number; shiftKey: boolean; altKey: boolean; metaKey: boolean }): Calls | null;
  /** 没有移动就松手（点击） */
  click?(): void;
  /** 结束，committed 表示已写入草稿 */
  end?(committed: boolean): void;
  label?: string;
  threshold?: number;
}

/** 指针拖动：移动时预览（每帧最多一次），松手提交为一步历史，Esc 取消。 */
export function startDrag(e: { clientX: number; clientY: number; pointerId: number }, handlers: DragHandlers): void {
  const start = { x: e.clientX, y: e.clientY }, threshold = handlers.threshold ?? 3;
  let last: PointerEvent | null = null, frame = 0, active = false;
  const apply = () => {
    frame = 0;
    if (!last) return;
    const calls = handlers.move({ x: last.clientX - start.x, y: last.clientY - start.y, shiftKey: last.shiftKey, altKey: last.altKey, metaKey: last.metaKey || last.ctrlKey });
    last = null;
    if (calls) preview(calls);
  };
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    if (!active && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < threshold) return;
    active = true; last = ev;
    if (!frame) frame = requestAnimationFrame(apply);
  };
  const finish = (commit: boolean) => {
    window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancel, true); window.removeEventListener('keydown', key, true);
    cancelAnimationFrame(frame);
    if (commit && active) apply();
    const changed = editorStore.getState().previewing;
    if (changed) { if (commit) commitPreview(handlers.label ? { label: handlers.label } : {}); else cancelPreview(); }
    if (commit && !active) handlers.click?.();
    handlers.end?.(commit && active);
  };
  const up = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) finish(true); };
  const cancel = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) finish(false); };
  const key = (ev: KeyboardEvent) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); } };
  window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', cancel, true); window.addEventListener('keydown', key, true);
}
