import { z } from 'zod';
import { Color, Fraction, Id, SignedMs, ParamsSchema } from './common.ts';

/** 尺寸约定：fontSize 为画布短边的百分比；其余长度均以 em（字号的倍数）计，因此改分辨率不影响版式。 */
export const TextStrokeSchema = z.object({
  color: Color.default('#000000'), width: z.number().min(0).max(1).default(0.08), opacity: Fraction.default(1),
});
export const TextShadowSchema = z.object({
  color: Color.default('#000000'), opacity: Fraction.default(0.6), blur: z.number().min(0).max(2).default(0.15),
  distance: z.number().min(0).max(2).default(0.08),
  /** 方向角，0 向右，顺时针 */
  angle: z.number().min(-360).max(360).default(45),
});
export const TextGlowSchema = z.object({
  color: Color.default('#ffffff'), intensity: Fraction.default(0.6), radius: z.number().min(0).max(3).default(0.4),
});
export const TextBackgroundSchema = z.object({
  color: Color.default('#000000'), opacity: Fraction.default(0.6), radius: z.number().min(0).max(3).default(0.2),
  paddingX: z.number().min(0).max(5).default(0.35), paddingY: z.number().min(0).max(5).default(0.15),
  offsetX: z.number().min(-5).max(5).default(0), offsetY: z.number().min(-5).max(5).default(0),
  /** block 整块；line 每行单独 */
  shape: z.enum(['block', 'line']).default('block'),
});
export const TextGradientSchema = z.object({
  stops: z.array(z.object({ offset: Fraction, color: Color })).min(2).max(8),
  angle: z.number().min(-360).max(360).default(90),
});

export const TextStyleSchema = z.object({
  fontId: Id.default('font_sans'),
  fontSize: z.number().min(0.5).max(100).default(8),
  color: Color.default('#ffffff'),
  /** 渐变填充，非空时覆盖 color */
  gradient: TextGradientSchema.nullable().default(null),
  bold: z.boolean().default(false), italic: z.boolean().default(false),
  underline: z.boolean().default(false), strikethrough: z.boolean().default(false),
  letterSpacing: z.number().min(-0.5).max(5).default(0),
  lineHeight: z.number().min(0.5).max(5).default(1.25),
  align: z.enum(['left', 'center', 'right', 'justify']).default('center'),
  direction: z.enum(['horizontal', 'vertical']).default('horizontal'),
  /** 自动换行宽度，占画布宽度比例；null 不自动换行 */
  maxWidth: z.number().min(0.05).max(2).nullable().default(0.9),
  /** 由内到外的多层描边 */
  strokes: z.array(TextStrokeSchema).max(4).default([]),
  shadow: TextShadowSchema.nullable().default(null),
  glow: TextGlowSchema.nullable().default(null),
  background: TextBackgroundSchema.nullable().default(null),
  /** 弯曲角度，正数向上拱 */
  curve: z.number().min(-360).max(360).default(0),
  /** 应用的花字预设（仅记录来源，样式已展开到本对象） */
  presetId: Id.nullable().default(null),
});
export type TextStyle = z.infer<typeof TextStyleSchema>;
export type TextStroke = z.infer<typeof TextStrokeSchema>;
export type TextShadow = z.infer<typeof TextShadowSchema>;
export type TextGlow = z.infer<typeof TextGlowSchema>;
export type TextBackground = z.infer<typeof TextBackgroundSchema>;
export type TextGradient = z.infer<typeof TextGradientSchema>;

/** 局部改样式：每个字段可缺省，且不会被填上默认值。 */
export const TextStylePatchSchema = z.object({
  fontId: Id, fontSize: z.number().min(0.5).max(100), color: Color, gradient: TextGradientSchema.nullable(),
  bold: z.boolean(), italic: z.boolean(), underline: z.boolean(), strikethrough: z.boolean(),
  letterSpacing: z.number().min(-0.5).max(5), lineHeight: z.number().min(0.5).max(5),
  align: z.enum(['left', 'center', 'right', 'justify']), direction: z.enum(['horizontal', 'vertical']),
  maxWidth: z.number().min(0.05).max(2).nullable(),
  strokes: z.array(TextStrokeSchema).max(4),
  shadow: TextShadowSchema.nullable(), glow: TextGlowSchema.nullable(), background: TextBackgroundSchema.nullable(),
  curve: z.number().min(-360).max(360), presetId: Id.nullable(),
}).partial();
export type TextStylePatch = z.infer<typeof TextStylePatchSchema>;

/** 富文本局部样式，start/end 为 content 的 UTF-16 下标，[start, end)，互不重叠。 */
export const TextRunSchema = z.object({
  start: z.number().int().min(0), end: z.number().int().min(1),
  style: TextStylePatchSchema.pick({
    fontId: true, fontSize: true, color: true, gradient: true, bold: true, italic: true, underline: true, strikethrough: true, strokes: true,
  }),
});
export type TextRun = z.infer<typeof TextRunSchema>;

export const TextBodySchema = z.object({
  content: z.string().max(5000).default('默认文本'),
  style: TextStyleSchema.prefault({}),
  runs: z.array(TextRunSchema).default([]),
  /** 文字模板：由内容库渲染整套版式，slots 依次替换模板中的可编辑文字；为 null 时按 content+style 渲染 */
  template: z.object({ resourceId: Id, slots: z.array(z.string()).default([]), params: ParamsSchema.default({}) }).nullable().default(null),
});
export type TextBody = z.infer<typeof TextBodySchema>;

export const WordSchema = z.object({ text: z.string(), startMs: SignedMs, endMs: SignedMs });
export type Word = z.infer<typeof WordSchema>;
export const CaptionHighlightSchema = z.object({
  /** color 当前词变色；fill 逐字填充（卡拉OK）；pop 当前词放大；box 当前词加底色 */
  mode: z.enum(['color', 'fill', 'pop', 'box']).default('color'),
  color: Color.default('#ffd400'),
  boxColor: Color.default('#ff3b5c'),
});
export type CaptionHighlight = z.infer<typeof CaptionHighlightSchema>;
/** 字幕信息。同一 groupId 的字幕是一批，可统一改样式。words 时间相对片段开头。 */
export const CaptionSchema = z.object({
  groupId: Id, language: z.string().default('zh'),
  words: z.array(WordSchema).default([]),
  highlight: CaptionHighlightSchema.nullable().default(null),
});
export type Caption = z.infer<typeof CaptionSchema>;
