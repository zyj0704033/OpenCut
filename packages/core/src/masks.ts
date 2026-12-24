import { isPictureClip, type Clip, type Mask, type MaskMode } from './schema/index.ts';

/** 两个覆盖率（0..1）按方式合并。用乘积而非最大最小值，羽化边缘相交处才平滑 */
export function mixMask(below: number, own: number, mode: MaskMode): number {
  switch (mode) {
    case 'add': return below + own - below * own;
    case 'subtract': return below * (1 - own);
    case 'intersect': return below * own;
    case 'exclude': return below + own - 2 * below * own;
  }
}
/** 合并前的底：第一个蒙版为相加或排除时从空白开始，为相减或相交时从整幅画面开始 */
export const maskBase = (masks: readonly Pick<Mask, 'mode'>[]): number => (masks[0]?.mode === 'subtract' || masks[0]?.mode === 'intersect' ? 1 : 0);

/**
 * 多个蒙版合并后的不透明度，是渲染的计算标准。alphaOf 给出单个蒙版在该点的覆盖率（已含羽化和反转）。
 * 停用的蒙版不参与；没有蒙版时为 1。强度 opacity 对相交表示「向不裁切过渡」，对其余方式表示覆盖率打折。
 */
export function combineMasks(masks: readonly Mask[], alphaOf: (mask: Mask) => number): number {
  const used = activeMasks(masks);
  if (!used.length) return 1;
  return used.reduce((below, m) => {
    const own = alphaOf(m);
    return mixMask(below, m.mode === 'intersect' ? 1 - m.opacity * (1 - own) : own * m.opacity, m.mode);
  }, maskBase(used));
}
/** 参与合并的蒙版 */
export const activeMasks = (masks: readonly Mask[]): Mask[] => masks.filter((m) => m.enabled);
export const hasMask = (clip: Clip): boolean => isPictureClip(clip) && clip.masks.length > 0;
