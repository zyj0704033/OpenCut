import { ResourceCatalog } from '../catalog.ts';
import type { Resource } from '../types.ts';
import { audioResources } from './audio.ts';
import { contentResources } from './content/index.ts';
import { renderResources } from './render/index.ts';
import { speedResources } from './speed.ts';

export const builtinResources: readonly Resource[] = [...renderResources, ...audioResources, ...contentResources, ...speedResources];
export const createCatalog = (): ResourceCatalog => new ResourceCatalog(builtinResources);
/** 默认目录单例，界面、命令层与 AI 共用 */
export const catalog: ResourceCatalog = createCatalog();
