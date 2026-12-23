import type { RenderOptions } from '@/contracts';
import { services } from '@/app/services.ts';

let current: RenderOptions = {};
/** 预览渲染选项有多个来源（编辑文字、对比原图），合并后一次生效 */
export function patchRenderOptions(patch: Partial<Record<keyof RenderOptions, RenderOptions[keyof RenderOptions] | undefined>>): void {
  const next = { ...current, ...patch } as RenderOptions;
  for (const k of Object.keys(next) as (keyof RenderOptions)[]) if (next[k] === undefined) delete next[k];
  current = next;
  services().media.player.setRenderOptions(current);
}
