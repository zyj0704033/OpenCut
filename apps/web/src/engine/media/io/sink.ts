import { MediaError } from '@/contracts';

/** 导出目标：顺序写入为主，允许回头改写文件头 */
export interface Sink {
  /** 追加数据。返回的 Promise 用于限速：等它完成再继续产出 */
  append(data: Uint8Array<ArrayBuffer>): Promise<void>;
  readonly position: number;
  /** 写入前确认放得下这么多字节 */
  fits(bytes: number): Promise<boolean>;
  /** 改写已写过的位置 */
  patch(position: number, data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(mimeType: string): Promise<Blob>;
  abort(): Promise<void>;
}

const FOLDER = 'exports', FLUSH = 4 << 20;
const quota = (e: unknown): never => { throw e instanceof DOMException && e.name === 'QuotaExceededError' ? new MediaError('磁盘空间不足，无法保存导出文件') : e; };
const open = async (name: string) => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });

/** 写入浏览器私有磁盘，长视频不占内存。成片以文件句柄形式返回，由调用方下载。 */
export async function openDiskSink(folder = FOLDER, name: string = crypto.randomUUID()): Promise<Sink> {
  const dir = await open(folder), handle = await dir.getFileHandle(name, { create: true });
  const out = await handle.createWritable();
  let position = 0, flushed = 0, pending: Uint8Array<ArrayBuffer>[] = [], size = 0;
  let queue: Promise<void> = Promise.resolve();
  const write = (at: number, data: Blob | Uint8Array<ArrayBuffer>) => { queue = queue.then(() => out.write({ type: 'write', position: at, data })); return queue; };
  const flush = () => { if (!size) return queue; const at = flushed, data = new Blob(pending); flushed += size; pending = []; size = 0; return write(at, data); };
  return {
    get position() { return position; },
    // 浏览器报告的可用空间只是估计，试着占位才准确
    fits: (bytes) => out.truncate(Math.ceil(bytes)).then(() => out.truncate(0)).then(() => true, (e: unknown) => !(e instanceof DOMException && e.name === 'QuotaExceededError')),
    append(data) { pending.push(data); size += data.length; position += data.length; return (size >= FLUSH ? flush() : Promise.resolve()).catch(quota); },
    async patch(at, data) { await flush().catch(quota); await write(at, data).catch(quota); },
    async close(mimeType) {
      await flush().catch(quota);
      await out.close().catch(quota);
      return (await handle.getFile()).slice(0, undefined, mimeType);
    },
    async abort() { await queue.catch(() => undefined); await out.abort().catch(() => undefined); await dir.removeEntry(name).catch(() => undefined); },
  };
}
/** 内存版本，用于单元测试与无法写盘时 */
export function openMemorySink(): Sink {
  let data = new Uint8Array(1 << 16), position = 0;
  const reserve = (n: number) => { if (n > data.length) { const next = new Uint8Array(Math.max(n, data.length * 2)); next.set(data); data = next; } };
  return {
    get position() { return position; },
    fits: async () => true,
    async append(chunk) { reserve(position + chunk.length); data.set(chunk, position); position += chunk.length; },
    async patch(at, chunk) { data.set(chunk, at); },
    close: async (mimeType) => new Blob([data.subarray(0, position)], { type: mimeType }),
    abort: async () => { data = new Uint8Array(0); },
  };
}
/** 清理以前的导出文件，保留最近 keep 个（可能仍在下载或被界面引用） */
export async function pruneExports(keep: number, olderThanMs = 0): Promise<void> {
  try {
    const dir = await open(FOLDER), files: { name: string; modified: number }[] = [];
    for await (const [name, handle] of dir.entries()) if (handle.kind === 'file') {
      const f = await (handle as FileSystemFileHandle).getFile();
      // 中断的导出只留下空文件，直接清掉
      if (f.size) files.push({ name, modified: f.lastModified }); else await dir.removeEntry(name).catch(() => undefined);
    }
    files.sort((a, b) => b.modified - a.modified);
    // 正在写入的文件受浏览器锁保护，删除会失败并被忽略
    for (const f of files.slice(keep)) if (Date.now() - f.modified >= olderThanMs) await dir.removeEntry(f.name).catch(() => undefined);
  } catch { /* 不支持 OPFS 时没有可清理的 */ }
}
