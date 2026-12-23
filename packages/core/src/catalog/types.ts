import type { Asset, Params, TextStylePatch } from '../schema/index.ts';

export const RESOURCE_KINDS = [
  'filter', 'effect', 'transition', 'animation', 'mask', 'sticker', 'textStyle', 'textTemplate',
  'font', 'music', 'sfx', 'voiceEffect', 'speedCurve',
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

export type Resource =
  | FilterResource | EffectResource | TransitionResource | AnimationResource | MaskResource | StickerResource
  | TextStyleResource | TextTemplateResource | FontResource | AudioResource | VoiceEffectResource | SpeedCurveResource;
export type ResourceOf<K extends ResourceKind> = Extract<Resource, { kind: K }>;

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
