import { dom } from './view.ts';
import { HEAD_W } from './geometry.ts';

export interface DragPoint { clientX: number; clientY: number; dx: number; dy: number; alt: boolean; shift: boolean; mod: boolean }
export interface DragHandlers {
  /** 移动超过阈值才算拖动 */
  threshold?: number;
  cursor?: string;
  autoScroll?: 'x' | 'y' | 'both';
  /** 可返回另一套处理，用于按起手方向决定这次拖动做什么 */
  onStart?(p: DragPoint): DragHandlers | void;
  /** 至多每帧一次；自动滚动时即使指针不动也会触发 */
  onMove(p: DragPoint): void;
  onEnd(p: DragPoint): void;
  /** 按下后没有移动就松开 */
  onClick?(e: PointerEvent): void;
  /** Esc 或系统中断 */
  onCancel?(): void;
}
export const drags = { active: false };

/** 指针拖动：阈值、按帧合并、边缘自动滚动、Esc 取消。返回取消函数 */
export function startDrag(e: { clientX: number; clientY: number }, handlers: DragHandlers): () => void {
  let h = handlers;
  const threshold = h.threshold ?? 3, origin = { x: e.clientX, y: e.clientY, scroll: dom.scroll?.scrollLeft ?? 0 };
  let started = false, dirty = false, frame = 0, cover: HTMLDivElement | null = null;
  let last = { clientX: e.clientX, clientY: e.clientY, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false };
  // dx 计入滚动距离，拖动量始终对应时间线上的位移
  const point = (): DragPoint => ({ clientX: last.clientX, clientY: last.clientY, dx: last.clientX - origin.x + (dom.scroll?.scrollLeft ?? 0) - origin.scroll, dy: last.clientY - origin.y, alt: last.altKey, shift: last.shiftKey, mod: last.ctrlKey || last.metaKey });
  const tick = () => {
    frame = requestAnimationFrame(tick);
    if (h.autoScroll && scrollAtEdge(last.clientX, last.clientY, h.autoScroll !== 'x', h.autoScroll !== 'y')) dirty = true;
    if (dirty) { dirty = false; h.onMove(point()); }
  };
  const move = (ev: PointerEvent) => {
    last = ev; dirty = true;
    if (started || Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) < threshold) return;
    started = drags.active = true;
    const other = h.onStart?.(point());
    if (other) { h = other; h.onStart?.(point()); }
    cover = document.createElement('div');
    Object.assign(cover.style, { position: 'fixed', inset: '0', zIndex: '90', cursor: h.cursor ?? 'default' });
    document.body.append(cover);
    tick();
  };
  const finish = () => {
    cancelAnimationFrame(frame); cover?.remove(); drags.active = false;
    window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel);
    window.removeEventListener('keydown', key, true); window.removeEventListener('keyup', key, true); window.removeEventListener('blur', cancel);
  };
  const up = (ev: PointerEvent) => {
    last = ev; finish();
    if (!started) { h.onClick?.(ev); return; }
    h.onMove(point());
    h.onEnd(point());
  };
  const cancel = () => { finish(); h.onCancel?.(); };
  const key = (ev: KeyboardEvent) => {
    // 拖动中屏蔽其他快捷键，避免改动草稿与预览打架
    ev.stopPropagation(); ev.preventDefault();
    if (ev.key === 'Escape') { if (ev.type === 'keydown') cancel(); } else if (['Alt', 'Shift', 'Control', 'Meta'].includes(ev.key)) { last = { ...last, clientX: last.clientX, clientY: last.clientY, altKey: ev.altKey, shiftKey: ev.shiftKey, ctrlKey: ev.ctrlKey, metaKey: ev.metaKey }; dirty = true; }
  };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', cancel);
  window.addEventListener('keydown', key, true); window.addEventListener('keyup', key, true); window.addEventListener('blur', cancel);
  return cancel;
}

/** 指针靠近时间线边缘时滚动，越近越快。返回是否滚动了 */
export function scrollAtEdge(x: number, y: number, vertical: boolean, horizontal = true): boolean {
  const scroll = dom.scroll;
  if (!scroll) return false;
  const box = scroll.getBoundingClientRect(), zone = 36, before = [scroll.scrollLeft, scroll.scrollTop];
  const speed = (near: number) => Math.min(26, 3 + Math.max(0, near) * 0.45);
  const left = box.left + HEAD_W + zone - x, right = x - (box.right - zone), top = box.top + zone - y, bottom = y - (box.bottom - zone);
  if (horizontal) { if (left > 0) scroll.scrollLeft -= speed(left); else if (right > 0) scroll.scrollLeft += speed(right); }
  if (vertical) { if (top > 0) scroll.scrollTop -= speed(top) / 2; else if (bottom > 0) scroll.scrollTop += speed(bottom) / 2; }
  return scroll.scrollLeft !== before[0] || scroll.scrollTop !== before[1];
}
