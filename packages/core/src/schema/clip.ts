import { z } from 'zod';
import { BlendModeSchema, Fraction, Id, KeyframeSchema, Ms, ParamsSchema } from './common.ts';
import {
  AnimationsSchema, BackgroundSchema, BeautySchema, ChromaKeySchema, ColorAdjustSchema, CropSchema, CutoutSchema, EffectSchema,
  FilterRefSchema, FlipSchema, MAX_MASKS, MaskSchema, TransformSchema, TransitionSchema,
} from './looks.ts';
import { FollowSchema, StabilizeSchema } from './motion.ts';
import { CaptionSchema, TextBodySchema } from './text.ts';

export const MIN_RATE = 0.1;
export const MAX_RATE = 100;

/**
 * 变速。curve 的控制点用素材绝对时间定位，因此分割、裁剪只移动窗口，不必改曲线；
 * 点之间速率平滑过渡，首尾点之外保持端点速率。
 */
export const SpeedSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('constant'), rate: z.number().min(MIN_RATE).max(MAX_RATE).default(1) }),
  z.object({
    mode: z.literal('curve'),
    presetId: Id.nullable().default(null),
    points: z.array(z.object({ sourceMs: z.number(), rate: z.number().min(MIN_RATE).max(10) })).min(2).max(32),
  }),
]);
export type Speed = z.infer<typeof SpeedSchema>;

export const SourceRangeSchema = z.object({ startMs: Ms, durationMs: Ms.min(1) });
export type SourceRange = z.infer<typeof SourceRangeSchema>;

export const AudioPropsSchema = z.object({
  /** 线性增益，1 为原声，10 约 +20dB */
  volume: z.number().min(0).max(10).default(1),
  muted: z.boolean().default(false),
  fadeInMs: Ms.default(0),
  fadeOutMs: Ms.default(0),
  /** 变调（半音） */
  pitch: z.number().min(-24).max(24).default(0),
  /** 变速时保持音调；false 则随速度变调 */
  preservePitch: z.boolean().default(true),
  /** 变声，资源目录 kind=voiceEffect */
  voiceEffect: z.object({ resourceId: Id, params: ParamsSchema.default({}) }).nullable().default(null),
  denoise: z.boolean().default(false),
  /** 响度统一 */
  normalize: z.boolean().default(false),
});
export type AudioProps = z.infer<typeof AudioPropsSchema>;

/** 键为属性路径（见 properties.ts），如 transform.scale、audio.volume、effects.fx_4.params.intensity */
export const KeyframesSchema = z.record(z.string(), z.array(KeyframeSchema).min(1));
export type Keyframes = z.infer<typeof KeyframesSchema>;

const base = {
  id: Id,
  name: z.string().max(200).default(''),
  startMs: Ms,
  durationMs: Ms.min(1),
  /** 停用：保留在时间线但不参与画面和声音 */
  disabled: z.boolean().default(false),
  /** 联动：同一 linkId 的片段（如视频与其音频）一起移动、裁剪、分割、删除 */
  linkId: Id.nullable().default(null),
  /** 编组：同一 groupId 一起选中、移动、删除 */
  groupId: Id.nullable().default(null),
  keyframes: KeyframesSchema.default({}),
};
const visual = {
  transform: TransformSchema.prefault({}),
  opacity: Fraction.default(1),
  blendMode: BlendModeSchema.default('normal'),
  animations: AnimationsSchema.prefault({}),
  /** 跟随已跟踪的目标移动 */
  follow: FollowSchema.nullable().default(null),
};
const picture = {
  ...visual,
  crop: CropSchema.prefault({}),
  flip: FlipSchema.prefault({}),
  /** 按顺序合并，见 combineMasks */
  masks: z.array(MaskSchema).max(MAX_MASKS).default([]),
  chromaKey: ChromaKeySchema.nullable().default(null),
  cutout: CutoutSchema.nullable().default(null),
  color: ColorAdjustSchema.nullable().default(null),
  filter: FilterRefSchema.nullable().default(null),
  effects: z.array(EffectSchema).default([]),
  /** 仅主轨片段：本片段出现时的画布背景，null 用画布默认背景 */
  background: BackgroundSchema.nullable().default(null),
  transition: TransitionSchema.nullable().default(null),
};
/** 实拍画面独有 */
const footage = { beauty: BeautySchema.nullable().default(null) };
const timed = {
  source: SourceRangeSchema,
  speed: SpeedSchema.prefault({ mode: 'constant' }),
  reversed: z.boolean().default(false),
  audio: AudioPropsSchema.prefault({}),
};

export const VideoClipSchema = z.object({
  ...base, type: z.literal('video'), assetId: Id, ...timed, ...picture, ...footage,
  stabilize: StabilizeSchema.nullable().default(null),
  /** 定格：整个片段显示素材的这一帧，此时 source/speed 不生效且无声 */
  freezeMs: Ms.nullable().default(null),
  /** 音频已分离到其他片段，本片段不再出声 */
  audioDetached: z.boolean().default(false),
});
export const ImageClipSchema = z.object({ ...base, type: z.literal('image'), assetId: Id, ...picture, ...footage });
export const CompoundClipSchema = z.object({ ...base, type: z.literal('compound'), compoundId: Id, ...timed, ...picture });
export const AudioClipSchema = z.object({
  ...base, type: z.literal('audio'), assetId: Id, ...timed,
  /** 踩点标记，素材绝对毫秒 */
  beatsMs: z.array(Ms).default([]),
  /** 由哪个视频片段分离而来，用于「还原音频」 */
  detachedFrom: Id.nullable().default(null),
});
export const TextClipSchema = z.object({
  ...base, type: z.literal('text'), ...visual, text: TextBodySchema.prefault({}), caption: CaptionSchema.nullable().default(null),
});
export const StickerClipSchema = z.object({
  ...base, type: z.literal('sticker'), ...visual, flip: FlipSchema.prefault({}), resourceId: Id, params: ParamsSchema.default({}),
});
/** 特效/滤镜/调节片段作用于其下方所有轨道合成后的画面。 */
export const EffectClipSchema = z.object({ ...base, type: z.literal('effect'), resourceId: Id, params: ParamsSchema.default({}) });
export const FilterClipSchema = z.object({ ...base, type: z.literal('filter'), resourceId: Id, intensity: Fraction.default(1) });
export const AdjustmentClipSchema = z.object({ ...base, type: z.literal('adjustment'), color: ColorAdjustSchema.prefault({}) });

export const ClipSchema = z.discriminatedUnion('type', [
  VideoClipSchema, ImageClipSchema, CompoundClipSchema, AudioClipSchema, TextClipSchema, StickerClipSchema,
  EffectClipSchema, FilterClipSchema, AdjustmentClipSchema,
]);
export type Clip = z.infer<typeof ClipSchema>;
export type ClipType = Clip['type'];
export type VideoClip = z.infer<typeof VideoClipSchema>;
export type ImageClip = z.infer<typeof ImageClipSchema>;
export type CompoundClip = z.infer<typeof CompoundClipSchema>;
export type AudioClip = z.infer<typeof AudioClipSchema>;
export type TextClip = z.infer<typeof TextClipSchema>;
export type StickerClip = z.infer<typeof StickerClipSchema>;
export type EffectClip = z.infer<typeof EffectClipSchema>;
export type FilterClip = z.infer<typeof FilterClipSchema>;
export type AdjustmentClip = z.infer<typeof AdjustmentClipSchema>;
/** 有画面素材、支持裁剪/蒙版/抠像/调色/转场的片段 */
export type PictureClip = VideoClip | ImageClip | CompoundClip;
/** 可能拍到人脸、支持美颜的片段 */
export type FootageClip = VideoClip | ImageClip;
/** 有自己位置和大小、可在画布上拖动的片段 */
export type VisualClip = PictureClip | TextClip | StickerClip;
/** 有素材时间、可变速的片段 */
export type TimedClip = VideoClip | CompoundClip | AudioClip;

export const isPictureClip = (c: Clip): c is PictureClip => c.type === 'video' || c.type === 'image' || c.type === 'compound';
export const isFootageClip = (c: Clip): c is FootageClip => c.type === 'video' || c.type === 'image';
export const isVisualClip = (c: Clip): c is VisualClip => isPictureClip(c) || c.type === 'text' || c.type === 'sticker';
export const isTimedClip = (c: Clip): c is TimedClip => c.type === 'video' || c.type === 'compound' || c.type === 'audio';
export const hasAudioProps = isTimedClip;
