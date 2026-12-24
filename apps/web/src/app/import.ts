import { call, type RawCall, type RunResult } from '@opencut/core';
import { create } from 'zustand';
import { MediaError } from '@/contracts';
import { dispatchAll, editor } from '@/store';
import { toast } from '@/ui/toast.tsx';
import { services } from './services.ts';

export interface ImportTask { id: number; name: string; ratio: number }
/** 进行中的导入，素材面板据此显示进度 */
export const importStore = create<{ tasks: ImportTask[] }>(() => ({ tasks: [] }));
let nextTask = 1;

/** 导入本地文件到素材库并登记到草稿。返回素材 ID（顺序与文件一致，失败的跳过）。所有入口（选择文件、拖入、粘贴）共用。 */
export async function importFiles(files: readonly File[], options: { folder?: string; /** 登记素材的方式，缺省作为用户的一步操作 */ run?(calls: RawCall[], label: string): RunResult; /** 自行处理失败原因，不弹提示 */ onFailures?(reasons: string[]): void } = {}): Promise<string[]> {
  const projectId = editor.draft.id;
  const { media, files: store } = services();
  const calls: (RawCall | null)[] = [];
  const failures: string[] = [];
  // 逐个处理：大文件并行写盘反而更慢，也便于显示进度
  for (const file of files) {
    const id = nextTask++;
    const update = (ratio: number) => importStore.setState((s) => ({ tasks: s.tasks.map((t) => (t.id === id ? { ...t, ratio } : t)) }));
    importStore.setState((s) => ({ tasks: [...s.tasks, { id, name: file.name, ratio: 0 }] }));
    try {
      const { warning, ...info } = await media.probe(file, file.name);
      if (warning) toast.info(`${file.name}：${warning}`, { durationMs: 10_000 });
      const key = await store.put(file, update);
      calls.push(call('add_asset', { ...info, name: file.name, source: { kind: 'file', key }, folder: options.folder ?? '', addedAtMs: Date.now() }));
    } catch (error) {
      const full = error instanceof DOMException && error.name === 'QuotaExceededError';
      failures.push(`${file.name}：${error instanceof MediaError ? error.message : full ? '磁盘空间不足' : '导入失败'}`);
      if (!full && !(error instanceof MediaError)) console.error(error);
    } finally {
      importStore.setState((s) => ({ tasks: s.tasks.filter((t) => t.id !== id) }));
    }
  }
  if (failures.length && options.onFailures) options.onFailures(failures);
  else if (failures.length) toast.error(failures.length === 1 ? failures[0]! : `${failures.length} 个文件导入失败\n${failures.join('\n')}`);
  const valid = calls.filter((c) => c !== null);
  if (!valid.length || editor.draft.id !== projectId) return [];
  const label = valid.length > 1 ? `导入 ${valid.length} 个素材` : '导入素材', r = options.run?.(valid, label) ?? dispatchAll(valid, { label });
  return r.ok ? r.results.map((x) => (x as { assetId: string }).assetId) : [];
}

/** 打开系统文件选择框 */
export function pickFiles(options: { accept?: string; multiple?: boolean } = {}): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = options.multiple ?? true;
    input.accept = options.accept ?? 'video/*,image/*,audio/*,.cube,.ttf,.otf,.woff,.woff2,.mkv,.mov';
    input.addEventListener('change', () => resolve([...(input.files ?? [])]));
    input.addEventListener('cancel', () => resolve([]));
    input.click();
  });
}
