import { catalog, projectTemplateBeat, projectTemplateCalls, projectTemplateDuration, projectTemplateSize, type Asset, type Draft, type RawCall } from '@opencut/core';
import type { ProjectTemplate } from './templates.ts';

export const templateSize = projectTemplateSize;
/** 每拍毫秒 */
export const beatMs = (t: ProjectTemplate): number => projectTemplateBeat(t, catalog);
export const templateDurationMs = (t: ProjectTemplate): number => projectTemplateDuration(t, catalog);
/** 展开为命令。界面需要先补占位图，因此直接用它；AI 与脚本用 apply_project_template 命令 */
export const buildProjectCalls = (t: ProjectTemplate, draft: Draft, media: readonly Pick<Asset, 'id' | 'type' | 'width' | 'height' | 'durationMs'>[]): RawCall[] => projectTemplateCalls(t, draft, media, catalog);
