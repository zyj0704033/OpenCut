import { afterEach, describe, expect, it, vi } from 'vitest';
import { DraftEditor, call, createDraft, executeCommands, catalog, type RawCall } from '@opencut/core';
import { flatten, rebase, type Batch } from '@/ai/assistant/batches.ts';
import { OpenAiProvider } from '@/ai/assistant/openai.ts';
import { parseLines } from '@/ai/assistant/text-tasks.ts';
import type { TurnRequest } from '@/ai/assistant/types.ts';
import { aiFetch, resetRoutes, routeOf } from '@/ai/net.ts';
import { PRESETS } from '@/ai/settings.ts';
import { AI_ORIGINS } from '../../../../packages/cli/src/proxy.ts';

const text = (content: string, atMs: number): RawCall => call('add_text', { content, atMs, durationMs: 500 });
const contents = (d: ReturnType<typeof createDraft>) => d.tracks.flatMap((t) => t.clips).map((c) => (c.type === 'text' ? `${c.text.content}@${c.startMs}` : c.type)).sort();

describe('方案合并与适配', () => {
  const draft = createDraft({ id: 'd' });
  const batch = (d: typeof draft, calls: RawCall[]): [Batch, typeof draft] => { const r = executeCommands(d, calls, catalog); if (!r.ok) throw r.error; return [{ calls, results: r.results }, r.draft]; };
  it('多批合并后引用仍指向原来的命令，一次执行结果相同', () => {
    const [a, d1] = batch(draft, [text('甲', 0), { name: 'move_clips', params: { moves: [{ clipId: '$0.clipId', startMs: 100 }] } }]);
    const [b, d2] = batch(d1, [text('乙', 1000), { name: 'move_clips', params: { moves: [{ clipId: '$0.clipId', startMs: 1200 }] } }]);
    const calls = flatten([a, b]);
    expect(calls[3]!.params).toMatchObject({ moves: [{ clipId: '$2.clipId' }] });
    const r = new DraftEditor(draft).run(calls);
    expect(r.ok && contents(r.draft)).toEqual(contents(d2));
  });
  it('草稿已变化时替换新建对象的 ID；目标不存在时报错', () => {
    const [a, d1] = batch(draft, [text('甲', 0)]), id = (a.results[0] as { clipId: string }).clipId;
    const [b] = batch(d1, [{ name: 'set_text', params: { clipId: id, content: '甲改' } }]);
    const [, moved] = batch(draft, [text('用户', 5000), text('用户二', 6000)]);
    const r = rebase([a, b], moved);
    if (!r.ok) throw r.error;
    const done = executeCommands(moved, r.calls, catalog);
    expect(done.ok && contents(done.draft)).toEqual(['甲改@0', '用户@5000', '用户二@6000'].sort());
    expect(rebase([b], draft).ok).toBe(false);
  });
});

describe('OpenAI 兼容接口', () => {
  afterEach(() => vi.unstubAllGlobals());
  const request = (over: Partial<TurnRequest> = {}): TurnRequest => ({ system: 's', messages: [{ role: 'user', text: 'hi' }], tools: [], signal: new AbortController().signal, onText: () => undefined, onThinking: () => undefined, ...over });
  const provider = () => new OpenAiProvider({ preset: 'custom', kind: 'openai', baseUrl: 'http://localhost:1/v1/', apiKey: 'k', model: 'm' });
  const reply = (body: string, type = 'text/event-stream', status = 200) => { const f = vi.fn(async (_url: string, _init: RequestInit) => new Response(new ReadableStream({ start(c) { const bytes = new TextEncoder().encode(body); for (let i = 0; i < bytes.length; i += 5) c.enqueue(bytes.slice(i, i + 5)); c.close(); } }), { status, headers: { 'content-type': type } })); vi.stubGlobal('fetch', f); return f; };
  const sse = (...deltas: object[]) => deltas.map((d) => `data: ${JSON.stringify({ choices: [{ delta: d }] })}\r\n\r\n`).join('') + 'data: [DONE]\n\n';

  it('拼接被切断的多字节文字与多个并行调用', async () => {
    const f = reply(sse({ content: '你好，' }, { content: '世界' }, { tool_calls: [{ index: 0, id: 'a', function: { name: 'one', arguments: '{"x"' } }] }, { tool_calls: [{ index: 0, function: { arguments: ':1}' } }] }, { tool_calls: [{ index: 1, id: 'b', function: { name: 'two', arguments: '{}' } }] }));
    const t = await provider().turn(request());
    expect(f.mock.calls[0]![0]).toBe('http://localhost:1/v1/chat/completions');
    expect(t).toMatchObject({ text: '你好，世界', stop: 'tools', calls: [{ id: 'a', name: 'one', args: '{"x":1}' }, { id: 'b', name: 'two', args: '{}' }] });
  });
  it('兼容不给 index 的服务、非流式回复和注释行', async () => {
    reply(`: ping\n\n${sse({ tool_calls: [{ id: 'a', function: { name: 'one', arguments: '{' } }] }, { tool_calls: [{ function: { arguments: '}' } }] }, { tool_calls: [{ id: 'b', function: { name: 'two', arguments: '{}' } }] })}`);
    expect((await provider().turn(request())).calls.map((c) => [c.name, c.args])).toEqual([['one', '{}'], ['two', '{}']]);
    reply(JSON.stringify({ choices: [{ message: { content: '整段' }, finish_reason: 'stop' }] }), 'application/json');
    expect(await provider().turn(request())).toMatchObject({ text: '整段', stop: 'end' });
  });
  it('错误信息说人话', async () => {
    reply('{"error":{"message":"no money"}}', 'application/json', 402);
    await expect(provider().turn(request())).rejects.toThrow(/余额|no money/);
    reply('data: {"error":{"message":"overloaded"}}\n\n');
    await expect(provider().turn(request())).rejects.toThrow('overloaded');
    reply('data: [DONE]\n\n');
    await expect(provider().turn(request())).rejects.toThrow('空内容');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(provider().turn(request())).rejects.toThrow('连不上本机的模型服务');
  });
  it('断在半路时标为可重来；超出上下文长度时标为可压缩', async () => {
    reply('data: {"choices":[{"delta":{"content":"说到一半"}}]}\n\n');
    await expect(provider().turn(request())).rejects.toMatchObject({ interrupted: true });
    reply('{"error":{"message":"This model\'s maximum context length is 65536 tokens"}}', 'application/json', 400);
    await expect(provider().turn(request())).rejects.toMatchObject({ overflow: true, interrupted: false });
    reply('{"error":{"message":"Invalid schema for function"}}', 'application/json', 400);
    await expect(provider().turn(request())).rejects.toMatchObject({ overflow: false });
  });
  it('思考内容每一轮都带回；用户消息可附图，不能看图的模型改为只发文字', async () => {
    reply(sse({ reasoning_content: '想一想' }, { content: '好' }));
    expect((await provider().turn(request())).raw).toEqual({ kind: 'openai', message: { role: 'assistant', content: '好', reasoning_content: '想一想' } });
    const f = reply(sse({ content: '看到了' })), messages = [{ role: 'user' as const, text: '这是什么', images: [{ mediaType: 'image/jpeg' as const, base64: 'QUJD' }] }];
    await provider().turn(request({ messages }));
    expect(JSON.parse(String(f.mock.calls[0]![1].body)).messages[1].content).toEqual([{ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } }, { type: 'text', text: '这是什么' }]);
    const bodies: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_: string, init: RequestInit) => { bodies.push(String(init.body)); return bodies.length === 1 ? new Response('{"error":{"message":"image not supported"}}', { status: 400 }) : new Response(sse({ content: '好' })); }));
    const plain = new OpenAiProvider({ preset: 'custom', kind: 'openai', baseUrl: 'http://localhost:1/v1', apiKey: 'k', model: 'text-only' });
    expect((await plain.turn(request({ messages }))).text).toBe('好');
    expect(JSON.parse(bodies[1]!).messages[1].content).toBe('这是什么');
  });
  it('限流时按服务端要求的时间等待后重试；余额用尽不重试', async () => {
    let n = 0;
    const seen: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async () => (n++ ? new Response(sse({ content: '好了' })) : new Response('{"error":{"message":"rate limit"}}', { status: 429, headers: { 'retry-after': '0.05' } }))));
    expect((await provider().turn(request({ onRetry: (m) => seen.push(m) }))).text).toBe('好了');
    expect(seen).toHaveLength(1);
    const f = reply('{"error":{"message":"insufficient_quota"}}', 'application/json', 429);
    await expect(provider().turn(request())).rejects.toThrow('额度');
    expect(f).toHaveBeenCalledTimes(1);
  });
});

describe('访问线路', () => {
  afterEach(() => { vi.unstubAllGlobals(); resetRoutes(); });
  const stub = (handle: (url: string) => Response | Error) => { const urls: string[] = []; vi.stubGlobal('fetch', vi.fn(async (url: string) => { urls.push(url); const r = url === '/api/ai/' ? Response.json({ origins: ['https://api.deepseek.com', 'https://api.openai.com'] }) : handle(url); if (r instanceof Error) throw r; return r; })); return urls; };
  it('未确认可直连的服务先走本机转发，并记住走得通的路', async () => {
    const urls = stub(() => new Response('ok'));
    await aiFetch('https://api.deepseek.com/chat/completions?x=1');
    expect(urls).toEqual(['/api/ai/', '/api/ai/https/api.deepseek.com/chat/completions?x=1']);
    expect(routeOf('https://api.deepseek.com')).toBe('proxy');
  });
  it('一条不通自动换另一条；模型服务自己的错误不换', async () => {
    let urls = stub((u) => (u.startsWith('/') ? new Response('{}', { status: 502, headers: { 'x-opencut-proxy': 'unreachable' } }) : new Response('ok')));
    expect(await (await aiFetch('https://api.deepseek.com/models')).text()).toBe('ok');
    expect(urls.at(-1)).toBe('https://api.deepseek.com/models');
    resetRoutes();
    urls = stub((u) => (u.startsWith('/') ? new Response('ok') : new TypeError('Failed to fetch')));
    await aiFetch('https://api.openai.com/v1/models');
    expect(urls.slice(1)).toEqual(['https://api.openai.com/v1/models', '/api/ai/https/api.openai.com/v1/models']);
    resetRoutes();
    urls = stub(() => new Response('busy', { status: 502 }));
    expect((await aiFetch('https://api.deepseek.com/models')).status).toBe(502);
    expect(urls).toHaveLength(2);
  });
  it('没有转发时只走直连，本机服务始终直连', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (u: string) => { urls.push(u); if (u.startsWith('/')) return new Response('<html>', { status: 404 }); return new Response('ok'); }));
    await aiFetch('https://api.deepseek.com/models');
    await aiFetch('http://localhost:11434/v1/models');
    expect(urls).toEqual(['/api/ai/', 'https://api.deepseek.com/models', 'http://localhost:11434/v1/models']);
  });
  it('预设的服务都在转发名单里', () => { for (const p of PRESETS) if (p.baseUrl.startsWith('https')) expect(AI_ORIGINS, p.name).toContain(new URL(p.baseUrl).origin); });
});

describe('逐行处理的回复', () => {
  it('容忍代码块和说明，指出缺了哪条', () => {
    expect([...parseLines('好的：\n```json\n{"3":"你好 ","4":"世界"}\n```', 2, 2) as Map<number, string>]).toEqual([[2, '你好'], [3, '世界']]);
    expect(parseLines('{"1":"a"}', 0, 2)).toBe('缺少第 2 条');
    expect(parseLines('不会', 0, 1)).toContain('JSON');
  });
});
