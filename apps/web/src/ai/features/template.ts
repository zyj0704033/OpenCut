import type { Asset } from '@opencut/core';
import { templateCalls } from '@/content/projects/apply.ts';
import { projectTemplates } from '@/content/projects/templates.ts';
import { Notice, type FeatureContext, type FeatureResult } from './common.ts';

export const templateList = projectTemplates.map((t) => `${t.id}（${t.name}，${t.ratio}，${t.slots.length} 个镜头：${t.description}）`).join('；');

export async function applyTemplate(ctx: FeatureContext, p: { templateId: string; assetIds?: string[] | undefined }): Promise<FeatureResult> {
  const t = projectTemplates.find((x) => x.id === p.templateId);
  if (!t) throw new Notice(`没有模板 ${p.templateId}，可用：${projectTemplates.map((x) => x.id).join('、')}`);
  if (ctx.sequenceId !== 'root') throw new Notice('模板只能用在主时间线上，请先退出复合片段');
  const usable = (a: Asset | undefined): a is Asset => a?.type === 'video' || a?.type === 'image';
  const chosen = p.assetIds?.map((id) => { const a = ctx.draft.assets[id]; if (!usable(a)) throw new Notice(`${id} 不是视频或图片素材`); return a; }) ?? Object.values(ctx.draft.assets).filter(usable).filter((a) => a.folder !== '模板占位').sort((a, b) => a.addedAtMs - b.addedAtMs);
  ctx.job.update(`套用模板「${t.name}」`);
  const calls = await templateCalls(t, ctx.draft, t.slots.map((_, i) => (chosen.length ? chosen[i % chosen.length]! : null)));
  return { calls, summary: `已套用「${t.name}」，共 ${t.slots.length} 个镜头`, label: `套用模板「${t.name}」` };
}
