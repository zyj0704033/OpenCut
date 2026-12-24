import { catalog, type ProjectTemplateResource } from '@opencut/core';

export type ProjectTemplate = ProjectTemplateResource;
/** 模板内容在 core 的 catalog/builtin/content/project-templates.ts，界面、AI 与命令行共用 */
export const projectTemplates: readonly ProjectTemplate[] = catalog.list('projectTemplate');
