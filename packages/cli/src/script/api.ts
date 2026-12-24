import {
  CommandBatch, CommandError, ROOT, catalog, clipBeats, clipEnd, getSequence, getToolDefinitions, sequenceDuration, signature, timelineSpeech,
  type Asset, type Canvas, type Clip, type CommandInput, type CommandName, type CommandResult, type Draft, type Marker, type RawCall, type ResourceKind, type SpokenLine,
} from '@opencut/core';

type Camel<S extends string> = S extends `${infer A}_${infer B}` ? `${A}${Capitalize<Camel<B>>}` : S;
/** 剪辑命令：每条命令一个函数，参数和返回值与命令相同 */
export type ScriptCommands = { [N in CommandName as Camel<N>]: (params: CommandInput<N>) => CommandResult<N> };
/** 便于脚本使用的片段视图。content 为画面上实际显示的文字 */
export type ScriptClip = Clip & { endMs: number; trackId: string; onMainTrack: boolean; content: string };
export interface ScriptScene { playheadMs: number; selectedClipIds: readonly string[]; sequenceId: string }
export interface ScriptReads {
  readonly canvas: Canvas; readonly durationMs: number; readonly playheadMs: number;
  readonly selected: ScriptClip[]; readonly assets: Asset[]; readonly markers: Marker[];
  clips(type?: Clip['type'] | 'main'): ScriptClip[];
  clip(id: string): ScriptClip;
  speech(): SpokenLine[];
  beats(): number[];
  nearestBeat(ms: number): number;
  search(text: string, kind?: ResourceKind, limit?: number): { id: string; name: string; kind: string; description: string }[];
}
export type ScriptDraft = ScriptReads & ScriptCommands;

const camel = (name: string): string => name.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const snake = (name: string): string => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const commands = () => getToolDefinitions().filter((t) => t.kind === 'command');

/** 读取部分手写，剪辑函数由命令定义生成。读到的总是执行到这一步的最新内容 */
export function createScriptDraft(draft: Draft, scene: ScriptScene): { api: ScriptDraft; batch: CommandBatch } {
  const batch = new CommandBatch(draft, catalog), { sequenceId } = scene;
  const view = (): ScriptClip[] => getSequence(batch.draft, sequenceId)!.tracks.flatMap((t) => t.clips.map((c) => ({ ...c, endMs: clipEnd(c), trackId: t.id, onMainTrack: t.main, content: c.type === 'text' ? c.text.template ? c.text.template.slots.join(' / ') : c.text.content : '' })));
  const beats = (): number[] => [...new Set(view().flatMap((c) => (c.type === 'audio' ? clipBeats(batch.draft, c) : [])))].sort((a, b) => a - b);
  const find = (id: string): ScriptClip => { const c = view().find((x) => x.id === id); if (!c) throw new CommandError('NOT_FOUND', `片段 ${id} 不存在`, 'id', '用 d.clips() 查看现有片段'); return c; };
  const reads: ScriptReads = {
    get canvas() { return batch.draft.canvas; },
    get durationMs() { return sequenceDuration(getSequence(batch.draft, sequenceId)!); },
    get playheadMs() { return scene.playheadMs; },
    get selected() { return view().filter((c) => scene.selectedClipIds.includes(c.id)); },
    get assets() { return Object.values(batch.draft.assets); },
    get markers() { return getSequence(batch.draft, sequenceId)!.markers; },
    clips: (type) => view().filter((c) => (type === undefined ? true : type === 'main' ? c.onMainTrack : c.type === type)).sort((a, b) => a.startMs - b.startMs),
    clip: find,
    speech: () => timelineSpeech(batch.draft, sequenceId).lines,
    beats,
    nearestBeat(ms) { const all = beats(); if (!all.length) throw new CommandError('NOT_FOUND', '时间线上没有带节拍的音乐', '', '先加入内置配乐，或用智能工具 mark_beats 标记节拍'); return all.reduce((a, b) => (Math.abs(b - ms) < Math.abs(a - ms) ? b : a)); },
    search: (text, kind, limit = 20) => catalog.search({ text, ...(kind ? { kind } : {}), limit }).map((r) => ({ id: r.id, name: r.name, kind: r.kind, description: r.description })),
  };
  const known = new Map(commands().map((t) => [camel(t.name), t]));
  const api = new Proxy(reads, {
    get(target, key) {
      if (typeof key !== 'string' || key in target) return Reflect.get(target, key) as unknown;
      // 被当作 Promise 检查时不能报错
      if (key === 'then' || key === 'toJSON') return undefined;
      const tool = known.get(key) ?? known.get(camel(key));
      if (!tool) throw new CommandError('UNKNOWN_COMMAND', `d 上没有 ${key}`, key, `是否想用：${near(key).join('、')}。用 script_api 查看全部函数`);
      const inSequence = 'sequenceId' in ((tool.inputSchema.properties as object | undefined) ?? {});
      return (params: unknown = {}, ...rest: unknown[]) => {
        if (rest.length || typeof params !== 'object' || params === null || Array.isArray(params)) throw new CommandError('INVALID_PARAMS', `${key} 只接受一个对象参数`, '', signature(tool).slice(0, 400));
        // 隔离环境里的对象换成普通数据，同时保证之后能原样重放
        const plain = JSON.parse(JSON.stringify(params)) as Record<string, unknown>;
        return batch.run({ name: tool.name, params: inSequence && sequenceId !== ROOT && plain.sequenceId === undefined ? { ...plain, sequenceId } : plain } satisfies RawCall);
      };
    },
    set(_, key) { throw new CommandError('INVALID_PARAMS', `不能直接给 d.${String(key)} 赋值`, '', '用 d 上的剪辑函数修改'); },
  }) as unknown as ScriptDraft;
  return { api, batch };
}
const near = (key: string): string[] => { const words = snake(key).split('_').filter((w) => w.length > 2); return commands().map((t) => ({ n: camel(t.name), hits: words.filter((w) => t.name.includes(w.replace(/s$/, ''))).length })).filter((x) => x.hits).sort((a, b) => b.hits - a.hits).slice(0, 5).map((x) => x.n); };

const READS = `// 脚本里直接使用全局变量 d（打开着的草稿）和 args（传入的参数）。时间一律为时间线整数毫秒，坐标以画布中心为 (0,0)、边缘 ±0.5
d.durationMs, d.playheadMs, d.canvas {width, height, fps}, d.assets, d.markers
d.selected: Clip[]                       // 用户选中的片段
d.clips(type?): Clip[]                   // 按时间排序。type：'main' 主轨，或 'video' 'image' 'audio' 'text' 'sticker' 'effect' 'filter' 'compound'
d.clip(id): Clip                         // {id, type, startMs, endMs, durationMs, trackId, content 画面上显示的文字, transform {x, y, scale}, text.style, …}
d.speech(): {text, startMs, endMs, clipId, words: {text, startMs, endMs}[]}[]   // 说了什么；剪辑之后再读就是新的时间
d.beats(): number[]; d.nearestBeat(ms): number   // 音乐节拍
d.search(text, kind?, limit?): {id, name, kind, description}[]   // 滤镜、转场、配乐等资源
console.log(…) 与 return 的值会返回给你`;
const NEW_CLIP = '{clipId, trackId}';
/** 返回值，供脚本接着使用。没列出的函数没有值得使用的返回值 */
const RETURNS: Partial<Record<CommandName, string>> = {
  add_clip: NEW_CLIP, add_text: NEW_CLIP, add_sticker: NEW_CLIP, add_effect_clip: NEW_CLIP, add_filter_clip: NEW_CLIP, add_adjustment_clip: NEW_CLIP,
  split_clips: '{splits: {leftId, rightId}[]}', trim_clip: '{startMs, endMs, limited}', delete_clips: '{deletedClipIds}', delete_ranges: '{removedMs}', duplicate_clips: '{clipIds}',
  replace_clip_asset: '{durationMs}', freeze_frame: '{freezeClipId, rightClipId}', create_compound: '{clipId, compoundId}', dissolve_compound: '{clipIds}', set_beats: '{atMs: number[]}',
  add_captions: '{captionGroupId, trackId, clipIds}', merge_captions: '{clipId}', add_asset: '{assetId}', add_track: '{trackId}', add_marker: '{markerId}',
};
export const returnsOf = (name: string): string | undefined => RETURNS[name as CommandName];
/** 给模型看的函数说明。不给名称时列出读取方法和全部剪辑函数的简介，给名称时返回完整签名 */
export function describeApi(names?: readonly string[]): string {
  const all = commands();
  if (!names?.length) return `${READS}\n\n// 剪辑函数：都只接受一个对象参数，立即生效并返回结果（新建的片段返回 clipId）。完整参数用 names 查询\n${all.map((t) => `d.${camel(t.name)} — ${/^[^。]*/.exec(t.description)![0]}`).join('\n')}`;
  const wanted = names.map((n) => snake(n.replace(/^d\./, ''))), found = all.filter((t) => wanted.includes(t.name)), missing = names.filter((_, i) => !found.some((t) => t.name === wanted[i]));
  return [...found.map((t) => `d.${camel(t.name)}${signature(t).slice(t.name.length)}`.replace(/^(d\.\w+)\((.*)\) — /s, (_, f: string, p: string) => `${f}({${p}})${returnsOf(t.name) ? ` → ${returnsOf(t.name)}` : ''} — `)), ...(missing.length ? [`没有这些函数：${missing.join('、')}`] : [])].join('\n\n');
}
