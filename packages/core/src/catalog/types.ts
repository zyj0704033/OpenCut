import type { Asset, Draft, Params, TextStylePatch } from '../schema/index.ts';

export const RESOURCE_KINDS = [
  'filter', 'effect', 'transition', 'animation', 'mask', 'sticker', 'textStyle', 'textTemplate',
  'font', 'music', 'sfx', 'voiceEffect', 'speedCurve', 'projectTemplate',
] as const;
export type ResourceKind = (typeof RESOURCE_KINDS)[number];

/** 可调参数。界面据此自动生成控件，命令层据此校验，AI 据此理解。 */
export type ParamDef = { key: string; label: string; description?: string } & (
  | { type: 'number'; min: number; max: number; step?: number; default: number; display?: PropertyDisplay }
  | { type: 'color'; default: string }
  | { type: 'boolean'; default: boolean }
  | { type: 'select'; options: { value: string; label: string }[]; default: string }
);
export type PropertyDisplay = 'number' | 'percent' | 'degree' | 'ms' | 'volume';

interface ResourceBase {
  /** 形如 filter_xxx，前缀与 kind 一致，发布后不可改 */
  id: string;
  /** 中文名 */
  name: string;
  /** 一句话说明视觉/听觉效果，供 AI 选择 */
  description: string;
  tags: string[];
  /** 面板里的分类名（中文） */
  category: string;
  params?: ParamDef[];
}
export interface FilterResource extends ResourceBase { kind: 'filter' }
/** 特效既可铺在特效轨上（作用于下方所有画面），也可挂在单个片段上。 */
export interface EffectResource extends ResourceBase { kind: 'effect' }
export interface TransitionResource extends ResourceBase { kind: 'transition'; defaultDurationMs: number }
export interface AnimationResource extends ResourceBase {
  kind: 'animation'; slot: 'in' | 'out' | 'loop';
  /** picture: 视频/图片/复合片段与贴纸，由渲染引擎实现；text: 文字，由文字渲染器实现 */
  target: 'picture' | 'text';
  defaultDurationMs: number;
}
export interface MaskResource extends ResourceBase { kind: 'mask'; /** 添加时的初始参数 */ defaults?: { width?: number; height?: number; feather?: number }; supportsRoundness?: boolean }
export interface StickerResource extends ResourceBase {
  kind: 'sticker'; /** 宽/高 */ aspect: number;
  /** scale=1 时的高度，占画布短边比例 */
  baseSize: number; animated: boolean;
}
export interface TextStyleResource extends ResourceBase { kind: 'textStyle'; style: TextStylePatch }
export interface TextTemplateResource extends ResourceBase { kind: 'textTemplate'; slots: { label: string; default: string }[]; defaultDurationMs: number }
export interface FontResource extends ResourceBase { kind: 'font'; /** 传给 canvas 的 font-family 完整回退串 */ family: string; /** 商用许可 */ license: string }
export interface AudioResource extends ResourceBase { kind: 'music' | 'sfx'; durationMs: number; bpm?: number; license: string }
export interface VoiceEffectResource extends ResourceBase { kind: 'voiceEffect' }
export interface SpeedCurveResource extends ResourceBase { kind: 'speedCurve'; /** x 为片段内 0..1 的素材位置 */ points: { x: number; rate: number }[] }

/** 成片模板的一个镜头位 */
export interface TemplateSlot {
  label: string;
  /** 时长，以配乐的拍计，剪切点因此总落在拍上 */
  beats: number;
  /** 缓慢运镜 */
  move?: 'in' | 'out' | 'left' | 'right' | 'up' | 'down';
  /** 与下一段之间的转场 */
  transition?: string; transitionMs?: number;
  /** 入场动画与片段特效 */
  enter?: string; effect?: string;
}
/** 从第几拍开始、持续几拍 */
export interface TemplateSpan { at: number; beats: number; x?: number; y?: number; scale?: number }
export interface TemplateText extends TemplateSpan { template?: string; slots?: string[]; content?: string; style?: string; font?: string; size?: number; /** 竖排 */ vertical?: boolean; enter?: string; exit?: string; loop?: string }
/** 占位图的题材，由内容库绘制 */
export type TemplateScene = 'mountains' | 'city' | 'table' | 'flowers' | 'stage' | 'party';
/** 成片模板：只引用资源目录里的 ID，由 apply_project_template 展开为普通片段，套用后每一处都可继续编辑 */
export interface ProjectTemplateResource extends ResourceBase {
  kind: 'projectTemplate'; ratio: Draft['canvas']['ratio'];
  music: string; /** 从配乐第几拍取用 */ musicBeat?: number; musicVolume?: number; /** 素材原声音量，缺省压低让位给配乐 */ voiceVolume?: number;
  palette: [string, string]; scene: TemplateScene;
  filter?: [id: string, intensity: number]; slots: TemplateSlot[]; texts: TemplateText[];
  stickers?: (TemplateSpan & { id: string; params?: Params })[]; effects?: { id: string; at: number; beats: number; params?: Params }[]; sounds?: { id: string; at: number; volume?: number }[];
}

export type Resource =
  | FilterResource | EffectResource | TransitionResource | AnimationResource | MaskResource | StickerResource
  | TextStyleResource | TextTemplateResource | FontResource | AudioResource | VoiceEffectResource | SpeedCurveResource | ProjectTemplateResource;
export type ResourceOf<K extends ResourceKind> = Resource extends infer R ? (R extends { kind: infer Q } ? (K extends Q ? R : never) : never) : never;

/** 内置音频登记为素材时的信息。配乐全曲匀速且从第一拍开始，节拍可直接算出 */
export function audioAssetOf(r: AudioResource): Omit<Asset, 'id' | 'addedAtMs' | 'folder'> {
  const beatsMs: number[] = [];
  if (r.bpm) for (let i = 0; (i * 60_000) / r.bpm < r.durationMs - 1500; i++) beatsMs.push(Math.round((i * 60_000) / r.bpm));
  return {
    type: 'audio', name: r.name, source: { kind: 'resource', resourceId: r.id }, mimeType: 'audio/ogg', codec: 'opus', sizeBytes: 0, durationMs: r.durationMs, width: 0, height: 0, fps: 0, hasAudio: true,
    analysis: { description: r.description, tags: r.tags, ...(r.bpm ? { bpm: r.bpm, beatsMs } : {}) },
  };
}

export function defaultParams(resource: Pick<Resource, 'params'>): Params {
  return Object.fromEntries((resource.params ?? []).map((p) => [p.key, p.default]));
}
/** 补齐缺省值，渲染时使用 */
export function resolveParams(resource: Pick<Resource, 'params'> | undefined, params: Params): Params {
  return resource?.params ? { ...defaultParams(resource), ...params } : params;
}
