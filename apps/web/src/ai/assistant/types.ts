/** 与服务商无关的对话结构。历史只追加、不改写：既利于缓存，也是带思考内容的模型的要求 */
export interface ToolSpec { name: string; description: string; inputSchema: Record<string, unknown> }
export interface ToolCall { id: string; name: string; /** 模型给出的原始 JSON 文本 */ args: string }
export interface ImagePart { mediaType: 'image/jpeg' | 'image/png'; base64: string }
export interface ToolOutcome { id: string; name: string; content: string; isError: boolean; images?: ImagePart[] }
export type Message =
  | { role: 'user'; text: string }
  | { role: 'assistant'; text: string; calls: ToolCall[]; /** 服务商原始消息，同一类接口下次请求原样带回；没有时由 text 与 calls 生成 */ raw: { kind: 'openai' | 'anthropic'; message: unknown } | null }
  | { role: 'tool'; results: ToolOutcome[] };

export interface TurnRequest {
  system: string;
  tools: readonly ToolSpec[];
  messages: readonly Message[];
  signal: AbortSignal;
  onText(delta: string): void;
  onThinking(): void;
}
export type StopReason = 'end' | 'tools' | 'length' | 'refusal';
export interface Turn { text: string; calls: ToolCall[]; stop: StopReason; raw: Extract<Message, { role: 'assistant' }>['raw']; usage?: { input: number; output: number } }
export interface ChatProvider {
  turn(request: TurnRequest): Promise<Turn>;
  listModels(signal?: AbortSignal): Promise<string[]>;
}
/** 可直接展示的接口错误 */
export class ProviderError extends Error {
  override name = 'ProviderError';
  readonly status: number;
  constructor(message: string, status = 0) { super(message); this.status = status; }
}
/** 状态码 → 中文说明，附上服务商给出的原因 */
export function explain(status: number, detail: string): string {
  const reason = detail ? `（${detail.slice(0, 300)}）` : '';
  if (status === 401 || status === 403) return `密钥无效或没有权限，请检查 AI 设置${reason}`;
  if (status === 402) return `账户余额不足${reason}`;
  if (status === 404) return `接口地址或模型名称不正确${reason}`;
  if (status === 429) return `请求太频繁或额度用尽，请稍后再试${reason}`;
  if (status >= 500) return `服务暂时不可用，请稍后再试${reason}`;
  return `请求被拒绝${reason}`;
}
export const NETWORK_HINT = '连不上模型服务。请检查网络和接口地址；如果地址无误，可能是该服务不允许浏览器直接访问，可用随附的本地转发：npx opencut proxy --target <接口地址>';
