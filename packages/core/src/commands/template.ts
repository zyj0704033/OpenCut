import { z } from 'zod';
import { projectTemplateCalls, projectTemplateDuration } from '../project-template.ts';
import { Id, type Asset } from '../schema/index.ts';
import type { CommandContext } from './context.ts';
import { defineCommand } from './define.ts';
import { plain } from './ops.ts';

const usable = (a: Asset | undefined): a is Asset => a?.type === 'video' || a?.type === 'image';
/** 每个镜头位用哪个素材；素材少于镜头位时从头循环 */
function pick(ctx: CommandContext, assetIds: readonly string[] | undefined, slots: number): Asset[] {
  const chosen = assetIds?.map((id, i) => { const a = ctx.asset(id, `assetIds[${i}]`); return usable(a) ? a : ctx.fail('TYPE_MISMATCH', `${id} 不是视频或图片素材`, `assetIds[${i}]`); })
    ?? Object.values(ctx.draft.assets).filter(usable).filter((a) => a.folder !== '模板占位').sort((a, b) => a.addedAtMs - b.addedAtMs);
  if (!chosen.length) ctx.fail('NOT_FOUND', '草稿里没有可用的视频或图片素材', 'assetIds', '先用 add_asset 导入素材');
  return Array.from({ length: slots }, (_, i) => plain(chosen[i % chosen.length]!));
}

export const templateCommands = [
  defineCommand({
    name: 'apply_project_template', title: '套用成片模板',
    description: '按成片模板（kind=projectTemplate，用 search_resources 查找）一次生成整条片子：按音乐节拍剪切、运镜、转场、滤镜、标题字幕、贴纸、音效和配乐，接在主轨末尾；空草稿会同时设置画布比例。assetIds 依次对应各镜头位，数量不足时循环使用，缺省用草稿里的全部视频和图片。生成的都是普通片段，之后可任意修改；标题文字是示例，套用后应按用户内容改写。',
    params: z.object({ templateId: Id, assetIds: z.array(Id).min(1).optional() }),
    execute(ctx, p) {
      const t = ctx.resource('projectTemplate', p.templateId, 'templateId');
      pick(ctx, p.assetIds, t.slots.length);
      return { shots: t.slots.length, durationMs: projectTemplateDuration(t, ctx.catalog) };
    },
    expand(ctx, p) {
      const t = ctx.resource('projectTemplate', p.templateId, 'templateId');
      return projectTemplateCalls(t, plain(ctx.draft), pick(ctx, p.assetIds, t.slots.length), ctx.catalog);
    },
  }),
];
