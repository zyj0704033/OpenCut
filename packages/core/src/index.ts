import { config } from 'zod';
import { zhCN } from 'zod/locales';

// 校验提示会出现在界面和 AI 的错误信息里，统一用中文
config(zhCN());

export * from './schema/index.ts';
export * from './easing.ts';
export * from './time.ts';
export * from './geometry.ts';
export * from './snapping.ts';
export * from './beats.ts';
export * from './properties.ts';
export * from './evaluate.ts';
export * from './motion.ts';
export * from './follow.ts';
export * from './masks.ts';
export * from './faces.ts';
export * from './scene.ts';
export * from './transcript.ts';
export * from './catalog/types.ts';
export * from './catalog/catalog.ts';
export * from './catalog/builtin/index.ts';
export * from './errors.ts';
export * from './factory.ts';
export * from './project-template.ts';
export * from './diff.ts';
export * from './execute.ts';
export * from './editor.ts';
export * from './migrate.ts';
export * from './summary.ts';
export * from './queries.ts';
export * from './tools.ts';
export { commandList, commandNames, getCommand, call, type CommandCall, type CommandInput, type CommandName, type CommandResult } from './commands/registry.ts';
export { ClipboardSchema, copyClips, type Clipboard } from './commands/clips.ts';
export { usesAsset } from './commands/project.ts';
export { captionDefaults, evenWords, applyRun, shiftRuns } from './commands/text.ts';
export { CLIP_LABELS, TRACK_LABELS, KIND_LABELS } from './commands/context.ts';
export { trimBounds, sourceDurationOf } from './trim-bounds.ts';
