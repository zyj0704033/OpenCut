import type { Connection } from '../settings.ts';
import { aiFetch, networkHint } from '../net.ts';
import { INTERRUPTED, ProviderError, explain, type ChatProvider, type ImagePart, type Message, type ToolCall, type Turn, type TurnRequest } from './types.ts';

interface Delta { role?: string; content?: string | null; reasoning_content?: string | null; tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[] }
interface Chunk { choices?: { delta?: Delta; message?: Delta; finish_reason?: string | null }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } | null; error?: { message?: string } | string }

/** 不接受图片的模型：发一次失败后记住，之后改为只发文字 */
const textOnly = new Set<string>();

const picture = (p: ImagePart) => ({ type: 'image_url', image_url: { url: `data:${p.mediaType};base64,${p.base64}` } });
const assistantMessage = (text: string, calls: readonly ToolCall[], extra: object = {}) => ({
  role: 'assistant', content: text || (calls.length ? null : ''), ...extra,
  ...(calls.length ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' } })) } : {}),
});
function toWire(system: string, messages: readonly Message[], images: boolean): unknown[] {
  const out: unknown[] = [{ role: 'system', content: system }];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: images && m.images?.length ? [...m.images.map(picture), { type: 'text', text: m.text }] : m.text });
    else if (m.role === 'assistant') out.push(m.raw?.kind === 'openai' ? m.raw.message : assistantMessage(m.text, m.calls));
    else {
      for (const r of m.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.content + (r.images?.length && !images ? '\n（当前模型不能看图，请依据时间线与文稿判断）' : '') });
      // 工具消息只能是文字，画面放进紧随其后的用户消息
      const pictures = images ? m.results.flatMap((r) => r.images ?? []) : [];
      if (pictures.length) out.push({ role: 'user', content: [{ type: 'text', text: '以上工具返回的画面，按顺序：' }, ...pictures.map(picture)] });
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

  private async request(path: string, init: RequestInit, onRetry?: (message: string) => void): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      let r: Response;
      try {
        r = await aiFetch(`${this.c.baseUrl.trim().replace(/\/+$/, '')}${path}`, { ...init, headers: { ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(this.c.apiKey ? { Authorization: `Bearer ${this.c.apiKey.trim()}` } : {}) } });
      } catch (e) { if (init.signal?.aborted) throw e; throw new ProviderError(await networkHint(this.c.baseUrl)); }
      if (r.ok) return r;
      const text = await r.text().catch(() => '');
      let detail = text.startsWith('<') ? '' : text;
      try { const j = JSON.parse(text) as Chunk & { message?: string }; detail = (typeof j.error === 'string' ? j.error : j.error?.message) ?? j.message ?? text; } catch { /* 不是 JSON 时直接用原文 */ }
      // 限流和服务端临时故障等一等再试；余额用尽也是 429，重试没有意义
      if (attempt >= 2 || !(r.status === 429 || r.status >= 500) || /quota|balance|billing|余额|额度|欠费/i.test(detail)) throw new ProviderError(explain(r.status, detail), r.status, { detail });
      const wait = Math.min(30, Number(r.headers.get('retry-after')) || 2 * 3 ** attempt);
      onRetry?.(`模型服务繁忙，${wait} 秒后自动重试`);
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, wait * 1000);
        init.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('已取消', 'AbortError')); }, { once: true });
      });
    }
  }

  async turn(request: TurnRequest): Promise<Turn> {
    const key = `${this.c.baseUrl}|${this.c.model}`, hasImages = request.messages.some((m) => (m.role === 'tool' ? m.results.some((r) => r.images?.length) : m.role === 'user' && m.images?.length));
    const send = (images: boolean) => this.request('/chat/completions', {
      method: 'POST', signal: request.signal,
      body: JSON.stringify({
        model: this.c.model, stream: true, stream_options: { include_usage: true }, messages: toWire(request.system, request.messages, images),
        ...(request.tools.length ? { tools: request.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } })) } : {}),
      }),
    }, request.onRetry);
    let r: Response;
    try { r = await send(hasImages && !textOnly.has(key)); } catch (e) {
      if (!(e instanceof ProviderError) || ![400, 415, 422].includes(e.status) || !hasImages || textOnly.has(key)) throw e;
      r = await send(false);
      textOnly.add(key);
    }
    return this.collect(r, request);
  }

  private async collect(r: Response, request: TurnRequest): Promise<Turn> {
    let text = '', thinking = '', finish: string | null = null, closed = false, usage: Turn['usage'];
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
    try {
      if (r.headers.get('content-type')?.includes('json')) { take((await r.json()) as Chunk); closed = true; }
      else for await (const data of readEvents(r.body!)) { if (data === '[DONE]') { closed = true; break; } if (data) take(JSON.parse(data) as Chunk); }
    } catch (e) {
      request.signal.throwIfAborted();
      throw e instanceof ProviderError ? e : new ProviderError(INTERRUPTED, 0, { interrupted: true });
    }
    request.signal.throwIfAborted();
    const complete = calls.filter((c) => c?.name).map((c, i) => ({ ...c, id: c.id || `call_${Date.now().toString(36)}_${i}` }));
    // 既没有结束原因也没有结束标记，就是断在了半路，参数可能不完整
    if (finish === null && !closed) throw new ProviderError(INTERRUPTED, 0, { interrupted: true });
    if (!text && !complete.length && finish !== 'length' && finish !== 'content_filter') throw new ProviderError('模型服务返回了空内容，请重试或换一个模型');
    return {
      text, calls: complete, ...(usage ? { usage } : {}),
      stop: finish === 'length' ? 'length' : finish === 'content_filter' ? 'refusal' : complete.length ? 'tools' : 'end',
      // DeepSeek、Kimi 等要求把每一轮的思考内容原样带回，包括没有调用工具的轮次
      raw: { kind: 'openai', message: assistantMessage(text, complete, thinking ? { reasoning_content: thinking } : {}) },
    };
  }

  async listModels(signal?: AbortSignal): Promise<string[]> {
    const r = await this.request('/models', { method: 'GET', ...(signal ? { signal } : {}) });
    const j = (await r.json()) as { data?: { id: string }[] };
    return (j.data ?? []).map((m) => m.id).sort();
  }
}
