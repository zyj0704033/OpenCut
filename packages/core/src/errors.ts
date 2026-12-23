export const ERROR_CODES = [
  'UNKNOWN_COMMAND',   // 命令名不存在
  'INVALID_PARAMS',    // 参数不符合 schema
  'NOT_FOUND',         // 引用的片段/轨道/素材等不存在
  'UNKNOWN_RESOURCE',  // 资源目录中没有该 ID，或类型不对
  'TYPE_MISMATCH',     // 对象类型不支持该操作
  'OUT_OF_RANGE',      // 数值或时间超出允许范围
  'OVERLAP',           // 位置被占用且要求不冲突
  'LOCKED',            // 轨道已锁定
  'IN_USE',            // 仍被引用，不能删除
  'NO_CHANGE',         // 没有可执行的内容
  'INVALID_RESULT',    // 执行结果违反草稿约束（命令自身缺陷）
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface CommandIssue {
  code: ErrorCode;
  message: string;
  /** 出错位置，如 commands[1].params.clipIds[0] */
  path: string;
  /** 如何改正，供模型重试 */
  hint?: string;
  /** 批次中的命令序号 */
  commandIndex?: number;
  command?: string;
}
export class CommandError extends Error implements CommandIssue {
  code: ErrorCode; path: string; hint?: string; commandIndex?: number; command?: string;
  constructor(code: ErrorCode, message: string, path = '', hint?: string) {
    super(message);
    this.name = 'CommandError';
    this.code = code; this.path = path;
    if (hint !== undefined) this.hint = hint;
  }
  toJSON(): CommandIssue {
    return { code: this.code, message: this.message, path: this.path, hint: this.hint, commandIndex: this.commandIndex, command: this.command };
  }
}
