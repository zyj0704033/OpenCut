import type { VoiceEffectResource } from '../types.ts';

/** 变声效果元数据（B 区拥有本文件）。DSP 实现按相同 ID 登记在 engine/media。 */
export const audioResources: VoiceEffectResource[] = [
  { id: 'voice_robot', kind: 'voiceEffect', name: '机器人', description: '环形调制产生的机械金属嗓音', tags: ['机械', '科幻'], category: '变声',
    params: [{ key: 'intensity', label: '强度', type: 'number', min: 0, max: 1, step: 0.01, default: 0.7, display: 'percent' }] },
];
