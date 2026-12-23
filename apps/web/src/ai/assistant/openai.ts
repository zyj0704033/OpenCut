import type { Connection } from '../settings.ts';
import { NETWORK_HINT, ProviderError, explain, type ChatProvider, type Message, type ToolCall, type Turn, type TurnRequest } from './types.ts';

interface Delta { role?: string; content?: string | null; reasoning_content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }
interface Chunk { choices?: { delta?: Delta; message?: Delta; finish_reason?: string | null }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } | null; error?: { message?: string } | string }

/** 不接受图片的模型：发一次失败后记住，之后改为只发文字 */
const textOnly = new Set<string>();

const assistantMessage = (text: string, calls: readonly ToolCall[], extra: object = {}) => ({
  role: 'assistant', content: text || (calls.length ? null : ''), ...extra,
  ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })) } : {}),
});
function toWire(system: string, messages: readonly Message[], images: boolean): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') out.push(m.raw?.kind === 'openai' ? m.raw.message : assistantMessage(m.text, m.calls));
    else {
      for (const r of m.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.content + (r.images?.length && !images ? '\n（当前模型不能看图，请依据时间线与文稿判断）' : '') });
      // 工具消息只能是文字，画面放进紧随其后的用户消息
      const pictures = images ? m.results.flatMap((r) => r.images ?? []) : [];
      if (pictures.length) out.push({ role: 'user', content: [{ type: 'text', text: '以上工具返回的画面，按顺序：' }, ...pictures.map((p) => ({ type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.base64}` } }))] });
    }
  }
  return out;
}

/** 逐条取出 SSE 的 data 内容 */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.pipeThrough(new TextDecoderStream() as unknown as ReadableWritablePair<string, Uint8Array>).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? '\n\n' : value;
      const lines = buffer.split(/\r\n|\n|\r/);
      buffer = lines.pop()!;
      for (const line of lines) if (line.startsWith('data:')) yield line.slice(5).trim();
      if (done) return;
    }
  } finally { await reader.cancel().catch(() => undefined); }
}

/** 兼容 OpenAI Chat Completions 的接口：DeepSeek、OpenAI、通义、Kimi、Ollama、各类网关 */
export class OpenAiProvider implements ChatProvider {
  private readonly c: Connection;
  constructor(connection: Connection) { this.c = connection; }

  private async request(path: string, init: RequestInit): Promise<Response> {
    let r: Response;
    try {
      r = await fetch(`${this.c.baseUrl.trim().replace(/\/+$/, '')}${path}`, { ...init, headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(this.c.apiKey ? { Authorization: `Bearer ${this.c.apiKey.trim()}` } : {}) } });
    } catch (e) { if (init.signal?.aborted) throw e; throw new ProviderError(NETWORK_HINT); }
    if (r.ok) return r;
    const text = await r.text().catch(() => '');
    let detail = text.startsWith('<') ? '' : text;
    try { const j = JSON.parse(text) as Chunk & { message?: string }; detail = (typeof j.error === 'string' ? j.error : j.error?.message) ?? j.message ?? text; } catch { /* 不是 JSON 时直接用原文 */ }
    throw new ProviderError(explain(r.status, detail), r.status);
  }

  async turn(request: TurnRequest): Promise<Turn> {
    const key = `${this.c.baseUrl}|${this.c.model}`, hasImages = request.messages.some((m) => m.role === 'tool' && m.results.some((r) => r.images?.length));
    const send = (images: boolean) => this.request('/chat/completions', {
      method: 'POST', signal: request.signal,
      body: JSON.stringify({
        model: this.c.model, stream: true, stream_options: { include_usage: true }, messages: toWire(request.system, request.messages, images),
        ...(request.tools.length ? { tools: request.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })) } : {}),
      }),
    });
    let r: Response;
    try { r = await send(hasImages && !textOnly.has(key)); } catch (e) {
      if (!(e instanceof ProviderError) || ![400, 415, 422].includes(e.status) || !hasImages || textOnly.has(key)) throw e;
      r = await send(false);
      textOnly.add(key);
    }
    return this.collect(r, request);
  }

  private async collect(r: Response, request: TurnRequest): Promise<Turn> {
    let text = '', thinking = '', finish: string | null = null, usage: Turn['usage'];
    const calls: ToolCall[] = [];
    const take = (chunk: Chunk) => {
      if (chunk.error) throw new ProviderError(`模型服务出错：${typeof chunk.error === 'string' ? chunk.error : chunk.error.message ?? ''}`);
      if (chunk.usage) usage = { input: chunk.usage.prompt_tokens ?? 0, output: chunk.usage.completion_tokens ?? 0 };
      const choice = chunk.choices?.[0];
      if (!choice) return;
      const d = choice.delta ?? choice.message ?? {};
      if (d.reasoning_content) { thinking += d.reasoning_content; request.onThinking(); }
      if (d.content) { text += d.content; request.onText(d.content); }
      for (const [i, t] of (d.tool_calls ?? []).entries()) {
        // 有的服务不给 index，此时带 id 的视为新调用，否则接在最后一个上
        const at = t.index ?? (t.id && !calls.some((c) => c.id === t.id) ? calls.length : Math.max(0, choice.delta ? calls.length - 1 : i));
        const call = (calls[at] ??= { id: '', name: '', args: '' });
        if (t.id) call.id = t.id;
        if (t.function?.name) call.name += t.function.name;
        if (t.function?.arguments) call.args += t.function.arguments;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    };
    if (r.headers.get('content-type')?.includes('json')) take((await r.json()) as Chunk);
    else for await (const data of readEvents(r.body!)) { if (data === '[DONE]') break; if (data) take(JSON.parse(data) as Chunk); }
    request.signal.throwIfAborted();
    const complete = calls.filter((c) => c?.name).map((c, i) => ({ ...c, id: c.id || `call_${Date.now().toString(36)}_${i}` }));
    if (finish === null && !text && !complete.length) throw new ProviderError('模型服务没有返回内容，连接可能中断，请重试');
    return {
      text, calls: complete, ...(usage ? { usage } : {}),
      stop: finish === 'length' ? 'length' : finish === 'content_filter' ? 'refusal' : complete.length ? 'tools' : 'end',
      // 带思考的模型要求在同一轮工具调用中带回思考内容
      raw: { kind: 'openai', message: assistantMessage(text, complete, thinking && complete.length ? { reasoning_content: thinking } : {}) },
    };
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    const r = await this.request('/models', { method: 'GET', ...(signal ? { signal } : {}) });
    const j = (await r.json()) as { data?: { id: string }[] };
    return (j.data ?? []).map((m) => m.id).sort();
  }
}
