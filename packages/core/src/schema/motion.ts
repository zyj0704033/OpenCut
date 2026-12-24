import { z } from 'zod';
import { Id, Ms } from './common.ts';

/**
 * 画面分析得到的运动数据。属于素材而不是片段，因此分割、复制、裁剪片段都不必改动它。
 * - camera：镜头自身的抖动与移动，供防抖使用
 * - object：被跟踪目标的位置、大小、角度，供文字、贴纸、画中画、蒙版跟随
 */
export const MOTION_KINDS = ['camera', 'object'] as const;
export type MotionKind = (typeof MOTION_KINDS)[number];

export const MotionSchema = z.object({
  id: Id,
  kind: z.enum(MOTION_KINDS),
  assetId: Id,
  /** 目标名称，如「红色汽车」；camera 为空 */
  name: z.string().max(100).default(''),
  /** 第一个采样对应的素材时刻。第 i 个采样描述 startMs + i * stepMs 起显示的那一帧 */
  startMs: z.number().min(0),
  stepMs: z.number().min(1).max(1000),
  count: z.number().int().min(1),
  /** 每 1 秒 30 帧约 200 字节。用 motion.ts 的 encodeCamera / encodeObject 生成，勿手写 */
  data: z.string(),
  /** 仅 camera：画面切换处（素材毫秒），平滑不跨越它们 */
  cutsMs: z.array(Ms).default([]),
});
export type Motion = z.infer<typeof MotionSchema>;

/** 跟随：绑定时目标的位姿。x/y 为所在画面的归一化坐标（中心 0，边缘 ±0.5），size 为相对大小，rotation 为角度 */
export const AnchorSchema = z.object({ x: z.number(), y: z.number(), size: z.number().min(1e-6), rotation: z.number() });
export type Anchor = z.infer<typeof AnchorSchema>;

/**
 * 跟随一个已跟踪的目标，像贴在它上面一样。自身的 transform（含关键帧）仍然有效，
 * 表示「目标处于 anchor 时」的位置；目标离开 anchor 多少，画面上就跟着动多少。
 */
export const FollowSchema = z.object({
  motionId: Id,
  /** 目标所在的片段。它被分割或删除后，自动改用同一时间线上含该目标的其他片段 */
  clipId: Id,
  anchor: AnchorSchema,
  /** 随目标远近缩放 */
  scale: z.boolean().default(true),
  /** 随目标旋转 */
  rotation: z.boolean().default(false),
});
export type Follow = z.infer<typeof FollowSchema>;

/** 防抖。修正量由素材的 camera 数据实时算出 */
export const StabilizeSchema = z.object({
  /** 越大越稳，画面裁切也越多 */
  strength: z.number().min(0).max(1).default(0.5),
});
export type Stabilize = z.infer<typeof StabilizeSchema>;
