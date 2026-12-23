import { z } from 'zod';
import { Id, TextStylePatchSchema, TextStyleSchema, type TextBody, type TextClip, type TextStyle, type TextStylePatch } from '../schema/index.ts';
import type { CommandContext } from './context.ts';

/** 新建文字时的公共参数 */
export const TextInput = z.object({
  content: z.string().max(5000).optional().describe('文字内容，\\n 换行'),
  style: TextStylePatchSchema.optional().describe('字号为画布短边百分比，其余长度以字号倍数计'),
  presetId: Id.optional().describe('花字预设 ID（kind=textStyle），先套用预设再叠加 style'),
  templateId: Id.optional().describe('文字模板 ID（kind=textTemplate）'),
  templateSlots: z.array(z.string()).optional().describe('模板内各处文字，缺省用模板自带文案'),
  x: z.number().min(-10).max(10).optional().describe('中心横坐标，画布边缘 ±0.5'),
  y: z.number().min(-10).max(10).optional(),
  scale: z.number().min(0.01).max(50).optional(),
  rotation: z.number().optional(),
});
export type TextInput = z.infer<typeof TextInput>;

export function resolveStyle(ctx: CommandContext, base: TextStyle, patch: TextStylePatch | undefined, presetId: string | undefined, path = ''): TextStyle {
  const at = (key: string) => (path ? `${path}.${key}` : key);
  const preset = presetId === undefined ? undefined : ctx.resource('textStyle', presetId, at('presetId'));
  if (patch?.fontId !== undefined) checkFont(ctx, patch.fontId, at('style.fontId'));
  return { ...base, ...preset?.style, ...(preset ? { presetId: preset.id } : {}), ...patch };
}
/** 字体可以是内置字体资源或用户导入的字体素材 */
export function checkFont(ctx: CommandContext, id: string, path: string): void {
  if (ctx.draft.assets[id]?.type !== 'font') ctx.resource('font', id, path);
}
export function textBody(ctx: CommandContext, input: TextInput, path = ''): TextBody {
  const at = (key: string) => (path ? `${path}.${key}` : key);
  const template = input.templateId === undefined ? null : ctx.resource('textTemplate', input.templateId, at('templateId'));
  return {
    content: input.content ?? template?.slots[0]?.default ?? '默认文本',
    style: resolveStyle(ctx, TextStyleSchema.parse({}), input.style, input.presetId, path),
    runs: [],
    template: template && { resourceId: template.id, slots: template.slots.map((s, i) => input.templateSlots?.[i] ?? (i === 0 ? input.content : undefined) ?? s.default), params: {} },
  };
}
export function applyTextInput(clip: TextClip, input: TextInput): void {
  for (const key of ['x', 'y', 'scale', 'rotation'] as const) if (input[key] !== undefined) clip.transform[key] = input[key];
}
