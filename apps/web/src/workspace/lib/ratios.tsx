import { RATIO_VALUES, type Canvas } from '@opencut/core';
import { dispatch, editorStore } from '@/store';
import { toast } from '@/ui';
import { openCustomSize } from './custom-size.tsx';

export const RATIO_LABELS: Record<Canvas['ratio'], string> = {
  original: '跟随素材', '16:9': '16:9', '9:16': '9:16', '1:1': '1:1', '4:3': '4:3', '3:4': '3:4', '2.35:1': '2.35:1', '1.85:1': '1.85:1', '21:9': '21:9', '5.8inch': '5.8 寸', custom: '自定义',
};
export const RATIO_HINTS: Partial<Record<Canvas['ratio'], string>> = { '16:9': '横屏', '9:16': '竖屏', '1:1': '方形', '3:4': '图文', '2.35:1': '电影' };
export const RATIO_LIST = Object.keys(RATIO_LABELS) as Canvas['ratio'][];

/** 比例示意图标 */
export function RatioIcon({ ratio, size = 14 }: { ratio: Canvas['ratio']; size?: number }) {
  const v = RATIO_VALUES[ratio] ?? 1.2, w = v >= 1 ? size : size * v, h = v >= 1 ? size / v : size;
  return <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ flex: 'none' }}><rect x={(size - w) / 2 + 0.6} y={(size - h) / 2 + 0.6} width={Math.max(1, w - 1.2)} height={Math.max(1, h - 1.2)} rx={1.5} fill="none" stroke="currentColor" strokeWidth="1.2" strokeDasharray={RATIO_VALUES[ratio] ? undefined : '2 1.6'} /></svg>;
}
export async function applyRatio(ratio: Canvas['ratio']): Promise<void> {
  const { canvas } = editorStore.getState().draft;
  if (ratio !== 'custom') { dispatch('set_canvas', { ratio }); return; }
  const size = await openCustomSize({ width: canvas.width, height: canvas.height });
  if (size) { const r = dispatch('set_canvas', size); if (r.ok) toast.success(`画布已改为 ${r.result.width}×${r.result.height}`); }
}
