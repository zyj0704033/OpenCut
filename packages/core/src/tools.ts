import { z } from 'zod';
import { commandList } from './commands/registry.ts';
import { queryList } from './queries.ts';

/** 供大模型使用的工具定义；字段与 Anthropic / OpenAI / MCP 的工具格式一一对应。 */
export interface ToolDefinition { name: string; title: string; description: string; inputSchema: Record<string, unknown>; kind: 'command' | 'query' }

const toSchema = (schema: z.ZodType): Record<string, unknown> => {
  const { $schema: _, ...rest } = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  return rest;
};

let cache: ToolDefinition[] | null = null;
/** 每条可用命令和查询各一个工具 */
export function getToolDefinitions(): readonly ToolDefinition[] {
  cache ??= [
    ...queryList.map((q): ToolDefinition => ({ name: q.name, title: q.title, description: q.description, inputSchema: toSchema(q.params), kind: 'query' })),
    ...commandList.filter((c) => c.ai).map((c): ToolDefinition => ({ name: c.name, title: c.title, description: c.description, inputSchema: toSchema(c.params as z.ZodType), kind: 'command' })),
  ];
  return cache;
}

/** 批量编辑工具：一次提交多条命令，原子执行，可试运行。 */
export function getBatchTool(): ToolDefinition {
  return {
    name: 'apply_edits', title: '批量编辑', kind: 'command',
    description: '原子地执行一组编辑命令：全部成功或全部不生效，对应一次撤销。后面的命令可用 "$0.clipId" 引用第 0 条命令返回的字段。dryRun=true 只返回将发生的变化。出错时按 error.path 和 error.hint 修正后重试。',
    inputSchema: {
      type: 'object', required: ['commands'],
      properties: {
        label: { type: 'string', description: '本次修改的简短说明，显示在历史记录中' },
        dryRun: { type: 'boolean', default: false },
        commands: { type: 'array', minItems: 1, items: { type: 'object', required: ['name', 'params'], properties: { name: { type: 'string', enum: commandList.filter((c) => c.ai).map((c) => c.name) }, params: { type: 'object' } } } },
      },
    },
  };
}
