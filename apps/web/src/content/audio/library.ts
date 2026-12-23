import { catalog, type AudioResource } from '@opencut/core';
import { Lru } from '../cache.ts';
import peaks from './peaks.json';

export const audioUrl = (id: string): string => `${import.meta.env.BASE_URL}content/audio/${id}.opus`;
export const audioOf = (id: string): AudioResource | undefined => { const r = catalog.get(id); return r?.kind === 'music' || r?.kind === 'sfx' ? r : undefined; };

const files = new Lru<Promise<Blob | null>>(40);
/** 内置音乐、音效的文件，用到才下载 */
export function audioFile(id: string): Promise<Blob | null> {
  if (!audioOf(id)) return Promise.resolve(null);
  let pending = files.get(id);
  if (!pending) {
    pending = fetch(audioUrl(id)).then(async (r) => (r.ok ? new Blob([await r.arrayBuffer()], { type: 'audio/ogg' }) : null)).catch(() => null);
    files.set(id, pending);
    // 失败不缓存，恢复联网后可重试
    void pending.then((b) => { if (!b) files.delete(id); });
  }
  return pending;
}
/** 波形缩略：每个字符 0-9a-z 表示一段的响度 */
export const audioPeaks = (id: string): number[] => [...((peaks as Record<string, string>)[id] ?? '')].map((c) => (parseInt(c, 36) / 35) ** 2.4);
