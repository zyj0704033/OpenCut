import type { RawCall } from '@opencut/core';
import demo from '../../content/demo/media.json' with { type: 'json' };
import source from './talks.json' with { type: 'json' };

/** 题目用到的素材。不依赖浏览器，命令行的批量评测也用它 */
export interface TalkLine { text: string; /** false 为该剪掉的话 */ keep: boolean; startMs: number; endMs: number; words: { text: string; startMs: number; endMs: number }[] }
export interface Talk { id: string; name: string; title: string; durationMs: number; lines: TalkLine[] }
/** 由 scripts/arena 生成的两段口播：画面上写着正在说的话和第几句，配音为本机合成，文稿时间取自真实声音 */
export const headphone: Talk = source[0]!, latte: Talk = source[1]!;

/** 已存入素材库的文件，键为 content 下的路径 */
export type Stored = Readonly<Record<string, { key: string; size: number }>>;
export const talkFile = (t: Talk) => `arena/${t.id}.mp4`, sceneFile = (id: string) => `demo/${id}.mp4`;
export const voiceFiles = demo.voices.map((v) => `demo/${v.id}.opus`);

const asset = (files: Stored, path: string, params: object): RawCall => ({ name: 'add_asset', params: { ...params, source: { kind: 'file', key: files[path]?.key ?? path }, sizeBytes: files[path]?.size ?? 0 } });
export const talkAsset = (files: Stored, t: Talk): RawCall => asset(files, talkFile(t), {
  type: 'video', name: t.name, mimeType: 'video/mp4', codec: 'avc1.64001f', durationMs: t.durationMs, width: 1280, height: 720, fps: 30, hasAudio: true,
  analysis: { description: `${t.title}口播`, language: 'zh', transcript: t.lines.map(({ keep: _, ...l }) => l) },
});
export function sceneAsset(files: Stored, id: string): RawCall {
  const c = demo.clips.find((x) => x.id === id)!;
  return asset(files, sceneFile(id), { type: 'video', name: c.name, mimeType: 'video/mp4', codec: 'avc1.64001f', durationMs: c.durationMs, width: 1280, height: 720, fps: 30, analysis: { description: c.description, tags: c.tags } });
}
export const voiceAssets = (files: Stored): RawCall[] => demo.voices.map((v, i) => asset(files, voiceFiles[i]!, { type: 'audio', name: `旁白 ${v.text}`, mimeType: 'audio/ogg', codec: 'opus', durationMs: v.durationMs, hasAudio: true, folder: '旁白', analysis: { language: 'zh', transcript: [{ startMs: 0, endMs: v.durationMs, text: v.text, words: v.words }] } }));
