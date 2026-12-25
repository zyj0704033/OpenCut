import { z } from 'zod';

/** 参数的值：文字、数值、开关、颜色 #RRGGBB、毫秒，或数据表（每行为 列名 → 值） */
const Cell = z.union([z.string().max(200), z.number()]);
export const GraphicValueSchema = z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.record(z.string().max(40), Cell)).max(100)]);
export type GraphicValue = z.infer<typeof GraphicValueSchema>;

/** 开放给用户调整的参数。key 对应传给 Remotion 组件的同名属性 */
export const GraphicParamSchema = z.object({
  key: z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,39}$/),
  label: z.string().min(1).max(40),
  type: z.enum(['text', 'number', 'boolean', 'color', 'select', 'time', 'table']),
  min: z.number().optional(), max: z.number().optional(), step: z.number().positive().optional(),
  /** 数值后显示的单位 */
  unit: z.string().max(12).optional(),
  options: z.array(z.object({ value: z.string().max(80), label: z.string().max(40) })).max(30).optional(),
  /** table 的列 */
  columns: z.array(z.object({ key: z.string().max(40), label: z.string().max(40), type: z.enum(['text', 'number', 'color']) })).max(8).optional(),
  /** time：值为相对片段开头的毫秒。anchor 记住它对应素材里的哪一刻，剪辑变动后据此重新对齐 */
  anchor: z.object({ assetId: z.string(), sourceMs: z.number().int().min(0), text: z.string().max(80) }).optional(),
});
export type GraphicParam = z.infer<typeof GraphicParamSchema>;

/** 单个文件与全部源码的大小上限（字符） */
export const GRAPHIC_LIMITS = { files: 24, file: 200_000, total: 600_000 };
/** 源码的相对路径：只能是文本文件，不能离开自己的文件夹 */
export const GraphicPathSchema = z.string().max(120).regex(/^(?!.*(?:^|\/)\.)[A-Za-z0-9_\-./]+\.(tsx|ts|css|json|svg)$/);

/** 素材由代码渲染而来时附带的内容 */
export const GraphicSchema = z.object({
  engine: z.literal('remotion'),
  /** 渲染时用的 Remotion 版本 */
  engineVersion: z.string().max(40).default(''),
  /** 相对路径 → 内容。入口固定为 index.tsx，默认导出组件，接收 props */
  files: z.record(GraphicPathSchema, z.string().max(GRAPHIC_LIMITS.file)).refine((f) => 'index.tsx' in f, '缺少 index.tsx')
    .refine((f) => Object.keys(f).length <= GRAPHIC_LIMITS.files && Object.values(f).reduce((n, s) => n + s.length, 0) <= GRAPHIC_LIMITS.total, '源码过大'),
  props: z.record(z.string(), GraphicValueSchema).default({}),
  params: z.array(GraphicParamSchema).max(40).default([]),
  /** 渲染设置 */
  width: z.number().int().min(16).max(7680), height: z.number().int().min(16).max(7680),
  fps: z.number().min(1).max(120), durationMs: z.number().int().min(1).max(600_000),
});
export type Graphic = z.infer<typeof GraphicSchema>;
