import type { EffectResource, ParamDef } from '../../types.ts';

const intensity = (value = 0.5): ParamDef => ({ key: 'intensity', label: '强度', type: 'number', min: 0, max: 1, step: 0.01, default: value, display: 'percent' });
const speed = (value = 0.5): ParamDef => ({ key: 'speed', label: '速度', type: 'number', min: 0, max: 1, step: 0.01, default: value, display: 'percent' });

export const effectResources: EffectResource[] = [
  { id: 'effect_blur', kind: 'effect', name: '模糊', category: '基础', description: '整体高斯模糊', tags: ['虚化', '柔焦'], params: [intensity(0.4)] },
  { id: 'effect_rgb_split', kind: 'effect', name: '色差故障', category: '动感', description: '红蓝通道抖动错位，产生故障感', tags: ['故障', 'glitch', '抖动'], params: [intensity(), speed()] },
];
