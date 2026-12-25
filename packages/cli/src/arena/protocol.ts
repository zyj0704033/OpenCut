/** 评测页面与本机服务之间的约定。只接受本机、同源的页面 */
export const ARENA_PATH = '/api/arena/';

export type AgentKind = 'claude' | 'codex' | 'other';
/** default 为该版本自己的默认方式。早期版本没有 --edit 参数，不是 default 时不能选它们 */
export type EditChoice = 'default' | 'code' | 'tools' | 'both';

/** GET agents：本机装了哪些命令 */
export interface AgentInfo { kind: Exclude<AgentKind, 'other'>; installed: boolean; version: string | null }

/** GET versions：可以拿来比较的 OpenCut 版本。第一项总是当前代码 */
export interface VersionInfo {
  /** 当前代码为 'current'，其余为完整提交号 */
  id: string;
  /** 当前代码所在的提交；与 id 不同时用于记录成绩 */
  commit: string;
  /** 当前代码里还没提交的修改的指纹，改动不同则不同；没有修改时为空 */
  changes: string;
  /** 指向它的标签与分支，如 before-code-editing */
  names: string[];
  /** 有标签指向它 */
  tagged: boolean;
  /** 列表里属于它的历史的版本，新的在前。不在其中的是另外的分支，不能算「上一版」 */
  before: string[];
  /** 提交说明第一行 */
  title: string;
  dateMs: number;
  /** 支持 --edit */
  editChoices: EditChoice[];
}

/** POST freeze，内容为 {}：开始一轮时把此刻的代码存成固定的一份，返回它的 VersionInfo。整轮都用它，边跑边改代码也不会混在一起 */
export const frozenId = ({ commit, changes }: Pick<VersionInfo, 'commit' | 'changes'>): string => (!commit ? 'current' : changes ? `${commit}+${changes}` : commit);

/** 评测用的草稿：选手的（trial_）与题目的（case_） */
export const isArenaDraft = (id: string): boolean => /^(trial|case)_/.test(id);

export interface RunRequest {
  agent: Exclude<AgentKind, 'other'>;
  /** 空字符串为该 Agent 的默认模型 */
  model: string;
  /** 提交号；带有未提交修改的代码为 frozenId；不是 Git 仓库时为 'current'，直接用此刻的代码 */
  version: string;
  edit: EditChoice;
  /** 只操作这份草稿 */
  draftId: string;
  draftName: string;
  /** 用户的要求原文；完整提示词由服务拼好，保证各选手一致 */
  prompt: string;
}
/** POST launch，内容为 RunRequest（agent 可以是 'other'）：供手动运行 */
export interface LaunchInfo {
  /** 在终端里粘贴即可运行；other 没有 */
  command: string | null;
  /** MCP 服务的启动命令 */
  mcp: { command: string; args: string[] };
  /** 完整提示词 */
  prompt: string;
}

/** POST run：以 NDJSON 逐行返回。页面断开连接即终止该 Agent */
export type RunEvent =
  | { type: 'started'; atMs: number }
  /** 调用了一个工具。detail 为一句话说明 */
  | { type: 'call'; tool: string; detail: string }
  | { type: 'call_failed'; tool: string; message: string }
  /** Agent 说的话 */
  | { type: 'say'; text: string }
  | { type: 'done'; metrics: RunMetrics }
  | { type: 'failed'; message: string; hint?: string; metrics?: RunMetrics };

/** 取不到的为 null，不要填 0 */
export interface RunMetrics { seconds: number; calls: number; errors: number; inputTokens: number | null; outputTokens: number | null; /** 美元，折合 */ cost: number | null; /** 实际使用的模型 */ model: string | null; /** Agent 最后说的话 */ summary: string }
