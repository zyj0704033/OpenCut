import type { TransitionResource } from '../../types.ts';

export const transitionResources: TransitionResource[] = [
  { id: 'transition_dissolve', kind: 'transition', name: '叠化', category: '基础转场', description: '前后画面交叉淡化', tags: ['淡入淡出', '柔和', '过渡'], defaultDurationMs: 600 },
  { id: 'transition_push', kind: 'transition', name: '推近滑动', category: '运镜转场', description: '后一画面从一侧推入，把前一画面推走', tags: ['滑动', '推入', '方向'], defaultDurationMs: 600,
    params: [{ key: 'direction', label: '方向', type: 'select', default: 'left', options: [{ value: 'left', label: '向左' }, { value: 'right', label: '向右' }, { value: 'up', label: '向上' }, { value: 'down', label: '向下' }] }] },
];
