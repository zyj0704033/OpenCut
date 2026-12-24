import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockReply { text?: string; thinking?: string; calls?: { name: string; args: unknown }[]; /** 返回错误状态 */ status?: number; /** 参数原样发送，用于模拟坏 JSON */ rawArgs?: string; /** 每段之间的间隔 */ delayMs?: number; /** 发完这么多段就断开连接 */ cutAfter?: number; stop?: 'length' }
/** 收到的请求，已统一成与接口无关的形式 */
export interface SeenRequest { system: string; tools: string[]; body: any; /** 最近一条工具结果或用户消息 */ last: string; images: number; auth: string | undefined }

/**
 * 模拟大模型服务，同时支持 OpenAI 与 Anthropic 的流式接口。
 * script 按顺序给出每一轮的回复；也可以是函数，根据请求内容决定。
 */
export class MockModel {
  readonly requests: SeenRequest[] = [];
  private server!: Server;
  private readonly script: (MockReply | ((r: SeenRequest) => MockReply))[];
  constructor(script: (MockReply | ((r: SeenRequest) => MockReply))[]) { this.script = [...script]; }
  add(...replies: (MockReply | ((r: SeenRequest) => MockReply))[]): void { this.script.push(...replies); }

  async start(): Promise<string> {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    this.server = createServer((q, r) => void (async () => {
      if (q.method === 'OPTIONS') { r.writeHead(204, cors).end(); return; }
      if (q.url!.endsWith('/models') || q.url!.includes('/models?')) { r.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'mock-large', type: 'model' }, { id: 'mock-small', type: 'model' }], has_more: false })); return; }
      const body = JSON.parse(await read(q)), anthropic = q.url!.endsWith('/messages'), seen = anthropic ? seeAnthropic(q, body) : seeOpenAi(q, body);
      this.requests.push(seen);
      const next = this.script.shift(), reply = typeof next === 'function' ? next(seen) : next ?? { text: '（脚本已结束）' };
      if (reply.status) { r.writeHead(reply.status, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: reply.text ?? 'mock error' } })); return; }
      r.writeHead(200, { ...cors, 'content-type': 'text/event-stream' });
      let sent = 0;
      for (const e of anthropic ? anthropicEvents(reply, body.model) : openAiEvents(reply)) { if (r.destroyed) return; if (reply.cutAfter !== undefined && sent++ >= reply.cutAfter) { r.destroy(); return; } r.write(e); await new Promise((ok) => setTimeout(ok, reply.delayMs ?? 2)); }
      r.end();
    })());
    await new Promise<void>((ok) => this.server.listen(0, '127.0.0.1', ok));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }
  stop(): void { this.server.closeAllConnections(); this.server.close(); }
}
const read = async (q: IncomingMessage) => { let s = ''; for await (const c of q) s += String(c); return s; };
/** 切成小段，验证客户端能拼接任意断点 */
const pieces = (s: string, n = 7) => s.match(new RegExp(`[\\s\\S]{1,${n}}`, 'g')) ?? [];

function seeOpenAi(q: IncomingMessage, body: any): SeenRequest {
  const last = body.messages.at(-1), text = (m: any) => (typeof m.content === 'string' ? m.content : m.content.filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n'));
  const images = body.messages.flatMap((m: any) => (Array.isArray(m.content) ? m.content.filter((c: any) => c.type === 'image_url') : [])).length;
  return { system: body.messages[0].content, tools: (body.tools ?? []).map((t: any) => t.function.name), body, last: text(last), images, auth: q.headers.authorization };
}
function seeAnthropic(q: IncomingMessage, body: any): SeenRequest {
  const parts = body.messages.at(-1).content as any[], images = body.messages.flatMap((m: any) => (m.role === 'user' ? m.content.flatMap((c: any) => (c.type === 'tool_result' ? c.content.filter((x: any) => x.type === 'image') : c.type === 'image' ? [c] : [])) : [])).length;
  return { system: body.system[0].text, tools: (body.tools ?? []).map((t: any) => t.name), body, last: parts.map((p) => (p.type === 'tool_result' ? p.content.map((c: any) => c.text ?? '').join('') : p.text ?? '')).join('\n'), images, auth: String(q.headers['x-api-key']) };
}

function* openAiEvents(reply: MockReply): Generator<string> {
  const chunk = (delta: object, finish: string | null = null) => `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
  yield chunk({ role: 'assistant', content: '' });
  for (const t of pieces(reply.thinking ?? '')) yield chunk({ reasoning_content: t });
  for (const t of pieces(reply.text ?? '')) yield chunk({ content: t });
  for (const [i, c] of (reply.calls ?? []).entries()) {
    yield chunk({ tool_calls: [{ index: i, id: `call_${i}_${c.name}`, type: 'function', function: { name: c.name, arguments: '' } }] });
    for (const a of pieces(reply.rawArgs ?? JSON.stringify(c.args), 40)) yield chunk({ tool_calls: [{ index: i, function: { arguments: a } }] });
  }
  yield chunk({}, reply.stop ?? (reply.calls?.length ? 'tool_calls' : 'stop'));
  yield `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\n`;
  yield 'data: [DONE]\n\n';
}
function* anthropicEvents(reply: MockReply, model: string): Generator<string> {
  const event = (type: string, data: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
  yield event('message_start', { message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
  let index = 0;
  if (reply.thinking) {
    yield event('content_block_start', { index, content_block: { type: 'thinking', thinking: '', signature: '' } });
    yield event('content_block_delta', { index, delta: { type: 'signature_delta', signature: 'sig-1' } });
    yield event('content_block_stop', { index: index++ });
  }
  if (reply.text) {
    yield event('content_block_start', { index, content_block: { type: 'text', text: '' } });
    for (const text of pieces(reply.text)) yield event('content_block_delta', { index, delta: { type: 'text_delta', text } });
    yield event('content_block_stop', { index: index++ });
  }
  for (const [i, c] of (reply.calls ?? []).entries()) {
    yield event('content_block_start', { index, content_block: { type: 'tool_use', id: `toolu_${i}`, name: c.name, input: {} } });
    for (const partial_json of pieces(reply.rawArgs ?? JSON.stringify(c.args), 40)) yield event('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json } });
    yield event('content_block_stop', { index: index++ });
  }
  yield event('message_delta', { delta: { stop_reason: reply.stop === 'length' ? 'max_tokens' : reply.calls?.length ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
  yield event('message_stop', {});
}
