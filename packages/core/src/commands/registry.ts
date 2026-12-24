import type { z } from 'zod';
import type { CommandDef } from './define.ts';
import { clipCommands } from './clips.ts';
import { lookCommands } from './looks.ts';
import { motionCommands } from './motion.ts';
import { projectCommands } from './project.ts';
import { templateCommands } from './template.ts';
import { textCommands } from './text.ts';

/** 全部命令。新增命令只需加进对应分组数组，校验、界面类型和 AI 工具自动得到。 */
export const commandList = [...projectCommands, ...clipCommands, ...lookCommands, ...motionCommands, ...textCommands, ...templateCommands] as const;

type AnyCommand = (typeof commandList)[number];
export type CommandName = AnyCommand['name'];
type Named<N extends CommandName> = Extract<AnyCommand, { name: N }>;
/** 调用时传入的参数（有默认值的可省略） */
export type CommandInput<N extends CommandName> = z.input<Named<N>['params']>;
export type CommandResult<N extends CommandName> = Named<N> extends { execute(ctx: never, params: never): infer R } ? R : never;
/** 一次命令调用。写成分发联合，字面量会按 name 检查参数。 */
export type CommandCall = { [N in CommandName]: { name: N; params: CommandInput<N> } }[CommandName];

const byName = new Map<string, CommandDef>(commandList.map((c) => [c.name, c as unknown as CommandDef]));
export const getCommand = (name: string): CommandDef | undefined => byName.get(name);
export const commandNames = (): string[] => [...byName.keys()];

/** 便捷构造，保留精确类型：call('split_clips', { atMs: 1000 }) */
export const call = <N extends CommandName>(name: N, params: CommandInput<N>): CommandCall => ({ name, params }) as unknown as CommandCall;
