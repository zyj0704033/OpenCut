import type { Draft } from '@opencut/core';
import { openProject } from '@/app/projects.ts';
import { services } from '@/app/services.ts';
import { GRAPHIC_DEMO_ID, buildGraphicDemo, graphicDemoCoverMs, graphicDemoFiles } from '../graphic-demo/build.ts';
import { DEMO_ID, buildDemo, demoCoverMs, demoFiles } from './build.ts';

const url = (path: string) => `${import.meta.env.BASE_URL}content/${path}`;
export const demoPoster = url('demo/poster.jpg'), graphicDemoPoster = url('graphic-demo/poster.jpg');

interface Sample { id: string; files: readonly string[]; path(file: string): string; build(keys: Record<string, string>, sizes: Record<string, number>, createdAtMs: number): Draft; poster: string; coverMs: number }
/** 打开示例工程：已有则直接打开，否则下载画面存入本机素材库并生成草稿。生成后与普通草稿没有区别 */
async function openSample({ id, files: names, path, build, poster, coverMs }: Sample, onProgress: (ratio: number) => void): Promise<boolean> {
  const { projects, files } = services();
  const fresh = !(await projects.load(id).catch(() => null));
  if (fresh) {
    const keys: Record<string, string> = {}, sizes: Record<string, number> = {};
    let done = 0;
    await Promise.all(names.map(async (file) => {
      const response = await fetch(url(path(file)));
      if (!response.ok) throw new Error(`示例素材 ${file} 下载失败`);
      const blob = await response.blob();
      keys[file] = await files.put(blob); sizes[file] = blob.size;
      onProgress(++done / names.length);
    }));
    await projects.save(build(keys, sizes, Date.now()));
    const cover = await fetch(poster).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
    if (cover) await projects.setCover(id, cover);
  }
  return openProject(id, fresh ? coverMs : 0);
}
export const openDemo = (onProgress: (ratio: number) => void): Promise<boolean> => openSample({ id: DEMO_ID, files: demoFiles, path: (f) => `demo/${f}`, build: buildDemo, poster: demoPoster, coverMs: demoCoverMs }, onProgress);
/** 极光画面与「一日」共用一份 */
export const openGraphicDemo = (onProgress: (ratio: number) => void): Promise<boolean> => openSample({ id: GRAPHIC_DEMO_ID, files: graphicDemoFiles, path: (f) => (f === 'aurora.mp4' ? `demo/${f}` : `graphic-demo/${f}`), build: buildGraphicDemo, poster: graphicDemoPoster, coverMs: graphicDemoCoverMs }, onProgress);
