import { useVideoConfig } from 'remotion';
import type { Rect } from './place.ts';

/**
 * 画布与尺度。所有尺寸都用 u（短边的 1%）写，换横竖屏、换分辨率都成立。
 * safe 已让开字幕；竖屏再让开平台右侧的按钮和底部的标题。
 */
export function useStage() {
  const { width: w, height: h } = useVideoConfig(), u = Math.min(w, h) / 100, portrait = h > w * 1.1, landscape = w > h * 1.1;
  const pad = portrait ? { l: 0.07, r: 0.13, t: 0.11, b: 0.25 } : { l: 0.06, r: 0.06, t: 0.08, b: 0.19 };
  return {
    w, h, u, portrait, landscape,
    safe: { x: w * pad.l, y: h * pad.t, w: w * (1 - pad.l - pad.r), h: h * (1 - pad.t - pad.b) } as Rect,
    /** 字号：相邻两级差一倍左右，一个画面最多用三级 */
    type: { hero: 17 * u, title: 8.6 * u, body: 4.6 * u, note: 3.1 * u },
    /** 细线。再细压缩后会断 */
    hair: Math.max(1.5, 0.26 * u),
  };
}
export type Stage = ReturnType<typeof useStage>;
