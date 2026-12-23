import { DraftLoadError, parseDraft, serializeDraft, type Draft } from '@opencut/core';

/**
 * 工程文件（.opencut）：标准 tar 包，内含 draft.json、可选 cover.jpg 和 assets/<指纹>。
 * tar 不需要校验内容，Blob 拼接即可生成，数 GB 素材也不占内存；用任何解压工具都能取出素材。
 */
const BLOCK = 512;
export const PROJECT_EXTENSION = '.opencut';
export interface PackEntry { name: string; blob: Blob }

function header(name: string, size: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(BLOCK), text = new TextEncoder();
  const put = (at: number, value: string) => out.set(text.encode(value), at);
  put(0, name); put(100, '0000644\0'); put(108, '0000000\0'); put(116, '0000000\0');
  if (size < 8 ** 11) put(124, `${size.toString(8).padStart(11, '0')}\0`);
  else {
    // 超过 8GB 用 GNU 的二进制写法
    let rest = size;
    for (let i = 135; i > 124; i--) { out[i] = rest % 256; rest = Math.floor(rest / 256); }
    out[124] = 0x80;
  }
  put(136, `${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`);
  put(148, '        '); put(156, '0'); put(257, 'ustar\0'); put(263, '00');
  put(148, `${out.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0')}\0 `);
  return out;
}
export function packTar(entries: readonly PackEntry[]): Blob {
  const parts: BlobPart[] = [];
  for (const { name, blob } of entries) parts.push(header(name, blob.size), blob, new Uint8Array((BLOCK - (blob.size % BLOCK)) % BLOCK));
  parts.push(new Uint8Array(BLOCK * 2));
  return new Blob(parts, { type: 'application/x-tar' });
}
export async function unpackTar(file: Blob): Promise<Map<string, Blob>> {
  const out = new Map<string, Blob>(), text = new TextDecoder();
  let at = 0;
  while (at + BLOCK <= file.size) {
    const h = new Uint8Array(await file.slice(at, at + BLOCK).arrayBuffer());
    if (h.every((b) => b === 0)) break;
    const field = (from: number, length: number) => text.decode(h.subarray(from, from + length)).replace(/\0.*$/s, '').trim();
    const checksum = parseInt(field(148, 8), 8), actual = h.reduce((sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b), 0);
    if (checksum !== actual) throw new DraftLoadError('invalid', '工程文件已损坏');
    const size = h[124]! & 0x80 ? h.subarray(125, 136).reduce((n, b) => n * 256 + b, 0) : parseInt(field(124, 12) || '0', 8);
    at += BLOCK;
    if (at + size > file.size) throw new DraftLoadError('invalid', '工程文件不完整，可能没有下载完');
    if (h[156] === 0x30 || h[156] === 0) out.set(field(0, 100), file.slice(at, at + size));
    at += Math.ceil(size / BLOCK) * BLOCK;
  }
  return out;
}

export interface ProjectPackage { draft: Draft; cover: Blob | null; /** 原指纹 → 文件 */ files: Map<string, Blob> }
/** files 返回 null 的素材（丢失）记入 missing，不阻止打包 */
export async function packProject(draft: Draft, cover: Blob | null, getFile: (key: string) => Promise<Blob | null>): Promise<{ blob: Blob; missing: string[] }> {
  const entries: PackEntry[] = [{ name: 'draft.json', blob: new Blob([serializeDraft(draft, true)], { type: 'application/json' }) }];
  if (cover) entries.push({ name: 'cover.jpg', blob: cover });
  const missing: string[] = [], seen = new Set<string>();
  for (const asset of Object.values(draft.assets)) {
    if (asset.source.kind !== 'file' || seen.has(asset.source.key)) continue;
    seen.add(asset.source.key);
    const file = await getFile(asset.source.key);
    if (file) entries.push({ name: `assets/${asset.source.key}`, blob: file }); else missing.push(asset.name);
  }
  return { blob: packTar(entries), missing };
}
/** 读取工程文件；也接受只含草稿的 JSON */
export async function unpackProject(file: Blob): Promise<ProjectPackage> {
  const head = (await file.slice(0, 64).text()).replace(/^\uFEFF/, '').trimStart();
  if (head.startsWith('{')) return { draft: parseDraft(await file.text()), cover: null, files: new Map() };
  const entries = await unpackTar(file);
  const json = entries.get('draft.json');
  if (!json) throw new DraftLoadError('invalid', '这不是 OpenCut 工程文件');
  const files = new Map([...entries].filter(([name]) => name.startsWith('assets/')).map(([name, blob]) => [name.slice(7), blob]));
  return { draft: parseDraft(await json.text()), cover: entries.get('cover.jpg') ?? null, files };
}
/** 素材重新存入本机后可能得到新的 key，统一改写 */
export function relinkDraft(draft: Draft, id: string, keys: ReadonlyMap<string, string>): Draft {
  const assets = Object.fromEntries(Object.entries(draft.assets).map(([k, a]) => [k, a.source.kind === 'file' && keys.has(a.source.key) ? { ...a, source: { kind: 'file' as const, key: keys.get(a.source.key)! } } : a]));
  return { ...draft, id, assets };
}
