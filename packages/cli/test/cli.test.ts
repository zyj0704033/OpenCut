import { execFile } from 'node:child_process';
import { createServer as createHttp } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AssetSchema, createDraft, getToolDefinitions, parseDraft } from '@opencut/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { packProject, unpackProject } from '../../../apps/web/src/workspace/lib/project-file.ts';
import { main } from '../src/cli.ts';
import { createServer } from '../src/mcp.ts';
import { createProxy } from '../src/proxy.ts';

let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'opencut-cli-')); });
afterEach(() => rm(dir, { recursive: true, force: true }));
const file = () => join(dir, 'demo.json');
const bin = join(import.meta.dirname, '../src/main.ts');

async function cli(args: string[], stdin = ''): Promise<{ code: number; out: string; err: string; json: any }> {
  let out = '', err = '';
  const code = await main(args, { out: (s) => { out += `${s}\n`; }, err: (s) => { err += `${s}\n`; }, stdin: async () => stdin });
  return { code, out, err, get json() { return JSON.parse(out); } };
}
const TEXT = [{ name: 'add_text', params: { content: '你好', atMs: 0, durationMs: 2000 } }, { name: 'set_text_style', params: { clipIds: ['$0.clipId'], style: { fontSize: 12 } } }];

describe('命令行', () => {
  it('新建 → 试运行 → 执行 → 查看 → 撤销', async () => {
    expect((await cli(['new', file(), '--ratio', '9:16', '--name', '竖屏'])).out).toContain('1080x1920');
    expect((await cli(['new', file()])).code).toBe(1);
    const before = await readFile(file(), 'utf8');

    const dry = await cli(['apply', file(), '-', '--dry-run', '--json'], JSON.stringify(TEXT));
    expect(dry.json).toMatchObject({ ok: true, dryRun: true });
    expect(await readFile(file(), 'utf8')).toBe(before);

    await writeFile(join(dir, 'edit.json'), JSON.stringify({ label: '加标题', commands: TEXT }));
    const done = await cli(['apply', file(), join(dir, 'edit.json')]);
    expect(done).toMatchObject({ code: 0 });
    expect(done.out).toContain('新增');
    const draft = parseDraft(await readFile(file(), 'utf8')), clip = draft.tracks.flatMap((t) => t.clips)[0]!;
    expect(clip).toMatchObject({ type: 'text', text: { content: '你好', style: { fontSize: 12 } } });
    expect((await cli(['inspect', file()])).out).toContain('"你好"');
    expect((await cli(['query', file(), 'get_clip', JSON.stringify({ clipId: clip.id })])).json.clip.id).toBe(clip.id);
    expect((await cli(['validate', file()])).code).toBe(0);

    expect((await cli(['undo', file()])).out).toContain('加标题');
    const undone = parseDraft(await readFile(file(), 'utf8'));
    expect(undone.tracks.flatMap((t) => t.clips)).toEqual([]);
    expect(undone.nextId).toBe(draft.nextId);
    expect((await cli(['undo', file()])).code).toBe(1);
    expect((await readdir(dir)).sort()).toEqual(['demo.json', 'edit.json']);
  });
  it('出错时给出位置和建议，文件不变', async () => {
    await cli(['new', file()]);
    const before = await readFile(file(), 'utf8');
    const bad = await cli(['apply', file(), '-', '--json'], JSON.stringify([TEXT[0], { name: 'add_txt', params: {} }]));
    expect(bad.code).toBe(1);
    expect(bad.json.error).toMatchObject({ code: 'UNKNOWN_COMMAND', commandIndex: 1 });
    expect(bad.json.error.hint).toContain('add_text');
    expect(await readFile(file(), 'utf8')).toBe(before);
    expect((await cli(['apply', file(), '-'], '{oops')).err).toContain('JSON 格式有误');
    expect((await cli(['apply', file(), '-'], '[]')).code).toBe(1);
    await writeFile(join(dir, 'broken.json'), '{"schemaVersion":99,"id":"x"}');
    expect((await cli(['validate', join(dir, 'broken.json')])).err).toContain('更新的版本');
    expect((await cli(['inspect', join(dir, 'none.json')])).err).toContain('文件不存在');
    expect((await cli(['nope'])).code).toBe(2);
    expect((await cli(['inspect', file(), '--from', 'x'])).code).toBe(2);
  });
  it('直接编辑界面导出的 .opencut 工程文件，素材原样保留，界面能再打开', async () => {
    const video = new Uint8Array(70_001).map((_, i) => i % 251), asset = AssetSchema.parse({ id: 'a', type: 'video', name: 'a.mp4', source: { kind: 'file', key: 'k1' }, durationMs: 1000, width: 640, height: 360 }), draft = { ...createDraft({ id: 'd1', name: '工程' }), assets: { a: asset } };
    const { blob } = await packProject(draft, new Blob(['cover']), async () => new Blob([video])), path = join(dir, 'demo.opencut');
    await writeFile(path, Buffer.from(await blob.arrayBuffer()));
    expect((await cli(['inspect', path])).out).toContain('工程');
    expect((await cli(['apply', path, '-', '--label', '加标题'], JSON.stringify([...TEXT, { name: 'add_text', params: { content: '长'.repeat(3000), atMs: 3000 } }]))).code).toBe(0);
    const open = async () => unpackProject(new Blob([await readFile(path)])), after = await open();
    expect(after.draft.tracks.flatMap((t) => t.clips)).toHaveLength(2);
    expect(new Uint8Array(await after.files.get('k1')!.arrayBuffer())).toEqual(video);
    expect(await after.cover!.text()).toBe('cover');
    await cli(['undo', path]);
    expect((await open()).draft.tracks.flatMap((t) => t.clips)).toHaveLength(0);
    await writeFile(path, 'not a tar file'.repeat(100));
    expect((await cli(['inspect', path])).err).toContain('工程文件已损坏');
    expect((await cli(['new', join(dir, 'x.opencut')])).code).toBe(1);
  });
  it('列出命令、搜索资源、比较草稿', async () => {
    expect((await cli(['tools', '--json'])).json).toHaveLength(getToolDefinitions().length);
    expect((await cli(['tools', 'split_clips'])).json.inputSchema.properties).toHaveProperty('atMs');
    expect((await cli(['search', '--kind', 'transition', '--json'])).json[0].kind).toBe('transition');
    expect((await cli(['search', '--kind', 'x'])).code).toBe(2);
    await cli(['new', file()]);
    await cli(['apply', file(), '-', '--out', join(dir, 'b.json')], JSON.stringify(TEXT));
    expect((await cli(['diff', file(), join(dir, 'b.json')])).out).toContain('新增');
  });
  it('可作为程序直接运行', async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--disable-warning=ExperimentalWarning', bin, 'tools', 'add_text']);
    expect(JSON.parse(stdout).name).toBe('add_text');
  }, 60_000);
});

describe('MCP 服务', () => {
  const connect = async () => {
    const [a, b] = InMemoryTransport.createLinkedPair(), server = createServer(dir), client = new Client({ name: 'test', version: '1' });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => { const r = await client.callTool({ name, arguments: args }), text = (r.content as { text: string }[])[0]!.text; return { error: Boolean(r.isError), text, get json() { return JSON.parse(text); } }; };
    return { client, call };
  };
  it('外部智能体的完整流程：新建、查资源、出错后改正、撤销', async () => {
    const { client, call } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['get_timeline', 'apply_edits', 'describe_commands', 'undo', 'search_resources']));
    expect(tools.every((t) => t.inputSchema.type === 'object')).toBe(true);
    expect(tools.find((t) => t.name === 'get_timeline')!.inputSchema.required).toEqual(['file']);
    expect(client.getInstructions()).toContain('毫秒');

    expect((await call('create_draft', { file: 'a.json', ratio: '16:9' })).text).toContain('1920x1080');
    expect((await call('list_drafts')).json).toEqual([{ file: 'a.json', name: 'a' }]);
    expect((await call('search_resources', { kind: 'filter' })).json.length).toBeGreaterThan(0);
    expect((await call('describe_commands', { names: ['add_text'] })).json.commands[0].inputSchema.properties).toHaveProperty('content');

    const wrong = await call('apply_edits', { file: 'a.json', commands: [{ name: 'add_text', params: { content: '标题', atMs: -5 } }] });
    expect(wrong.error).toBe(true);
    expect(wrong.json.error).toMatchObject({ code: 'INVALID_PARAMS', path: 'commands[0].params.atMs' });
    const right = await call('apply_edits', { file: 'a.json', label: '标题', commands: [{ name: 'add_text', params: { content: '标题', atMs: 500 } }] });
    expect(right.error).toBe(false);
    expect((await call('get_timeline', { file: 'a.json' })).text).toContain('"标题"');
    expect((await call('get_clip', { file: 'a.json', clipId: 'nope' })).json.error.code).toBe('NOT_FOUND');
    expect((await call('undo', { file: 'a.json' })).text).toContain('标题');
    expect((await call('get_timeline', { file: 'a.json' })).text).not.toContain('"标题"');
  });
  it('不能访问工作目录以外的文件', async () => {
    const { call } = await connect();
    for (const path of ['../x.json', '/etc/passwd', 'notes.txt']) expect((await call('create_draft', { file: path })).error, path).toBe(true);
  });
  it('经由标准输入输出连接真实进程', async () => {
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: ['--disable-warning=ExperimentalWarning', bin, 'mcp', '--root', dir] }));
    expect((await client.listTools()).tools.length).toBeGreaterThan(8);
    const r = await client.callTool({ name: 'create_draft', arguments: { file: 'p.json' } });
    expect(r.isError).toBeFalsy();
    await client.close();
    expect(await readdir(dir)).toEqual(['p.json']);
  }, 90_000);
});

describe('本地转发', () => {
  it('补上跨域头、流式转发、保留路径与密钥，拒绝其他网站', async () => {
    let seen: { url?: string | undefined; auth?: string | undefined; origin?: string | undefined; body: string } = { body: '' };
    const upstream = createHttp((q, r) => { void (async () => { let body = ''; for await (const c of q) body += String(c); seen = { url: q.url, auth: q.headers.authorization, origin: q.headers.origin, body }; r.writeHead(200, { 'content-type': 'text/event-stream' }); r.write('data: 1\n\n'); setTimeout(() => r.end('data: 2\n\n'), 20); })(); });
    await new Promise<void>((ok) => upstream.listen(0, '127.0.0.1', ok));
    const proxy = createProxy(`http://127.0.0.1:${(upstream.address() as AddressInfo).port}/v1`);
    await new Promise<void>((ok) => proxy.listen(0, '127.0.0.1', ok));
    const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}/chat/completions?x=1`, origin = 'http://127.0.0.1:8700';
    try {
      const pre = await fetch(url, { method: 'OPTIONS', headers: { origin, 'access-control-request-headers': 'authorization' } });
      expect([pre.status, pre.headers.get('access-control-allow-origin'), pre.headers.get('access-control-allow-headers')]).toEqual([204, origin, 'authorization']);
      const r = await fetch(url, { method: 'POST', headers: { origin, authorization: 'Bearer k' }, body: '{"a":1}' });
      expect(await r.text()).toBe('data: 1\n\ndata: 2\n\n');
      expect(r.headers.get('access-control-allow-origin')).toBe(origin);
      expect(seen).toEqual({ url: '/v1/chat/completions?x=1', auth: 'Bearer k', origin: undefined, body: '{"a":1}' });
      expect((await fetch(url, { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    } finally { proxy.close(); upstream.close(); }
  });
});
