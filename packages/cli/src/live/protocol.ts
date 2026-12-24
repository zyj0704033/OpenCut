/** 本地智能体与打开着的网页之间的约定。智能体 ─HTTP→ 本机服务 ─WebSocket→ 网页 */
export const LIVE_PATH = '/api/live/';

export interface PageState {
  /** 正在编辑的草稿；在首页时为 null */
  projectId: string | null;
  name: string;
  /** 用户是否允许本地智能体操作 */
  enabled: boolean;
  /** 用户最近一次看这个窗口的时间，开着多个窗口时用来判断指的是哪一个 */
  activeAtMs: number;
}
/** 经本机服务传给网页的文件。内容用 GET /api/live/file/<id> 读取，或 PUT 写回 */
export interface LiveFile { id: string; name: string }
export interface LiveCall {
  id: string;
  /** 同一个智能体会话的标识，据此判断它看到的内容是否过时 */
  session: string;
  /** 智能体名称，如 claude-code */
  agent: string;
  tool: string;
  args: Record<string, unknown>;
  /** 智能体锁定的草稿；null 为还没有锁定 */
  draft: string | null;
  files: LiveFile[];
}
export interface LiveReply { content: string; isError: boolean; images?: { mediaType: string; base64: string }[]; /** 这次操作的草稿，智能体之后只操作它 */ bind?: string }
/** 不针对某份草稿的工具，其余工具只在锁定的草稿上执行 */
export const FREE_TOOLS: readonly string[] = ['list_smart_tools', 'list_browser_drafts', 'open_draft', 'create_draft', 'wait_task'];
export const taskIdOf = (callId: string): string => `task_${callId.slice(0, 8)}`;
/** 网页据此给出接入命令 */
export interface LiveInfo { root: string; windows: boolean }

export type ToPage = { type: 'hello'; info: LiveInfo } | { type: 'call'; call: LiveCall } | { type: 'overdue'; /** 等得较久，先回复进展 */ id: string };
export type FromPage = { type: 'state'; state: PageState } | { type: 'reply'; id: string; reply: LiveReply };

export interface AgentRequest { session: string; agent: string; tool: string; args: Record<string, unknown>; /** 只操作这份草稿；缺省为用户最近在看的 */ draft?: string; /** 供网页读取的本机文件 */ read?: string[]; /** 网页要写入的本机文件 */ write?: string }
export interface LiveStatus { url: string; pages: PageState[] }
/** 本机服务启动后写入用户目录，智能体据此找到它 */
export interface LiveEndpoint { port: number; token: string; pid: number }
