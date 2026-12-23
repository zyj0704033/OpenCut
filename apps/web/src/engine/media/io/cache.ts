import { openDiskSink, type Sink } from './sink.ts';

/** 可随时重新生成的中间结果（波形、代理视频），存于浏览器私有磁盘，按素材内容指纹命名 */

type Kind = 'wave' | 'proxy';
const FOLDER = 'media-cache';
const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(FOLDER, { create: true });
const fileName = (kind: Kind, key: string) => `${kind}-${key}`;

export const diskCache = {
  async get(kind: Kind, key: string): Promise<File | null> {
    try { const f = await (await (await folder()).getFileHandle(fileName(kind, key))).getFile(); return f.size ? f : null; } catch { return null; }
  },
  /** 写入失败（如空间不足）只是失去缓存，不影响功能 */
  async put(kind: Kind, key: string, data: Blob): Promise<boolean> {
    try {
      const out = await (await (await folder()).getFileHandle(fileName(kind, key), { create: true })).createWritable();
      try { await out.write(data); await out.close(); return true; } catch { await out.abort().catch(() => undefined); return false; }
    } catch { return false; }
  },
  /** 边生成边写入，close 之后才可见 */
  sink: (kind: Kind, key: string): Promise<Sink> => openDiskSink(FOLDER, fileName(kind, key)),
  /** 删除原素材已不存在的缓存 */
  async prune(): Promise<void> {
    try {
      const root = await navigator.storage.getDirectory(), assets = await root.getDirectoryHandle('assets', { create: true }), dir = await folder(), alive = new Set<string>();
      for await (const name of assets.keys()) alive.add(name);
      for await (const name of dir.keys()) if (!alive.has(name.slice(name.indexOf('-') + 1))) await dir.removeEntry(name).catch(() => undefined);
    } catch { /* 清理失败可下次再做 */ }
  },
};
