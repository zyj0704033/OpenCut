import { DraftLoadError, type Draft } from '@opencut/core';
import { importFiles } from '@/app/import.ts';
import { createProject, openProject, saveNow } from '@/app/projects.ts';
import { services } from '@/app/services.ts';
import { newProjectId } from '@/storage/projects.ts';
import { editor, editorStore } from '@/store';
import { confirmDialog, toast } from '@/ui';
import { downloadBlob } from './download.ts';
import { PROJECT_EXTENSION, packProject, relinkDraft, unpackProject } from './project-file.ts';

/** 导出工程文件，含全部素材，可在另一台电脑继续剪辑 */
export async function exportProjectFile(id = editorStore.getState().projectId): Promise<void> {
  if (!id) return;
  const { projects, files } = services();
  try {
    const current = id === editorStore.getState().projectId;
    if (current) await saveNow();
    const draft = current ? editor.draft : await projects.load(id);
    if (!draft) { toast.error('草稿不存在或已被删除'); return; }
    const cover = (await projects.list()).find((p) => p.id === id)?.cover ?? null;
    const { blob, missing } = await packProject(draft, cover, (key) => files.get({ source: { kind: 'file', key } }));
    downloadBlob(blob, `${draft.name}${PROJECT_EXTENSION}`);
    if (missing.length) toast.info(`已导出，但有 ${missing.length} 个素材文件丢失：${missing.slice(0, 3).join('、')}${missing.length > 3 ? '…' : ''}`);
    else toast.success('工程文件已导出');
  } catch (error) { toast.error(error instanceof DraftLoadError ? error.message : '导出工程文件失败'); }
}
/** 读取工程文件为新草稿，返回草稿 ID */
export async function importProjectFile(file: File, onProgress?: (ratio: number) => void): Promise<string | null> {
  const { projects, files } = services();
  try {
    const { draft, cover, files: packed } = await unpackProject(file), keys = new Map<string, string>(), total = [...packed.values()].reduce((n, b) => n + b.size, 0) || 1;
    let done = 0;
    for (const [key, blob] of packed) { keys.set(key, await files.put(blob, (r) => onProgress?.((done + blob.size * r) / total))); done += blob.size; }
    const next = relinkDraft(await localOnly(draft), newProjectId(), keys);
    await projects.save(next);
    if (cover) await projects.setCover(next.id, cover);
    return next.id;
  } catch (error) {
    toast.error(error instanceof DraftLoadError ? error.message : error instanceof DOMException && error.name === 'QuotaExceededError' ? '磁盘空间不足' : `无法读取「${file.name}」`);
    return null;
  }
}
/** 别人给的工程可能引用网络素材，打开即会访问那些网址、暴露你的行踪，因此先问过再保留 */
async function localOnly(draft: Draft): Promise<Draft> {
  const remote = Object.values(draft.assets).filter((a) => a.source.kind === 'url' && new URL(a.source.url, location.href).origin !== location.origin);
  if (!remote.length) return draft;
  const hosts = [...new Set(remote.map((a) => { const u = new URL((a.source as { url: string }).url, location.href); return u.host || u.protocol; }))];
  if (await confirmDialog({ title: '工程引用了网络素材', message: `「${draft.name}」中有 ${remote.length} 个素材在 ${hosts.slice(0, 3).join('、')}${hosts.length > 3 ? ' 等网站' : ''}，打开后会访问这些网址，对方能知道你打开了它。`, confirm: '允许访问' })) return draft;
  const drop = new Set(remote.map((a) => a.id));
  return { ...draft, assets: Object.fromEntries(Object.entries(draft.assets).map(([id, a]) => [id, drop.has(id) ? { ...a, source: { kind: 'file' as const, key: `blocked-${id}` } } : a])) };
}
export const isProjectFile = (f: File): boolean => f.name.endsWith(PROJECT_EXTENSION) || f.name.endsWith('.json');
/** 首页接收文件：工程文件导入为草稿；媒体文件新建草稿并导入 */
export async function openFiles(files: readonly File[], onProgress?: (ratio: number) => void): Promise<void> {
  const packages = files.filter(isProjectFile), media = files.filter((f) => !isProjectFile(f)), ids: string[] = [];
  // 从编辑器里打开另一个工程时，先存好当前草稿
  if (!(await saveNow())) return;
  for (const f of packages) { const id = await importProjectFile(f, onProgress); if (id) ids.push(id); }
  if (media.length) { if (await createProject()) await importFiles(media); return; }
  if (ids.length === 1) await openProject(ids[0]!);
  else if (ids.length) toast.success(`已导入 ${ids.length} 个草稿`);
}
