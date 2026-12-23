import type { SpeedCurveResource } from '../types.ts';

const curve = (id: string, name: string, description: string, tags: string[], pairs: [number, number][]): SpeedCurveResource => ({
  id: `speed_${id}`, kind: 'speedCurve', name, description, tags, category: '曲线变速', points: pairs.map(([x, rate]) => ({ x, rate })),
});

/** 曲线变速预设：x 为素材位置 0..1，rate 为该处倍速。 */
export const speedResources: SpeedCurveResource[] = [
  curve('montage', '蒙太奇', '快慢交替，先冲后停再冲，适合多动作混剪', ['快慢', '节奏', '混剪'], [[0, 1], [0.12, 5], [0.38, 5], [0.5, 0.5], [0.78, 0.5], [0.9, 3], [1, 1]]),
  curve('hero', '英雄时刻', '快速进入后在中段放慢突出主体，再快速离开', ['慢动作', '高光', '人物'], [[0, 5], [0.28, 5], [0.42, 0.5], [0.68, 0.5], [0.82, 5], [1, 5]]),
  curve('bullet', '子弹时间', '高速运动中突然进入极慢，再恢复高速', ['慢动作', '定格', '动作'], [[0, 5], [0.38, 5], [0.46, 0.2], [0.6, 0.2], [0.68, 5], [1, 5]]),
  curve('jump', '跳接', '前后平稳，中间一瞬间加速跳过', ['跳切', '加速'], [[0, 0.6], [0.4, 0.6], [0.5, 6], [0.6, 0.6], [1, 0.6]]),
  curve('flash_in', '闪进', '开头极快，随后减到常速', ['开场', '加速'], [[0, 6], [0.4, 6], [0.6, 1], [1, 1]]),
  curve('flash_out', '闪出', '常速播放，结尾急速冲出', ['结尾', '加速'], [[0, 1], [0.4, 1], [0.6, 6], [1, 6]]),
  curve('ease', '渐入慢动作', '由常速平滑过渡到慢动作', ['慢动作', '平滑'], [[0, 1.5], [0.35, 1], [0.65, 0.4], [1, 0.4]]),
];
