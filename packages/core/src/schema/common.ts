import { z } from 'zod';

/** 带类型前缀的短 ID，如 clip_3。项目 ID 由应用生成，其余由 draft.nextId 递增产生。 */
export const Id = z.string().min(1).max(80);
/** 时间线或素材上的时刻/时长，非负整数毫秒。 */
export const Ms = z.number().int().min(0);
/** 可为负的整数毫秒（关键帧相对片段开头，裁掉左侧后允许落在片段之外）。 */
export const SignedMs = z.number().int();
export const Fraction = z.number().min(0).max(1);
/** 调色类数值统一 -100..100，0 为不变。 */
export const Adjust = z.number().min(-100).max(100);
export const Color = z
  .string()
  .regex(/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/)
  .describe('#RRGGBB 或 #RRGGBBAA');

export const EASING_NAMES = [
  'linear', 'hold', 'easeIn', 'easeOut', 'easeInOut', 'backIn', 'backOut', 'bounceOut', 'elasticOut',
] as const;
export const EasingSchema = z.union([
  z.enum(EASING_NAMES),
  z.object({ bezier: z.tuple([z.number().min(0).max(1), z.number(), z.number().min(0).max(1), z.number()]) }),
]).describe('缓动：名称，或 {bezier:[x1,y1,x2,y2]}');
export type Easing = z.infer<typeof EasingSchema>;

export const KeyframeSchema = z.object({
  /** 相对片段开头的时间线毫秒 */
  timeMs: SignedMs,
  value: z.number(),
  /** 从本关键帧到下一关键帧的缓动 */
  easing: EasingSchema.default('linear'),
});
export type Keyframe = z.infer<typeof KeyframeSchema>;

export const ParamValue = z.union([z.number(), z.string(), z.boolean()]);
export type ParamValue = z.infer<typeof ParamValue>;
export const ParamsSchema = z.record(z.string(), ParamValue);
export type Params = z.infer<typeof ParamsSchema>;

export const BLEND_MODES = [
  'normal', 'darken', 'multiply', 'colorBurn', 'lighten', 'screen', 'colorDodge', 'add',
  'overlay', 'softLight', 'hardLight', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity',
] as const;
export const BlendModeSchema = z.enum(BLEND_MODES);
export type BlendMode = z.infer<typeof BlendModeSchema>;
