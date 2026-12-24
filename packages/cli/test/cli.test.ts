import { execFile } from 'node:child_process';
import { createServer as createHttp, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { access, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AssetSchema, createDraft, getToolDefinitions, parseDraft, timelineSpeech } from '@opencut/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { packProject, unpackProject } from '../../../apps/web/src/workspace/lib/project-file.ts';
import { main } from '../src/cli.ts';
import { createServer } from '../src/mcp.ts';
import { UNREACHABLE, createAiProxy, createProxy, extraOrigins } from '../src/proxy.ts';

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

describe('文档中的示例', () => {
  const examples = join(import.meta.dirname, '../examples'), node = (...args: string[]) => promisify(execFile)(process.execPath, ['--disable-warning=ExperimentalWarning', ...args]);
  it('文字短视频：只用内置资源，一次执行成功', async () => {
    await cli(['new', file(), '--ratio', '9:16']);
    expect((await cli(['apply', file(), join(examples, 'text-short.json')])).code).toBe(0);
    const draft = parseDraft(await readFile(file(), 'utf8')), clips = draft.tracks.flatMap((t) => t.clips);
    expect(clips.filter((c) => c.type === 'text')).toHaveLength(5);
    expect(clips.find((c) => c.type === 'audio' && c.audio.fadeOutMs === 1500)).toMatchObject({ durationMs: 14_000 });
    expect(Math.max(...clips.map((c) => c.startMs + c.durationMs))).toBe(14_000);
  });
  it('按文稿剪辑：只留提到关键词的句子，字幕与声音对齐，可撤销', async () => {
    await cli(['new', file()]);
    const line = (startMs: number, endMs: number, text: string) => ({ startMs, endMs, text });
    const setup = [{ name: 'add_asset', params: { type: 'video', name: '访谈.mp4', source: { kind: 'file', key: 'k' }, durationMs: 20_000, width: 1920, height: 1080, hasAudio: true, analysis: { transcript: [line(1000, 3000, '先聊外观。'), line(5000, 8000, '价格是三千块。'), line(12_000, 14_000, '下周还有优惠。')] } } }, { name: 'add_clip', params: { assetId: '$0.assetId' } }];
    expect((await cli(['apply', file(), '-'], JSON.stringify(setup))).code).toBe(0);
    expect((await cli(['query', file(), 'get_transcript'])).out).toContain('5000-8000');
    const { stdout } = await node(join(examples, 'cut-by-transcript.mjs'), file(), '价格', '优惠');
    expect(stdout).toContain('留下 2 句，20.0 秒 → 5.5 秒');
    const captions = parseDraft(await readFile(file(), 'utf8')).tracks.flatMap((t) => t.clips).flatMap((c) => (c.type === 'text' ? [[c.text.content, c.startMs]] : []));
    expect(captions.map((c) => c[0])).toEqual(['价格是三千块。', '下周还有优惠。']);
    // 字幕仍对着原来那句话（误差来自对齐到帧）
    const { lines } = timelineSpeech(parseDraft(await readFile(file(), 'utf8')));
    captions.forEach((c, i) => expect(Math.abs((c[1] as number) - lines[i]!.startMs)).toBeLessThanOrEqual(34));
    expect((await cli(['undo', file()])).out).toContain('价格、优惠');
    await expect(node(join(examples, 'cut-by-transcript.mjs'), file(), '不存在的词')).rejects.toMatchObject({ code: 1 });
  }, 60_000);
});

describe('MCP 服务', () => {
  const connect = async () => {
    const [a, b] = InMemoryTransport.createLinkedPair(), server = createServer(dir, { mode: 'tools' }), client = new Client({ name: 'test', version: '1' });
    await Promise.all([server.connect(a), client.connect(b)]);
    const call = async (name: string, args: Record<string, unknown> = {}) => { const r = await client.callTool({ name, arguments: args }), text = (r.content as { text: string }[])[0]!.text; return { error: Boolean(r.isError), text, get json() { return JSON.parse(text); } }; };
    return { client, call };
  };
  it('外部智能体的完整流程：新建、查资源、出错后改正、撤销', async () => {
    const { client, call } = await connect();
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['get_timeline', 'get_transcript', 'apply_edits', 'describe_commands', 'undo', 'search_resources']));
    expect(tools.every((t) => t.inputSchema.type === 'object')).toBe(true);
    expect(tools.find((t) => t.name === 'get_timeline')!.inputSchema.properties).toHaveProperty('file');
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['get_editor_state', 'view_frames', 'run_smart_tool', 'import_media']));
    expect(new Set(tools.map((t) => t.name)).size).toBe(tools.length);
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
    // 工作目录里指向外面的链接同样不行，无论目标是否存在
    const outside = await mkdtemp(join(tmpdir(), 'opencut-outside-'));
    try {
      await writeFile(join(outside, 'secret.json'), JSON.stringify(createDraft({ id: 'secret', name: '外面的草稿' })));
      await symlink(join(outside, 'secret.json'), join(dir, 'link.json')); await symlink(join(outside, 'new.json'), join(dir, 'dangling.json')); await symlink(outside, join(dir, 'folder'));
      for (const file of ['link.json', 'folder/secret.json']) expect((await call('get_timeline', { file })).error, file).toBe(true);
      for (const file of ['dangling.json', 'folder/new.json']) expect((await call('create_draft', { file })).error, file).toBe(true);
      await expect(access(join(outside, 'new.json'))).rejects.toThrow();
    } finally { for (const f of ['link.json', 'dangling.json', 'folder']) await rm(join(dir, f), { force: true }); await rm(outside, { recursive: true, force: true }); }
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

describe('应用自带的同源转发', () => {
  const listen = async (server: ReturnType<typeof createHttp>) => { await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok)); return (server.address() as AddressInfo).port; };
  /** 起一个假的模型服务和带转发的应用服务 */
  const setup = async () => {
    const seen: { url?: string | undefined; headers: Record<string, unknown>; body: string }[] = [];
    // 第二段等测试读到第一段之后才发出，不依赖机器快慢
    let sendRest: () => void = () => undefined;
    const upstream = createHttp((q, r) => { void (async () => { let body = ''; for await (const c of q) body += String(c); seen.push({ url: q.url, headers: q.headers, body }); if (q.url === '/busy') { r.writeHead(429, { 'retry-after': '3', 'content-type': 'application/json' }).end('{}'); return; } if (q.url === '/jump') { r.writeHead(302, { location: 'http://evil.example/' }).end(); return; } r.writeHead(200, { 'content-type': 'text/event-stream', 'set-cookie': 'a=1' }); r.write('data: 1\n\n'); sendRest = () => r.end('data: 2\n\n'); if (!q.url!.startsWith('/v1/chat')) setTimeout(() => (q.url === '/cut' ? r.destroy() : sendRest()), 30); })(); });
    const target = `127.0.0.1:${await listen(upstream)}`, proxy = createAiProxy([`http://${target}`, 'http://127.0.0.1:1']), app = createHttp((q, r) => { if (!proxy(q, r)) r.end('app'); }), port = await listen(app), base = `http://127.0.0.1:${port}`;
    return { seen, sendRest: () => sendRest(), base, port, api: `${base}/api/ai/http/${target}`, close: () => { upstream.closeAllConnections(); upstream.close(); app.closeAllConnections(); app.close(); } };
  };
  /** fetch 不允许自定 Host，用底层请求 */
  const raw = (port: number, path: string, headers: Record<string, string>, method = 'GET') => new Promise<number>((ok, bad) => { httpRequest({ host: '127.0.0.1', port, path, method, headers }, (r) => { r.resume(); ok(r.statusCode!); }).on('error', bad).end(); });

  it('原样转发路径、参数、密钥和内容，边收边发；不带上 cookie 和来源；其余路径交还应用', async () => {
    const s = await setup();
    try {
      expect(await (await fetch(`${s.base}/index.html`)).text()).toBe('app');
      const r = await fetch(`${s.api}/v1/chat?x=1`, { method: 'POST', headers: { origin: s.base, authorization: 'Bearer k', cookie: 'secret=1' }, body: '{"a":1}' }), reader = r.body!.getReader();
      // 第一段先到，不等全部生成完
      expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: 1\n\n');
      s.sendRest();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: 2\n\n');
      expect(r.headers.get('set-cookie')).toBeNull();
      expect(s.seen[0]).toMatchObject({ url: '/v1/chat?x=1', body: '{"a":1}', headers: { authorization: 'Bearer k' } });
      expect(s.seen[0]!.headers).not.toHaveProperty('cookie');
      expect(s.seen[0]!.headers).not.toHaveProperty('origin');
      const busy = await fetch(`${s.api}/busy`);
      expect([busy.status, busy.headers.get('retry-after')]).toEqual([429, '3']);
      // 目标要求跳转时不跟随，避免绕过名单
      expect((await fetch(`${s.api}/jump`, { redirect: 'manual' })).status).toBe(302);
      expect(s.seen).toHaveLength(3);
      await expect(fetch(`${s.api}/cut`).then((x) => x.text())).rejects.toThrow();
    } finally { s.close(); }
  });
  it('只接受本机页面，只转发到名单内的服务', async () => {
    const s = await setup(), path = s.api.slice(s.base.length);
    try {
      const own = { host: `127.0.0.1:${s.port}` };
      expect(await raw(s.port, `${path}/ok`, own)).toBe(200);
      expect(await raw(s.port, `${path}/ok`, { host: 'evil.example' }), '域名重绑定').toBe(403);
      expect(await raw(s.port, `${path}/ok`, { ...own, origin: 'https://evil.example' }), '其他网站').toBe(403);
      expect(await raw(s.port, `${path}/ok`, { ...own, origin: 'http://127.0.0.1:9' }), '其他端口').toBe(403);
      expect(await raw(s.port, `${path}/ok`, { ...own, 'sec-fetch-site': 'cross-site' }), '跨站嵌入').toBe(403);
      expect(await raw(s.port, `${path}/ok`, own, 'DELETE')).toBe(405);
      for (const p of ['/api/ai/https/evil.example/', '/api/ai/http/127.0.0.1:22/', `${path}@evil.example/`, `/api/ai/https/${path.split('/')[4]}/`, '/api/ai/http//x']) expect(await raw(s.port, p, own), p).toBe(403);
      expect(s.seen).toHaveLength(1);
    } finally { s.close(); }
  });
  it('连不上时用响应头注明，与模型服务自己的错误区分开；可用环境变量追加地址', async () => {
    const s = await setup();
    try {
      const r = await fetch(`${s.base}/api/ai/http/127.0.0.1:1/x`);
      expect([r.status, r.headers.get(UNREACHABLE)]).toEqual([502, 'unreachable']);
      expect(await (await fetch(`${s.base}/api/ai/`)).json()).toEqual({ origins: expect.arrayContaining(['http://127.0.0.1:1']) });
    } finally { s.close(); }
    expect(extraOrigins('https://a.example/v1, b.example:8443,ftp://c, ,http://d')).toEqual(['https://a.example', 'https://b.example:8443', 'http://d']);
  });
});
