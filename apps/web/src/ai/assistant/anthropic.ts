import Anthropic from '@anthropic-ai/sdk';
import type { Connection } from '../settings.ts';
import { NETWORK_HINT, ProviderError, explain, type ChatProvider, type Message, type Turn, type TurnRequest } from './types.ts';

const OFFICIAL = 'api.anthropic.com';
const CACHE = { type: 'ephemeral' } as const;

const parse = (args: string): unknown => { try { return JSON.parse(args || '{}'); } catch { return {}; } };

function toWire(messages: readonly Message[]): Anthropic.MessageParam[] {
  return messages.map((m, i): Anthropic.MessageParam => {
    // 缓存断点放在最后一条：每轮只为新增内容付全价
    const mark = i === messages.length - 1 ? { cache_control: CACHE } : {};
    if (m.role === 'user') return { role: 'user', content: [{ type: 'text', text: m.text, ...mark }] };
    if (m.role === 'assistant') return { role: 'assistant', content: m.raw?.kind === 'anthropic' ? (m.raw.message as Anthropic.ContentBlockParam[]) : [...(m.text ? [{ type: 'text' as const, text: m.text }] : []), ...m.calls.map((c): Anthropic.ToolUseBlockParam => ({ type: 'tool_use', id: c.id, name: c.name, input: parse(c.args) }))] };
    return {
      role: 'user', content: m.results.map((r, k): Anthropic.ToolResultBlockParam => ({
        type: 'tool_result', tool_use_id: r.id, is_error: r.isError, ...(k === m.results.length - 1 ? mark : {}),
        content: [{ type: 'text', text: r.content || '（无返回）' }, ...(r.images ?? []).map((p): Anthropic.ImageBlockParam => ({ type: 'image', source: { type: 'base64', media_type: p.mediaType, data: p.base64 } }))],
      })),
    };
  });
}

export class AnthropicProvider implements ChatProvider {
  private readonly client: Anthropic;
  private readonly model: string;
  private readonly official: boolean;
  constructor(c: Connection) {
    const baseURL = c.baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '');
    this.model = c.model;
    this.official = new URL(baseURL).hostname === OFFICIAL;
    // 密钥由用户自己填写、只存在本机，因此可以从浏览器直接访问
    const apiKey = c.apiKey.trim() || 'local';
    // SDK 用 Authorization 传密钥，而不少兼容网关只认 x-api-key
    this.client = new Anthropic({ apiKey, baseURL, dangerouslyAllowBrowser: true, maxRetries: 2, ...(this.official ? {} : { defaultHeaders: { 'x-api-key': apiKey } }) });
  }

  async turn(request: TurnRequest): Promise<Turn> {
    try {
      const stream = this.client.messages.stream({
        model: this.model, max_tokens: 32000,
        system: [{ type: 'text', text: request.system, cache_control: CACHE }],
        messages: toWire(request.messages),
        // 参数边生成边传，长批次编辑不会长时间没有动静；转发网关不一定支持该字段
        tools: request.tools.map((t): Anthropic.Tool => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Anthropic.Tool.InputSchema, ...(this.official ? { eager_input_streaming: true } : {}) })),
      }, { signal: request.signal });
      stream.on('text', (delta) => request.onText(delta));
      stream.on('streamEvent', (e) => { if (e.type === 'content_block_start' && e.content_block.type === 'thinking') request.onThinking(); });
      const message = await stream.finalMessage();
      const calls = message.content.flatMap((b) => (b.type === 'tool_use' ? [{ id: b.id, name: b.name, args: JSON.stringify(b.input ?? {}) }] : []));
      const reason = message.stop_reason as string | null;
      return {
        text: message.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join(''), calls, raw: { kind: 'anthropic', message: message.content },
        usage: { input: message.usage.input_tokens + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0), output: message.usage.output_tokens },
        stop: reason === 'tool_use' ? 'tools' : reason === 'max_tokens' ? 'length' : reason === 'refusal' ? 'refusal' : 'end',
      };
    } catch (e) { throw this.translate(e, request.signal); }
  }
  private translate(e: unknown, signal?: AbortSignal): unknown {
    if (signal?.aborted || e instanceof Anthropic.APIUserAbortError) return new DOMException('已取消', 'AbortError');
    if (e instanceof Anthropic.APIConnectionError) return new ProviderError(NETWORK_HINT);
    if (e instanceof Anthropic.APIError) return new ProviderError(explain(e.status ?? 0, (e.error as { error?: { message?: string } } | undefined)?.error?.message ?? e.message), e.status);
    return e;
  }
  async listModels(signal?: AbortSignal): Promise<string[]> {
    try {
      const out: string[] = [];
      for await (const m of this.client.models.list({ limit: 100 }, signal ? { signal } : {})) out.push(m.id);
      return out;
    } catch (e) { throw this.translate(e, signal); }
  }
}
