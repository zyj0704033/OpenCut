export interface Anchor { left: number; top: number; right: number; bottom: number }
export type Placement = 'bottom-start' | 'bottom-end' | 'bottom' | 'top' | 'right-start' | 'left-start';

/** 浮层位置：放不下时翻到另一侧，并保证完整留在窗口内 */
export function placeNear(anchor: Anchor, size: { width: number; height: number }, placement: Placement, gap = 6): { left: number; top: number } {
  const W = window.innerWidth, H = window.innerHeight, pad = 8;
  let left: number, top: number;
  if (placement.startsWith('right') || placement.startsWith('left')) {
    const after = anchor.right + gap, before = anchor.left - gap - size.width;
    left = placement.startsWith('right') ? (after + size.width <= W - pad ? after : before) : before >= pad ? before : after;
    top = anchor.top;
  } else {
    const below = anchor.bottom + gap, above = anchor.top - gap - size.height;
    top = placement === 'top' ? (above >= pad ? above : below) : below + size.height <= H - pad || above < pad ? below : above;
    left = placement.endsWith('end') ? anchor.right - size.width : placement.endsWith('start') ? anchor.left : (anchor.left + anchor.right - size.width) / 2;
  }
  return { left: Math.max(pad, Math.min(left, W - size.width - pad)), top: Math.max(pad, Math.min(top, H - size.height - pad)) };
}
export const pointAnchor = (x: number, y: number): Anchor => ({ left: x, right: x, top: y, bottom: y });
