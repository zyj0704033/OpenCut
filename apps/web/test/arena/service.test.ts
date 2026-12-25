import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RunEvent, RunRequest } from '../../../../packages/cli/src/arena/protocol.ts';
import { OFFLINE, fetchLaunch, streamRun } from '@/arena/service.ts';

afterEach(() => vi.unstubAllGlobals());
const request = { agent: 'claude' } as RunRequest;
/** 先给出几段内容，之后按 end 结束 */
const answer = (parts: string[], end: (c: ReadableStreamDefaultController<Uint8Array>) => void) => vi.stubGlobal('fetch', async () => new Response(new ReadableStream<Uint8Array>({ pull(c) { const p = parts.shift(); if (p === undefined) end(c); else c.enqueue(new TextEncoder().encode(p)); } })));
const read = async (signal = new AbortController().signal) => { const events: RunEvent[] = []; await streamRun(request, signal, (e) => events.push(e)); return events.map((e) => e.type); };

describe('读取 Agent 的过程', () => {
  it('一行可能分几段送到', async () => {
    answer(['{"type":"sta', 'rted","atMs":0}\n{"type":"say","text":"好"}\n', '{"type":"done"}'], (c) => c.close());
    expect(await read()).toEqual(['started', 'say', 'done']);
  });
  it('服务断开时用中文说明，用户主动停止的照旧', async () => {
    const broken = new TypeError('network error');
    answer(['{"type":"started","atMs":0}\n'], (c) => c.error(broken));
    await expect(read()).rejects.toThrow(OFFLINE);
    vi.stubGlobal('fetch', async () => { throw new TypeError('Failed to fetch'); });
    await expect(read()).rejects.toThrow(OFFLINE);
    await expect(fetchLaunch({ ...request })).rejects.toThrow(OFFLINE);
    await expect(read(AbortSignal.abort())).rejects.toThrow('Failed to fetch');
  });
});
