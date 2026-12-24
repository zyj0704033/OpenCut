import type { AssetFiles } from '@/contracts';

const FULL_HASH_LIMIT = 32 * 1024 * 1024;
const SAMPLE = 1024 * 1024;

const hex = (buffer: ArrayBuffer) => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** 内容指纹：小文件取全文哈希，大文件取大小 + 均匀采样，避免导入数 GB 视频时长时间等待 */
async function fingerprint(file: Blob): Promise<string> {
  let data: Blob = file;
  if (file.size > FULL_HASH_LIMIT) {
    const parts: Blob[] = [];
    for (let i = 0; i < 16; i++) { const at = Math.floor(((file.size - SAMPLE) * i) / 15); parts.push(file.slice(at, at + SAMPLE)); }
    data = new Blob(parts);
  }
  const digest = hex(await crypto.subtle.digest('SHA-256', await data.arrayBuffer()));
  return `${digest.slice(0, 40)}-${file.size.toString(36)}`;
}

async function directory(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('assets', { create: true });
}

export class OpfsAssetFiles implements AssetFiles {
  private resolver: ((id: string) => Promise<Blob | null>) | null = null;
  private readonly open = new Map<string, Promise<File | null>>();
  private readonly listeners = new Set<(key: string) => void>();

  async put(file: Blob, onProgress?: (ratio: number) => void): Promise<string> {
    const key = await fingerprint(file);
    const dir = await directory();
    const existing = await dir.getFileHandle(key).then((h) => h.getFile()).catch(() => null);
    if (existing?.size !== file.size) {
      const handle = await dir.getFileHandle(key, { create: true });
      // createWritable 在 close 时才原子替换，中途失败不会留下半个文件
      const out = await handle.createWritable();
      try {
        let done = 0;
        for await (const chunk of file.stream()) { await out.write(chunk); done += chunk.length; onProgress?.(done / file.size); }
        await out.close();
      } catch (error) {
        await out.abort().catch(() => undefined);
        await dir.removeEntry(key).catch(() => undefined);
        throw error;
      }
    }
    this.open.delete(key);
    onProgress?.(1);
    for (const l of this.listeners) l(key);
    return key;
  }

  async get(asset: Parameters<AssetFiles['get']>[0]): Promise<Blob | null> {
    const { source } = asset;
    if (source.kind === 'resource') return (await this.resolver?.(source.resourceId)) ?? null;
    if (source.kind === 'url') return fetch(source.url).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
    let pending = this.open.get(source.key);
    if (!pending) {
      pending = directory().then((d) => d.getFileHandle(source.key)).then((h) => h.getFile()).then((f) => (f.size ? f : null)).catch(() => null);
      this.open.set(source.key, pending);
      // 丢失的文件不缓存，重新导入后可立即恢复
      void pending.then((f) => { if (!f) this.open.delete(source.key); });
    }
    return pending;
  }

  onAdded(listener: (key: string) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  setResourceResolver(resolve: (resourceId: string) => Promise<Blob | null>): void { this.resolver = resolve; }

  /** 删除不在 used 中、且不是刚写入的文件 */
  async prune(used: ReadonlySet<string>, graceMs = 10 * 60_000): Promise<number> {
    const dir = await directory();
    let freed = 0;
    for await (const [name, handle] of dir.entries()) {
      if (used.has(name) || handle.kind !== 'file') continue;
      const file = await (handle as FileSystemFileHandle).getFile();
      if (Date.now() - file.lastModified < graceMs) continue;
      freed += file.size;
      this.open.delete(name);
      await dir.removeEntry(name).catch(() => undefined);
    }
    return freed;
  }
}
