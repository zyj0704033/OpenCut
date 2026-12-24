export const clamp = (v: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, v));

/** 各面板的最小尺寸 */
export const LIMITS = { left: 280, right: 280, player: 320, timeline: 160, upper: 250 };
/** 各面板的实际尺寸：没调过的随窗口大小取合适的比例，调过的保留；窗口变小时一律收到放得下为止 */
export function layoutFor(window: { width: number; height: number }, chosen: { leftWidth: number | null; rightWidth: number | null; timelineHeight: number | null }): { left: number; right: number; timeline: number } {
  const { width, height } = window, room = width - 16 - LIMITS.player;
  let left = Math.round(chosen.leftWidth ?? clamp(width * 0.278, 330, 520)), right = Math.round(chosen.rightWidth ?? clamp(width * 0.236, 330, 420));
  left = clamp(left, LIMITS.left, room - LIMITS.right);
  right = clamp(right, LIMITS.right, room - left);
  return { left, right, timeline: clamp(Math.round(chosen.timelineHeight ?? clamp(height * 0.367, 250, 540)), LIMITS.timeline, height - 52 - LIMITS.upper) };
}
