import { MAX_NAME, parseDraft, sequenceDuration, type Draft } from '@opencut/core';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { isArenaDraft } from '@/arena/types.ts';
import type { ProjectMeta, ProjectStore } from '@/contracts';
import { openDrafts } from '@/app/ownership.ts';
import type { OpfsAssetFiles } from './files.ts';

interface Schema extends DBSchema {
  drafts: { key: string; value: Draft };
  metas: { key: string; value: ProjectMeta };
}

export const newProjectId = (): string => `draft_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export class IdbProjectStore implements ProjectStore {
  private db: Promise<IDBPDatabase<Schema>> | null = null;
  private readonly files: OpfsAssetFiles;
  constructor(files: OpfsAssetFiles) { this.files = files; }

  private open() {
    this.db ??= openDB<Schema>('opencut', 1, { upgrade(db) { db.createObjectStore('drafts'); db.createObjectStore('metas'); } });
    return this.db;
  }
  /** 评测用的草稿存在同一处（素材回收因此照常计入），但不算用户的草稿 */
  async list(): Promise<ProjectMeta[]> {
    return (await (await this.open()).getAll('metas')).filter((m) => !isArenaDraft(m.id)).sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  }
  async ids(): Promise<string[]> { return (await this.open()).getAllKeys('metas'); }
  async load(id: string): Promise<Draft | null> {
    const raw = await (await this.open()).get('drafts', id);
    return raw ? parseDraft(raw) : null;
  }
  async save(draft: Draft): Promise<void> {
    const tx = (await this.open()).transaction(['drafts', 'metas'], 'readwrite');
    const old = await tx.objectStore('metas').get(draft.id);
    const meta: ProjectMeta = {
      id: draft.id, name: draft.name, createdAtMs: draft.createdAtMs, updatedAtMs: Date.now(), durationMs: sequenceDuration(draft),
      width: draft.canvas.width, height: draft.canvas.height, cover: old?.cover ?? null, ...(old?.coverAtMs === undefined ? {} : { coverAtMs: old.coverAtMs }),
    };
    await Promise.all([tx.objectStore('drafts').put(draft, draft.id), tx.objectStore('metas').put(meta, draft.id), tx.done]);
  }
  async setCover(id: string, cover: Blob): Promise<void> {
    const tx = (await this.open()).transaction('metas', 'readwrite');
    const meta = await tx.store.get(id);
    if (meta) await tx.store.put({ ...meta, cover, coverAtMs: meta.updatedAtMs }, id);
    await tx.done;
  }
  async rename(id: string, name: string): Promise<void> {
    const draft = await this.load(id);
    if (draft && name.trim()) await this.save({ ...draft, name: name.trim().slice(0, MAX_NAME) });
  }
  async duplicate(id: string): Promise<string> {
    const draft = await this.load(id);
    if (!draft) throw new Error('草稿不存在');
    const copy: Draft = { ...draft, id: newProjectId(), name: `${draft.name.slice(0, MAX_NAME - 3)} 副本`, createdAtMs: Date.now() };
    const meta = await (await this.open()).get('metas', id);
    await this.save(copy);
    if (meta?.cover) await this.setCover(copy.id, meta.cover);
    return copy.id;
  }
  async remove(id: string): Promise<void> {
    const tx = (await this.open()).transaction(['drafts', 'metas'], 'readwrite');
    await Promise.all([tx.objectStore('drafts').delete(id), tx.objectStore('metas').delete(id), tx.done]);
  }
  async collectGarbage(): Promise<number> {
    // 正在编辑的草稿可能靠撤销找回已移除的素材，等都关闭后再清理
    if ((await openDrafts()).size) return 0;
    const used = new Set<string>();
    for (const draft of await (await this.open()).getAll('drafts')) {
      for (const asset of Object.values(draft.assets ?? {})) if (asset.source.kind === 'file') used.add(asset.source.key);
    }
    return this.files.prune(used);
  }
  async usage(): Promise<{ usedBytes: number; quotaBytes: number }> {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    return { usedBytes: usage, quotaBytes: quota };
  }
}
