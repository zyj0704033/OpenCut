import { z } from 'zod';
import type { ResourceCatalog } from './catalog/catalog.ts';
import { projectTemplateDuration } from './project-template.ts';
import { RESOURCE_KINDS } from './catalog/types.ts';
import { CommandError } from './errors.ts';
import { resolveClip, targetOnCanvas } from './follow.ts';
import { graphicOf, graphicTimings, withoutSource } from './graphic.ts';
import { motionEnd, motionOverlap } from './motion.ts';
import { listProperties, readProperty } from './properties.ts';
import { ANIMATION_SLOTS, Id, Ms, ROOT, type Draft } from './schema/index.ts';
import { findClip, getSequence } from './scene.ts';
import { summarizeDraft } from './summary.ts';
import { timelineSpeech } from './transcript.ts';
import { clipEnd } from './time.ts';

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
    name: 'get_clip', title: '查看片段', description: '返回片段的完整 JSON；给 atMs（时间线毫秒）时返回该时刻实际显示的取值（关键帧与跟随都已代入）。',
    params: z.object({ clipId: Id, atMs: Ms.optional() }),
    run({ draft }, p) {
      const found = findClip(draft, p.clipId);
      if (!found) throw new CommandError('NOT_FOUND', `片段 ${p.clipId} 不存在`, 'clipId');
      const graphic = graphicOf(draft, found.clip);
      return { ...(graphic ? { graphic: { ...withoutSource(graphic), timings: graphicTimings(draft, found.sequenceId, found.clip) } } : {}), trackId: found.track.id, sequenceId: found.sequenceId, clip: p.atMs === undefined ? found.clip : resolveClip(draft, found.sequenceId, found.clip, p.atMs) };
    },
  }),
  defineQuery({
    name: 'get_asset', title: '查看素材', description: '返回素材的完整信息，含描述、逐字稿、镜头、节拍、静音段等分析结果。',
    params: z.object({ assetId: Id }),
    run({ draft }, p) { const a = draft.assets[p.assetId]; if (a) return a.graphic ? { ...a, graphic: withoutSource(a.graphic) } : a; return (() => { throw new CommandError('NOT_FOUND', `素材 ${p.assetId} 不存在`, 'assetId', `现有：${Object.keys(draft.assets).join(', ')}`); })(); },
  }),
  defineQuery({
    name: 'get_transcript', title: '查看文稿', description: '按时间线顺序列出说了什么，每行为「起-止毫秒 片段ID 文字」，时间可直接用于 delete_ranges、split_clips、add_captions；停顿较长处会注明。剪掉的内容不会出现。words=true 附上逐词时间，用于精确到词的剪辑。素材需已有逐字稿。',
    params: z.object({ clipIds: z.array(Id).min(1).optional().describe('缺省为整条时间线，内置音乐除外'), sequenceId: Id.default(ROOT), words: z.boolean().default(false), fromMs: Ms.optional(), toMs: Ms.optional() }),
    run({ draft }, p) {
      const { lines, missing } = timelineSpeech(draft, p.sequenceId, p.clipIds), shown = lines.filter((l) => l.endMs > (p.fromMs ?? 0) && l.startMs < (p.toMs ?? Infinity)), out: string[] = [];
      let end: number | null = null;
      for (const l of shown) {
        if (end !== null && l.startMs - end >= 800) out.push(`（停顿 ${((l.startMs - end) / 1000).toFixed(1)} 秒）`);
        out.push(`${l.startMs}-${l.endMs} ${l.clipId} ${l.text}${p.words && l.words.length ? ` 〔${l.words.map((w) => `${w.text}@${w.startMs}-${w.endMs}`).join(' ')}〕` : ''}`);
        end = Math.max(end ?? 0, l.endMs);
      }
      if (missing.length) out.push(`（素材 ${missing.join(', ')} 有声音但还没有逐字稿）`);
      return out.join('\n') || '没有说话内容';
    },
  }),
  defineQuery({
    name: 'list_motions', title: '查看跟踪目标', description: '列出已跟踪的目标及显示它们的片段；给 motionId 时附上目标在时间线上若干时刻的画布位置与大小（x/y 边缘 ±0.5，size 为占画布短边比例），用于判断文字该放在哪里。',
    params: z.object({ motionId: Id.optional(), sequenceId: Id.default(ROOT), samples: z.number().int().min(2).max(40).default(8) }),
    run({ draft }, p) {
      if (p.motionId !== undefined && !draft.motions[p.motionId]) throw new CommandError('NOT_FOUND', `没有跟踪目标 ${p.motionId}`, 'motionId');
      const clips = getSequence(draft, p.sequenceId)?.tracks.flatMap((t) => t.clips) ?? [], r = (n: number) => Math.round(n * 1000) / 1000;
      return Object.values(draft.motions).filter((m) => (p.motionId === undefined ? m.kind === 'object' : m.id === p.motionId)).map((m) => {
        const hosts = clips.filter((c) => motionOverlap(c, m) > 0);
        return {
          motionId: m.id, kind: m.kind, name: m.name, assetId: m.assetId, sourceStartMs: Math.round(m.startMs), sourceEndMs: Math.round(motionEnd(m)),
          clips: hosts.map((c) => ({ clipId: c.id, startMs: c.startMs, endMs: clipEnd(c) })),
          ...(p.motionId !== undefined && m.kind === 'object' && hosts[0] ? {
            path: Array.from({ length: p.samples }, (_, i) => {
              const host = hosts[0]!, atMs = Math.round(host.startMs + ((host.durationMs - 1) * i) / (p.samples - 1)), t = targetOnCanvas(draft, p.sequenceId, { motionId: m.id, clipId: host.id }, atMs);
              return t && { atMs, x: r(t.x), y: r(t.y), size: r(t.size), rotation: Math.round(t.rotation) };
            }).filter(Boolean),
          } : {}),
        };
      });
    },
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
    description: '按中文关键词搜索滤镜、特效、转场、动画、蒙版、贴纸、花字、文字模板、字体、音乐、音效、变声、曲线变速、成片模板等内置资源，返回 ID、名称、说明和参数。不给 text 则按类别列出。',
    params: z.object({ kind: z.enum(RESOURCE_KINDS).optional(), text: z.string().optional(), category: z.string().optional(), slot: z.enum(ANIMATION_SLOTS).optional().describe('仅动画'), target: z.enum(['picture', 'text']).optional().describe('仅动画'), limit: z.number().int().min(1).max(100).default(20) }),
    run: ({ catalog }, p) => catalog.search({
      ...(p.kind ? { kind: p.kind } : {}), ...(p.text ? { text: p.text } : {}), ...(p.category ? { category: p.category } : {}), limit: p.limit,
      where: (r) => (!p.slot || (r.kind === 'animation' && r.slot === p.slot)) && (!p.target || (r.kind === 'animation' && r.target === p.target)),
    }).map((r) => ({
      id: r.id, kind: r.kind, name: r.name, category: r.category, description: r.description, tags: r.tags,
      ...(r.params ? { params: r.params } : {}), ...(r.kind === 'animation' ? { slot: r.slot, target: r.target } : {}),
      ...('defaultDurationMs' in r ? { defaultDurationMs: r.defaultDurationMs } : {}), ...(r.kind === 'music' || r.kind === 'sfx' ? { durationMs: r.durationMs, bpm: r.bpm } : {}),
      ...(r.kind === 'textTemplate' ? { slots: r.slots } : {}),
      ...(r.kind === 'projectTemplate' ? { ratio: r.ratio, music: r.music, durationMs: projectTemplateDuration(r, catalog), slots: r.slots.map((s) => s.label) } : {}),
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
