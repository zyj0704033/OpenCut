import type { Asset, Draft } from '@opencut/core';

/** 素材文件（OPFS）。key 由内容指纹得出，同一文件只存一份，多个草稿共享。 */
export interface AssetFiles {
  /** 存入文件，返回 key */
  put(file: Blob, onProgress?: (ratio: number) => void): Promise<string>;
  /** 取素材的文件内容，覆盖 file / resource / url 三种来源；丢失返回 null */
  get(asset: Pick<Asset, 'source'>): Promise<Blob | null>;
  /** 有文件写入时通知其 key；丢失的素材重新导入或链接后，各处据此恢复显示 */
  onAdded?(listener: (key: string) => void): () => void;
  /** 内置资源（音乐、音效）的文件由 E 提供 */
  setResourceResolver(resolve: (resourceId: string) => Promise<Blob | null>): void;
}
export interface ProjectMeta {
  id: string; name: string; createdAtMs: number; updatedAtMs: number; durationMs: number; width: number; height: number;
  /** 草稿封面缩略图 */
  cover: Blob | null;
  /** 封面对应的 updatedAtMs；不同则说明封面已过时 */
  coverAtMs?: number;
}
export interface ProjectStore {
  list(): Promise<ProjectMeta[]>;
  /** 全部草稿的编号，包括 list 不列出的评测草稿 */
  ids(): Promise<string[]>;
  /** 读取并升级草稿；不存在返回 null，损坏时抛 DraftLoadError */
  load(id: string): Promise<Draft | null>;
  save(draft: Draft): Promise<void>;
  setCover(id: string, cover: Blob): Promise<void>;
  rename(id: string, name: string): Promise<void>;
  /** 复制草稿，返回新 ID */
  duplicate(id: string): Promise<string>;
  remove(id: string): Promise<void>;
  /** 清理没有任何草稿引用的素材文件，返回释放的字节数 */
  collectGarbage(): Promise<number>;
  /** 已用与可用空间 */
  usage(): Promise<{ usedBytes: number; quotaBytes: number }>;
}
