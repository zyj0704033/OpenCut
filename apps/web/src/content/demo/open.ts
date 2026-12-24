import { openProject } from '@/app/projects.ts';
import { services } from '@/app/services.ts';
import { DEMO_ID, buildDemo, demoCoverMs, demoFiles } from './build.ts';

const url = (file: string) => `${import.meta.env.BASE_URL}content/demo/${file}`;
export const demoPoster = url('poster.jpg');

/** 打开示例工程：已有则直接打开，否则下载画面存入本机素材库并生成草稿。生成后与普通草稿没有区别 */
export async function openDemo(onProgress: (ratio: number) => void): Promise<boolean> {
  const { projects, files } = services();
  const fresh = !(await projects.load(DEMO_ID).catch(() => null));
  if (fresh) {
    const keys: Record<string, string> = {}, sizes: Record<string, number> = {};
    let done = 0;
    await Promise.all(demoFiles.map(async (file) => {
      const response = await fetch(url(file));
      if (!response.ok) throw new Error(`示例素材 ${file} 下载失败`);
      const blob = await response.blob();
      keys[file] = await files.put(blob); sizes[file] = blob.size;
      onProgress(++done / demoFiles.length);
    }));
    await projects.save(buildDemo(keys, sizes, Date.now()));
    const cover = await fetch(demoPoster).then((r) => (r.ok ? r.blob() : null)).catch(() => null);
    if (cover) await projects.setCover(DEMO_ID, cover);
  }
  return openProject(DEMO_ID, fresh ? demoCoverMs : 0);
}
