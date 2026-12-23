import type { z } from 'zod';
import type { CommandContext } from './context.ts';

export interface CommandDef<N extends string = string, S extends z.ZodType = z.ZodType, R = unknown> {
  name: N;
  /** 中文短名，用作历史记录标题 */
  title: string;
  /** 给模型和开发者看的说明 */
  description: string;
  params: S;
  /** 是否改变片段的时间位置；false 可跳过联动计算 */
  timing: boolean;
  /** 是否作为 AI 工具导出；仅界面内部数据搬运类命令为 false */
  ai: boolean;
  execute(ctx: CommandContext, params: z.output<S>): R;
}
export function defineCommand<const N extends string, S extends z.ZodType, R>(
  def: Omit<CommandDef<N, S, R>, 'timing' | 'ai'> & { timing?: boolean; ai?: boolean },
): CommandDef<N, S, R> {
  return { timing: true, ai: true, ...def };
}
