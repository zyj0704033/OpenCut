import { barTemplates } from './bars.ts';
import type { TemplateDef } from './kit.ts';
import { sceneTemplates } from './scenes.ts';
import { titleTemplates } from './titles.ts';

export const templates: Record<string, TemplateDef> = Object.fromEntries(
  Object.entries({ ...titleTemplates, ...barTemplates, ...sceneTemplates }).map(([id, def]) => [`template_${id}`, def]),
);
