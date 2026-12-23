import type { Resource } from '../../types.ts';
import { animationResources } from './animations.ts';
import { effectResources } from './effects.ts';
import { filterResources } from './filters.ts';
import { maskResources } from './masks.ts';
import { transitionResources } from './transitions.ts';

/** 渲染类资源元数据（A 区拥有本文件夹）。着色器实现按相同 ID 登记在 apps/web/src/engine/render。 */
export const renderResources: Resource[] = [
  ...filterResources, ...effectResources, ...transitionResources, ...animationResources, ...maskResources,
];
