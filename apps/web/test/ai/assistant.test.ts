import { afterEach, describe, expect, it, vi } from 'vitest';
import { DraftEditor, call, createDraft, executeCommands, catalog, type RawCall } from '@opencut/core';
import { flatten, rebase, type Batch } from '@/ai/assistant/batches.ts';
import { OpenAiProvider } from '@/ai/assistant/openai.ts';
import { parseLines } from '@/ai/assistant/text-tasks.ts';
import type { TurnRequest } from '@/ai/assistant/types.ts';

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
  const provider = () => new OpenAiProvider({ preset: 'custom', kind: 'openai', baseUrl: 'http://x/v1/', apiKey: 'k', model: 'm' });
  const reply = (body: string, type = 'text/event-stream', status = 200) => { const f = vi.fn(async (_url: string, _init: RequestInit) => new Response(new ReadableStream({ start(c) { const bytes = new TextEncoder().encode(body); for (let i = 0; i < bytes.length; i += 5) c.enqueue(bytes.slice(i, i + 5)); c.close(); } }), { status, headers: { 'content-type': type } })); vi.stubGlobal('fetch', f); return f; };
  const sse = (...deltas: object[]) => deltas.map((d) => `data: ${JSON.stringify({ choices: [{ delta: d }] })}\r\n\r\n`).join('') + 'data: [DONE]\n\n';

  it('拼接被切断的多字节文字与多个并行调用', async () => {
    const f = reply(sse({ content: '你好，' }, { content: '世界' }, { tool_calls: [{ index: 0, id: 'a', function: { name: 'one', arguments: '{"x"' } }] }, { tool_calls: [{ index: 0, function: { arguments: ':1}' } }] }, { tool_calls: [{ index: 1, id: 'b', function: { name: 'two', arguments: '{}' } }] }));
    const t = await provider().turn(request());
    expect(f.mock.calls[0]![0]).toBe('http://x/v1/chat/completions');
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
    reply('');
    await expect(provider().turn(request())).rejects.toThrow('没有返回内容');
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(provider().turn(request())).rejects.toThrow(/opencut proxy/);
  });
});

describe('逐行处理的回复', () => {
  it('容忍代码块和说明，指出缺了哪条', () => {
    expect([...parseLines('好的：\n```json\n{"3":"你好 ","4":"世界"}\n```', 2, 2) as Map<number, string>]).toEqual([[2, '你好'], [3, '世界']]);
    expect(parseLines('{"1":"a"}', 0, 2)).toBe('缺少第 2 条');
    expect(parseLines('不会', 0, 1)).toContain('JSON');
  });
});
