import { catalog, createDraft, executeCommands } from '@opencut/core';
import { services } from '@/app/services.ts';
import type { BuiltinCase } from '../types.ts';
import type { Stored } from './material.ts';
import { tasks, type Task } from './tasks.ts';

export { promptIdeas } from './ideas.ts';

/** 素材随应用分发，按内容存入素材库，重复准备不会多存 */
const storeFile = async (path: string): Promise<[string, Stored[string]]> => {
  const r = await fetch(`${import.meta.env.BASE_URL}content/${path}`).catch(() => null);
  // 缺少文件时有的服务器会返回首页
  if (!r?.ok || r.headers.get('content-type')?.startsWith('text/html')) throw new Error('题目素材读取失败，请检查网络后重试');
  const blob = await r.blob();
  return [path, { key: await services().files.put(blob), size: blob.size }];
};
const build = ({ files, setup, ...task }: Task): BuiltinCase => ({
  ...task, builtin: true, checkable: Boolean(task.check), createdAtMs: 0,
  async prepare(id, name) {
    const r = executeCommands(createDraft({ id, name, createdAtMs: Date.now() }), setup(Object.fromEntries(await Promise.all(files.map(storeFile)))), catalog);
    if (!r.ok) throw new Error(`题目「${task.title}」无法生成：${r.error.message}`);
    return r.draft;
  },
});
export const builtinCases: BuiltinCase[] = tasks.map(build);
