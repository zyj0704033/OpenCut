import { z } from 'zod';
import type { ResourceCatalog } from './catalog/catalog.ts';
import { RESOURCE_KINDS } from './catalog/types.ts';
import { CommandError } from './errors.ts';
import { evaluateClip } from './evaluate.ts';
import { listProperties, readProperty } from './properties.ts';
import { ANIMATION_SLOTS, Id, Ms, ROOT, type Draft } from './schema/index.ts';
import { findClip } from './scene.ts';
import { summarizeDraft } from './summary.ts';

interface QueryDef<N extends string, S extends z.ZodType> { name: N; title: string; description: string; params: S; run(ctx: { draft: Draft; catalog: ResourceCatalog }, params: z.output<S>): unknown }
const defineQuery = <const N extends string, S extends z.ZodType>(q: QueryDef<N, S>) => q;

/** 只读工具：让模型了解草稿与可用资源，不改变任何内容。 */
export const queryList = [
  defineQuery({
    name: 'get_timeline', title: '查看时间线',
    description: '返回草稿的紧凑文本摘要：画布、各轨道片段（含 ID 与起止毫秒）、标记和素材。编辑前应先调用。',
    params: z.object({ sequenceId: Id.default(ROOT), fromMs: Ms.optional(), toMs: Ms.optional(), includeTranscript: z.boolean().default(false).describe('附上素材逐字稿与镜头描述') }),
    run: ({ draft, catalog }, p) => summarizeDraft(draft, {
      sequenceId: p.sequenceId, includeTranscript: p.includeTranscript, catalog, ...(p.fromMs !== undefined ? { fromMs: p.fromMs } : {}), ...(p.toMs !== undefined ? { toMs: p.toMs } : {}),
    }),
  }),
  defineQuery({
    name: 'get_clip', title: '查看片段', description: '返回片段的完整 JSON；给 atMs（时间线毫秒）时返回关键帧代入后的取值。',
    params: z.object({ clipId: Id, atMs: Ms.optional() }),
    run({ draft }, p) {
      const found = findClip(draft, p.clipId);
      if (!found) throw new CommandError('NOT_FOUND', `片段 ${p.clipId} 不存在`, 'clipId');
      return { trackId: found.track.id, sequenceId: found.sequenceId, clip: p.atMs === undefined ? found.clip : evaluateClip(found.clip, p.atMs - found.clip.startMs) };
    },
  }),
  defineQuery({
    name: 'get_asset', title: '查看素材', description: '返回素材的完整信息，含描述、逐字稿、镜头、节拍、静音段等分析结果。',
    params: z.object({ assetId: Id }),
    run({ draft }, p) { return draft.assets[p.assetId] ?? (() => { throw new CommandError('NOT_FOUND', `素材 ${p.assetId} 不存在`, 'assetId', `现有：${Object.keys(draft.assets).join(', ')}`); })(); },
  }),
  defineQuery({
    name: 'list_properties', title: '查看可调属性', description: '列出某片段所有可用 set_properties / add_keyframes 修改的属性路径、范围和当前值。',
    params: z.object({ clipId: Id, group: z.string().optional().describe('只看某一组，如 transform、color、audio') }),
    run({ draft, catalog }, p) {
      const found = findClip(draft, p.clipId);
      if (!found) throw new CommandError('NOT_FOUND', `片段 ${p.clipId} 不存在`, 'clipId');
      return listProperties(found.clip, catalog).filter((m) => p.group === undefined || m.group === p.group).map((m) => ({
        path: m.path, label: m.label, type: m.type, value: readProperty(found.clip, m.path, catalog),
        ...(m.type === 'number' ? { min: m.min, max: m.max, keyframes: found.clip.keyframes[m.path]?.length ?? 0 } : {}), ...(m.options ? { options: m.options.map((o) => o.value) } : {}),
      }));
    },
  }),
  defineQuery({
    name: 'search_resources', title: '搜索资源',
    description: '按中文关键词搜索滤镜、特效、转场、动画、蒙版、贴纸、花字、文字模板、字体、音乐、音效、变声、曲线变速等内置资源，返回 ID、名称、说明和参数。不给 text 则按类别列出。',
    params: z.object({ kind: z.enum(RESOURCE_KINDS).optional(), text: z.string().optional(), category: z.string().optional(), slot: z.enum(ANIMATION_SLOTS).optional().describe('仅动画'), target: z.enum(['picture', 'text']).optional().describe('仅动画'), limit: z.number().int().min(1).max(100).default(20) }),
    run: ({ catalog }, p) => catalog.search({
      ...(p.kind ? { kind: p.kind } : {}), ...(p.text ? { text: p.text } : {}), ...(p.category ? { category: p.category } : {}), limit: p.limit,
      where: (r) => (!p.slot || (r.kind === 'animation' && r.slot === p.slot)) && (!p.target || (r.kind === 'animation' && r.target === p.target)),
    }).map((r) => ({
      id: r.id, kind: r.kind, name: r.name, category: r.category, description: r.description, tags: r.tags,
      ...(r.params ? { params: r.params } : {}), ...(r.kind === 'animation' ? { slot: r.slot, target: r.target } : {}),
      ...('defaultDurationMs' in r ? { defaultDurationMs: r.defaultDurationMs } : {}), ...(r.kind === 'music' || r.kind === 'sfx' ? { durationMs: r.durationMs, bpm: r.bpm } : {}),
      ...(r.kind === 'textTemplate' ? { slots: r.slots } : {}),
    })),
  }),
] as const;
export type QueryName = (typeof queryList)[number]['name'];

export function runQuery(draft: Draft, name: string, params: unknown, catalog: ResourceCatalog): { ok: true; result: unknown } | { ok: false; error: CommandError } {
  const query = queryList.find((q) => q.name === name);
  if (!query) return { ok: false, error: new CommandError('UNKNOWN_COMMAND', `没有名为 ${name} 的查询`, 'name', `可用：${queryList.map((q) => q.name).join(', ')}`) };
  const parsed = query.params.safeParse(params ?? {});
  if (!parsed.success) return { ok: false, error: new CommandError('INVALID_PARAMS', parsed.error.issues[0]!.message, parsed.error.issues[0]!.path.map(String).join('.')) };
  try {
    return { ok: true, result: query.run({ draft, catalog }, parsed.data as never) };
  } catch (error) {
    if (error instanceof CommandError) return { ok: false, error };
    throw error;
  }
}
