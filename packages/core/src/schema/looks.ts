import { z } from 'zod';
import { Adjust, Color, Fraction, Id, Ms, ParamsSchema } from './common.ts';
import { FollowSchema } from './motion.ts';

/** 画面变换。x/y 为中心点相对画布中心的偏移（归一化，画布边缘 ±0.5）。 */
export const TransformSchema = z.object({
  x: z.number().min(-10).max(10).default(0),
  y: z.number().min(-10).max(10).default(0),
  /** 等比缩放。画面类片段 1 = 完整放入画布（contain）；文字、贴纸 1 = 原始大小 */
  scale: z.number().min(0.01).max(50).default(1),
  /** 非等比拉伸，在 scale 之上叠乘 */
  stretchX: z.number().min(0.01).max(50).default(1),
  stretchY: z.number().min(0.01).max(50).default(1),
  /** 顺时针角度 */
  rotation: z.number().min(-36000).max(36000).default(0),
});
export type Transform = z.infer<typeof TransformSchema>;

/** 四边裁掉的比例（0..1，相对素材显示方向的宽高）；angle 为裁剪框内画面的顺时针旋转角。 */
export const CropSchema = z.object({
  left: z.number().min(0).max(0.99).default(0),
  top: z.number().min(0).max(0.99).default(0),
  right: z.number().min(0).max(0.99).default(0),
  bottom: z.number().min(0).max(0.99).default(0),
  angle: z.number().min(-45).max(45).default(0),
});
export type Crop = z.infer<typeof CropSchema>;

export const FlipSchema = z.object({ horizontal: z.boolean().default(false), vertical: z.boolean().default(false) });
export type Flip = z.infer<typeof FlipSchema>;

export const MASK_MODES = ['add', 'subtract', 'intersect', 'exclude'] as const;
export type MaskMode = (typeof MASK_MODES)[number];
export const MAX_MASKS = 8;
/** 蒙版。坐标系为裁剪后的片段画面：中心 (0,0)，边缘 ±0.5；width/height 为占画面宽高的比例。 */
export const MaskSchema = z.object({
  id: Id,
  name: z.string().max(100).default(''),
  enabled: z.boolean().default(true),
  /** 与前面各蒙版的结果如何合并：相加、相减、相交、排除重叠。计算规则见 combineMasks */
  mode: z.enum(MASK_MODES).default('add'),
  /** 资源目录中 kind=mask 的 ID，决定形状 */
  resourceId: Id,
  x: z.number().min(-5).max(5).default(0),
  y: z.number().min(-5).max(5).default(0),
  width: z.number().min(0).max(10).default(0.5),
  height: z.number().min(0).max(10).default(0.5),
  rotation: z.number().min(-36000).max(36000).default(0),
  feather: Fraction.default(0),
  /** 圆角，仅矩形类形状使用 */
  roundness: Fraction.default(0),
  invert: z.boolean().default(false),
  /** 该蒙版的作用强度 */
  opacity: Fraction.default(1),
  follow: FollowSchema.nullable().default(null),
});
export type Mask = z.infer<typeof MaskSchema>;

export const ChromaKeySchema = z.object({
  color: Color.default('#00ff00'),
  /** 强度：越大抠掉的颜色范围越广 */
  similarity: Fraction.default(0.4),
  smoothness: Fraction.default(0.1),
  /** 去溢色 */
  spill: Fraction.default(0.5),
});
export type ChromaKey = z.infer<typeof ChromaKeySchema>;

/** 智能抠像：由 MatteProvider 按素材和帧给出前景遮罩。 */
export const CutoutSchema = z.object({
  /** person 人像；foreground 自动识别主体 */
  target: z.enum(['person', 'foreground']).default('person'),
  /** 反选：保留背景 */
  invert: z.boolean().default(false),
  feather: Fraction.default(0.1),
  /** 边缘收缩(-)/扩张(+) */
  expand: z.number().min(-1).max(1).default(0),
  outline: z.object({
    style: z.enum(['solid', 'dashed', 'glow']).default('solid'),
    color: Color.default('#ffffff'),
    /** 占画面短边比例 */
    width: z.number().min(0).max(0.2).default(0.015),
  }).nullable().default(null),
});
export type Cutout = z.infer<typeof CutoutSchema>;

/**
 * 美颜美型，作用于画面中的每张人脸，0 为不变。人脸关键点由 FaceProvider 实时给出，不存入草稿。
 * smooth 至 whitenTeeth 只改颜色与质感，slimFace 至 mouth 改变形状。
 */
export const BeautySchema = z.object({
  smooth: Fraction.default(0), brighten: Fraction.default(0), rosy: Fraction.default(0),
  brightEyes: Fraction.default(0), whitenTeeth: Fraction.default(0),
  slimFace: Fraction.default(0), bigEyes: Fraction.default(0), slimNose: Fraction.default(0),
  /** 负为缩短，正为拉长 */
  chin: z.number().min(-1).max(1).default(0),
  /** 负为缩小，正为放大 */
  mouth: z.number().min(-1).max(1).default(0),
});
export type Beauty = z.infer<typeof BeautySchema>;
export const BEAUTY_SKIN = ['smooth', 'brighten', 'rosy', 'brightEyes', 'whitenTeeth'] as const;
export const BEAUTY_SHAPE = ['slimFace', 'bigEyes', 'slimNose', 'chin', 'mouth'] as const;

export const HSL_CHANNELS = ['red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'purple', 'magenta'] as const;
export type HslChannel = (typeof HSL_CHANNELS)[number];
export const HslShiftSchema = z.object({ hue: Adjust.default(0), saturation: Adjust.default(0), lightness: Adjust.default(0) });
export const HslSchema = z.object({
  red: HslShiftSchema.prefault({}), orange: HslShiftSchema.prefault({}), yellow: HslShiftSchema.prefault({}),
  green: HslShiftSchema.prefault({}), cyan: HslShiftSchema.prefault({}), blue: HslShiftSchema.prefault({}),
  purple: HslShiftSchema.prefault({}), magenta: HslShiftSchema.prefault({}),
});
export type Hsl = z.infer<typeof HslSchema>;

export const CurvePointSchema = z.object({ x: Fraction, y: Fraction });
export type CurvePoint = z.infer<typeof CurvePointSchema>;
const Curve = z.array(CurvePointSchema).min(2).max(16).default([{ x: 0, y: 0 }, { x: 1, y: 1 }]);
/** 曲线：控制点按 x 递增，点间用单调三次插值。 */
export const CurvesSchema = z.object({ luma: Curve, red: Curve, green: Curve, blue: Curve });
export type Curves = z.infer<typeof CurvesSchema>;

export const WHEELS = ['shadows', 'midtones', 'highlights', 'offset'] as const;
/** 色轮：hue 为偏向的色相角，strength 为偏移强度，luma 为该区域明暗。 */
export const WheelSchema = z.object({
  hue: z.number().min(0).max(360).default(0),
  strength: z.number().min(0).max(100).default(0),
  luma: Adjust.default(0),
});
export const WheelsSchema = z.object({
  shadows: WheelSchema.prefault({}), midtones: WheelSchema.prefault({}),
  highlights: WheelSchema.prefault({}), offset: WheelSchema.prefault({}),
});
export type Wheels = z.infer<typeof WheelsSchema>;

export const BASIC_ADJUSTMENTS = [
  'temperature', 'tint', 'saturation', 'vibrance', 'brightness', 'contrast', 'exposure',
  'highlights', 'shadows', 'whites', 'blacks', 'fade', 'sharpen', 'clarity', 'grain', 'vignette',
] as const;
/** 调节。整体为 null 表示未调色；hsl/curves/wheels/lut 按需出现。 */
export const ColorAdjustSchema = z.object({
  temperature: Adjust.default(0), tint: Adjust.default(0), saturation: Adjust.default(0), vibrance: Adjust.default(0),
  brightness: Adjust.default(0), contrast: Adjust.default(0), exposure: Adjust.default(0),
  highlights: Adjust.default(0), shadows: Adjust.default(0), whites: Adjust.default(0), blacks: Adjust.default(0),
  fade: Adjust.default(0), sharpen: Adjust.default(0), clarity: Adjust.default(0),
  grain: Adjust.default(0), vignette: Adjust.default(0),
  hsl: HslSchema.nullable().default(null),
  curves: CurvesSchema.nullable().default(null),
  wheels: WheelsSchema.nullable().default(null),
  /** .cube LUT，assetId 指向 type=lut 的素材 */
  lut: z.object({ assetId: Id, intensity: Fraction.default(1) }).nullable().default(null),
});
export type ColorAdjust = z.infer<typeof ColorAdjustSchema>;

export const FilterRefSchema = z.object({ resourceId: Id, intensity: Fraction.default(1) });
export type FilterRef = z.infer<typeof FilterRefSchema>;

/** 挂在片段上的特效，按数组顺序依次作用。params 的键由资源目录定义。 */
export const EffectSchema = z.object({
  id: Id, resourceId: Id, enabled: z.boolean().default(true), params: ParamsSchema.default({}),
});
export type Effect = z.infer<typeof EffectSchema>;

export const AnimationRefSchema = z.object({
  resourceId: Id,
  /** 入场/出场为动画总时长；循环动画为一个周期的时长 */
  durationMs: Ms.min(1).default(500),
  params: ParamsSchema.default({}),
});
export type AnimationRef = z.infer<typeof AnimationRefSchema>;
export const ANIMATION_SLOTS = ['in', 'out', 'loop'] as const;
export type AnimationSlot = (typeof ANIMATION_SLOTS)[number];
export const AnimationsSchema = z.object({
  in: AnimationRefSchema.nullable().default(null),
  out: AnimationRefSchema.nullable().default(null),
  /** 贯穿片段的循环动画；画面片段界面上称「组合动画」 */
  loop: AnimationRefSchema.nullable().default(null),
});
export type Animations = z.infer<typeof AnimationsSchema>;

/** 转场挂在前一个片段上，作用于它与紧邻的下一个片段之间，以剪切点为中心，不改变总时长。 */
export const TransitionSchema = z.object({
  id: Id, resourceId: Id, durationMs: Ms.min(1), params: ParamsSchema.default({}),
  /** 两段原声在转场期间交叉淡化；false 为在剪切点直接切换 */
  audioCrossfade: z.boolean().default(true),
});
export type Transition = z.infer<typeof TransitionSchema>;

export const BackgroundSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('color'), color: Color.default('#000000') }),
  /** 用主轨画面放大模糊填充 */
  z.object({ type: z.literal('blur'), amount: Fraction.default(0.5) }),
  z.object({ type: z.literal('image'), assetId: Id }),
]);
export type Background = z.infer<typeof BackgroundSchema>;
