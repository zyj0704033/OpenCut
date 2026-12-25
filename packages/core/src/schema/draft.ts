import { z } from 'zod';
import { Color, Fraction, Id, Ms } from './common.ts';
import { BackgroundSchema } from './looks.ts';
import { GraphicSchema } from './graphic.ts';
import { MotionSchema } from './motion.ts';
import { ClipSchema, StickerClipSchema, TextClipSchema, type ClipType } from './clip.ts';

export const SCHEMA_VERSION = 2;

export const RATIOS = ['original', '16:9', '9:16', '1:1', '4:3', '3:4', '2.35:1', '1.85:1', '21:9', '5.8inch', 'custom'] as const;
export const FPS_OPTIONS = [24, 25, 30, 50, 60] as const;
export const CanvasSchema = z.object({
  /** original：跟随第一段加入主轨的素材 */
  ratio: z.enum(RATIOS).default('original'),
  width: z.number().int().min(16).max(8192).default(1920),
  height: z.number().int().min(16).max(8192).default(1080),
  fps: z.number().min(1).max(120).default(30),
  background: BackgroundSchema.prefault({ type: 'color' }),
});
export type Canvas = z.infer<typeof CanvasSchema>;

/** 素材语义信息，供 AI 不看原片也能剪辑。时间均为素材绝对毫秒。 */
export const AnalysisSchema = z.object({
  description: z.string().optional(),
  language: z.string().optional(),
  tags: z.array(z.string()).optional(),
  transcript: z.array(z.object({
    startMs: Ms, endMs: Ms, text: z.string(), speaker: z.string().optional(),
    words: z.array(z.object({ text: z.string(), startMs: Ms, endMs: Ms })).optional(),
  })).optional(),
  shots: z.array(z.object({ startMs: Ms, endMs: Ms, description: z.string().optional(), tags: z.array(z.string()).optional() })).optional(),
  beatsMs: z.array(Ms).optional(),
  bpm: z.number().positive().optional(),
  silences: z.array(z.object({ startMs: Ms, endMs: Ms })).optional(),
  loudnessLufs: z.number().optional(),
  highlights: z.array(z.object({ startMs: Ms, endMs: Ms, reason: z.string().optional(), score: Fraction.optional() })).optional(),
  /** 主体位置轨迹：中心与尺寸，归一化到素材画面 0..1 */
  subjects: z.array(z.object({ timeMs: Ms, x: z.number(), y: z.number(), width: z.number(), height: z.number() })).optional(),
});
export type Analysis = z.infer<typeof AnalysisSchema>;

export const AssetSchema = z.object({
  id: Id,
  type: z.enum(['video', 'image', 'audio', 'lut', 'font']),
  name: z.string(),
  /** 文件在哪：file 指素材库 blob 的 key；resource 指内置资源；url 指可直接访问的地址 */
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('file'), key: z.string() }),
    z.object({ kind: z.literal('resource'), resourceId: Id }),
    z.object({ kind: z.literal('url'), url: z.string() }),
  ]),
  mimeType: z.string().default(''),
  sizeBytes: z.number().int().min(0).default(0),
  /** 视频、音频、动图的时长；静态图片为 0 */
  durationMs: Ms.default(0),
  /** 按显示方向（已应用旋转元数据）的像素尺寸 */
  width: z.number().int().min(0).default(0),
  height: z.number().int().min(0).default(0),
  fps: z.number().min(0).default(0),
  hasAudio: z.boolean().default(false),
  codec: z.string().default(''),
  /** 素材面板里的文件夹名，空为根目录 */
  folder: z.string().default(''),
  addedAtMs: Ms.default(0),
  analysis: AnalysisSchema.optional(),
  /** 由代码渲染的动效：源码与参数，可以重新渲染。画面本身仍是普通视频 */
  graphic: GraphicSchema.optional(),
  /** 视频带透明通道 */
  hasAlpha: z.boolean().optional(),
});
export type Asset = z.infer<typeof AssetSchema>;
export type AssetType = Asset['type'];

export const TRACK_TYPES = ['audio', 'video', 'text', 'sticker', 'effect', 'filter', 'adjustment'] as const;
export type TrackType = (typeof TRACK_TYPES)[number];
export const TRACK_ACCEPTS: Record<TrackType, readonly ClipType[]> = {
  audio: ['audio'], video: ['video', 'image', 'compound'], text: ['text'], sticker: ['sticker'],
  effect: ['effect'], filter: ['filter'], adjustment: ['adjustment'],
};
export const trackTypeForClip = (type: ClipType): TrackType =>
  type === 'image' || type === 'compound' ? 'video' : type;

export const TrackSchema = z.object({
  id: Id,
  type: z.enum(TRACK_TYPES),
  /** 主轨：每个序列恰有一条 video 轨为主轨；其余 video 轨即画中画 */
  main: z.boolean().default(false),
  name: z.string().default(''),
  muted: z.boolean().default(false),
  locked: z.boolean().default(false),
  hidden: z.boolean().default(false),
  clips: z.array(ClipSchema).default([]),
});
export type Track = z.infer<typeof TrackSchema>;

export const MarkerSchema = z.object({
  id: Id, timeMs: Ms, durationMs: Ms.default(0), name: z.string().default(''), note: z.string().default(''), color: Color.default('#22d3ee'),
});
export type Marker = z.infer<typeof MarkerSchema>;

/** 复合片段的内容，本身也是一条时间线，画布与主时间线相同、背景透明。 */
export const CompoundSchema = z.object({ id: Id, name: z.string(), tracks: z.array(TrackSchema), markers: z.array(MarkerSchema).default([]) });
export type Compound = z.infer<typeof CompoundSchema>;

export const CoverSchema = z.object({
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('frame'), timeMs: Ms }),
    z.object({ kind: z.literal('asset'), assetId: Id }),
  ]),
  /** 封面上的文字和贴纸，用与时间线相同的片段结构，按 t=0 渲染且忽略动画 */
  overlays: z.array(z.discriminatedUnion('type', [TextClipSchema, StickerClipSchema])).default([]),
});
export type Cover = z.infer<typeof CoverSchema>;

export const SettingsSchema = z.object({
  /** 主轨磁吸：主轨片段始终首尾相接 */
  mainMagnetic: z.boolean().default(true),
  /** 联动：主轨片段移动时，起点落在其上的其他轨道片段跟随 */
  linkage: z.boolean().default(true),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const MAX_NAME = 200;
export const DraftSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  id: Id,
  name: z.string().max(MAX_NAME),
  createdAtMs: Ms.default(0),
  /** 下一个短 ID 的序号，只增不减 */
  nextId: z.number().int().min(1).default(1),
  canvas: CanvasSchema.prefault({}),
  settings: SettingsSchema.prefault({}),
  assets: z.record(z.string(), AssetSchema).default({}),
  /** 素材的运动分析数据，体积较大，不进入摘要和变化说明 */
  motions: z.record(z.string(), MotionSchema).default({}),
  /** 从下到上：audio 轨 → 主轨 → 其余画面轨 */
  tracks: z.array(TrackSchema),
  markers: z.array(MarkerSchema).default([]),
  compounds: z.record(z.string(), CompoundSchema).default({}),
  cover: CoverSchema.nullable().default(null),
});
export type Draft = z.infer<typeof DraftSchema>;
/** 主时间线或某个复合片段的内部时间线 */
export type Sequence = { tracks: Track[]; markers: Marker[] };
export const ROOT = 'root';
