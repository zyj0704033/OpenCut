import type { AnimationResource } from '../../types.ts';

/** 画面片段与贴纸的动画。文字动画在 content/ 中登记。 */
export const animationResources: AnimationResource[] = [
  { id: 'anim_fade_in', kind: 'animation', slot: 'in', target: 'picture', name: '渐显', category: '入场', description: '由透明渐变为可见', tags: ['淡入', '柔和'], defaultDurationMs: 500 },
  { id: 'anim_zoom_in', kind: 'animation', slot: 'in', target: 'picture', name: '放大', category: '入场', description: '由小放大进入', tags: ['缩放', '弹出'], defaultDurationMs: 500 },
  { id: 'anim_fade_out', kind: 'animation', slot: 'out', target: 'picture', name: '渐隐', category: '出场', description: '由可见渐变为透明', tags: ['淡出', '柔和'], defaultDurationMs: 500 },
  { id: 'anim_breathe', kind: 'animation', slot: 'loop', target: 'picture', name: '呼吸', category: '组合', description: '画面缓慢放大再还原', tags: ['缩放', '循环'], defaultDurationMs: 2000 },
];
