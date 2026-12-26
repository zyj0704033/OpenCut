import { catalog, getBatchTool, getToolDefinitions, runQuery, summarizeDraft, type RawCall } from '@opencut/core';
import { liveStore } from '@/ai/live/store.ts';
import { addGraphic } from '@/graphics/place.ts';
import { dispatchAll, editor, editorStore, playbackStore, uiStore } from '@/store';
import { appStore } from './app-store.ts';
import { captureFrame } from './capture.ts';
import { importFiles } from './import.ts';
import { insertItems } from './insert.ts';
import { closeProject, createProject, openArena, openProject, saveNow } from './projects.ts';
import { allActions, runAction } from './registry.ts';
import { services } from './services.ts';

/** 自动化接口：控制台、浏览器自动化和外部智能体都可用 window.opencut 驱动整个应用，与界面走同一条命令通道。 */
export const automation = {
  /** 原子执行命令；默认标记为 AI 来源 */
  run: (commands: RawCall[], options: { label?: string; dryRun?: boolean; origin?: 'user' | 'ai' } = {}) => {
    const r = options.dryRun ? editor.run(commands, { dryRun: true }) : dispatchAll(commands, { origin: 'ai', silent: true, ...options });
    return r.ok ? { ok: true as const, results: r.results, changes: r.changes } : r;
  },
  query: (name: string, params: unknown = {}) => {
    const r = runQuery(editor.draft, name, params, catalog);
    return r.ok ? r : { ok: false as const, error: r.error.toJSON() };
  },
  tools: () => [...getToolDefinitions(), getBatchTool()],
  draft: () => editor.draft,
  summary: () => summarizeDraft(editor.draft, { catalog }),
  /** 渲染某一刻画面，返回图片 */
  capture: (timeMs: number, height = 360) => captureFrame(editor.draft, { timeMs, height, sequenceId: editorStore.getState().sequenceId }),
  importFiles, insertItems, addGraphic, createProject, openProject, closeProject, openArena, saveNow, runAction, actions: () => allActions().map(({ id, title, keys }) => ({ id, title, keys })),
  services, editor, stores: { app: appStore, editor: editorStore, playback: playbackStore, ui: uiStore, live: liveStore },
};
export type Automation = typeof automation;
declare global { interface Window { opencut: Automation } }
