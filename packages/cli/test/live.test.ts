import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { main } from '../src/cli.ts';
import { createLiveClient, filesFor, liveStatus } from '../src/live/client.ts';
import { createLiveHub, type LiveHub } from '../src/live/hub.ts';
import type { LiveCall, LiveEndpoint, LiveReply, ToPage } from '../src/live/protocol.ts';

let dir: string, server: Server, hub: LiveHub, port: number;
const open: WebSocket[] = [];
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'opencut-live-'));
  process.env.OPENCUT_HOME = join(dir, 'home');
  hub = createLiveHub({ root: '/repo', overdueMs: 60 });
  server = createServer((req, res) => { if (!hub.handle(req, res)) res.writeHead(404).end(); });
  hub.attach(server);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => { for (const s of open.splice(0)) s.terminate(); hub.close(); server.closeAllConnections(); await new Promise((ok) => server.close(ok)); delete process.env.OPENCUT_HOME; await rm(dir, { recursive: true, force: true }); });

/** 模拟一个打开着的页面 */
async function page(projectId: string | null, answer: (c: LiveCall, ws: WebSocket) => Partial<LiveReply> | null = (c) => ({ content: `${projectId}:${c.tool}` }), state: object = {}): Promise<{ ws: WebSocket; calls: LiveCall[]; overdue: string[] }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/api/live/socket`, { origin: `http://127.0.0.1:${port}` }), calls: LiveCall[] = [], overdue: string[] = [];
  open.push(ws);
  ws.on('message', (d) => {
    const m = JSON.parse(String(d)) as ToPage;
    if (m.type === 'overdue') { overdue.push(m.id); ws.send(JSON.stringify({ type: 'reply', id: m.id, reply: { content: 'running', isError: false } })); }
    if (m.type !== 'call') return;
    calls.push(m.call);
    const r = answer(m.call, ws);
    if (r) ws.send(JSON.stringify({ type: 'reply', id: m.call.id, reply: { content: '', isError: false, ...(projectId ? { bind: projectId } : {}), ...r } }));
  });
  await new Promise((ok, bad) => { ws.once('open', ok); ws.once('error', bad); });
  ws.send(JSON.stringify({ type: 'state', state: { projectId, name: `稿 ${projectId}`, enabled: true, activeAtMs: Date.now(), ...state } }));
  await new Promise((ok) => setTimeout(ok, 30));
  return { ws, calls, overdue };
}
const client = (draft?: string) => createLiveClient({ agent: () => 'claude-code', session: 's', port, draft });

it('没有服务、没有页面、用户暂停时说明该怎么做', async () => {
  expect(JSON.parse((await client().call('get_editor_state')).content).error.hint).toContain(`localhost:${port}`);
  await page('a', undefined, { enabled: false });
  expect((await client().call('get_editor_state')).content).toContain('暂停');
  await expect(createLiveClient({ agent: () => 'x', port: 1 }).call('undo')).rejects.toThrow('npm start');
});

it('第一次操作后锁定草稿：用户看别处也不影响，草稿关掉时停下而不是改别的', async () => {
  const now = Date.now(), one = client();
  await page(null, undefined, { activeAtMs: now + 9000 });
  const a = await page('a', undefined, { activeAtMs: now + 100 });
  await page('b', undefined, { activeAtMs: now + 50 });
  expect((await one.call('x')).content).toBe('a:x');
  const c = await page('c', undefined, { activeAtMs: now + 10_000 });
  expect((await one.call('x')).content).toBe('a:x');
  expect((await one.call('get_editor_state')).content).toContain('此刻在看另一份草稿「稿 c」');
  // 新的会话取用户正在看的；写明编号的只认编号
  expect((await client().call('x')).content).toBe('c:x');
  expect((await client('b').call('x')).content).toBe('b:x');
  expect(c.calls.map((x) => x.draft)).toEqual([null]);

  // 同一个网页里换到了别的草稿：查看和修改都不会落到别处，反复尝试也一样
  a.ws.send(JSON.stringify({ type: 'state', state: { projectId: 'd', name: '稿 d', enabled: true, activeAtMs: now + 20_000 } }));
  await new Promise((ok) => setTimeout(ok, 30));
  const before = a.calls.length;
  for (const tool of ['view_frames', 'apply_edits', 'apply_edits']) expect(await one.call(tool)).toMatchObject({ isError: true, content: expect.stringContaining('草稿 a 现在没有打开') });
  expect(a.calls).toHaveLength(before);

  // 明确指定之后才换；指定的没打开时也不会退回原来那份
  expect((await one.call('get_editor_state', { draftId: 'b' })).content).toContain('b:get_editor_state');
  expect((await one.call('x')).content).toBe('b:x');
  expect((await one.call('get_editor_state', { draftId: 'zzz' })).isError).toBe(true);
  expect((await one.call('x')).content).toContain('草稿 zzz 现在没有打开');
});

it('启动时指定了草稿的，不能换成别的', async () => {
  const b = await page('b'), one = client('a');
  await page('a', (c) => ({ content: `a:${c.tool}`, bind: 'b' }));
  for (const [tool, args] of [['get_editor_state', { draftId: 'b' }], ['open_draft', { draftId: 'b' }], ['create_draft', {}]] as const) expect(await one.call(tool, args)).toMatchObject({ isError: true, content: expect.stringContaining('不能换草稿') });
  for (const args of [{}, { draftId: 'a' }]) expect((await one.call('get_editor_state', args)).content).toBe('a:get_editor_state');
  expect((await one.call('x')).content).toBe('a:x');
  expect(b.calls).toEqual([]);
});

it('评测选手只能操作自己的草稿，看不到别的；其他智能体碰不到选手的草稿', async () => {
  const now = Date.now(), raw = async (session: string, tool: string, args: object = {}, draft?: string) => {
    const { token } = JSON.parse(await readFile(join(dir, 'home', `live-${port}.json`), 'utf8')) as LiveEndpoint;
    return await (await fetch(`http://127.0.0.1:${port}/api/live/call`, { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ session, agent: 'x', tool, args, ...(draft ? { draft } : {}) }) })).json() as LiveReply;
  };
  // 主窗口停在评测页，两位选手各有一个页面
  const home = await page(null, undefined, { activeAtMs: now }), one = await page('trial_1', undefined, { activeAtMs: 1 }), two = await page('trial_2', undefined, { activeAtMs: 1 });
  expect((await raw('p1', 'run', {}, 'trial_1')).content).toBe('trial_1:run');
  // 不经过客户端、直接改请求也换不了
  for (const [args, draft] of [[{}, 'trial_2'], [{}, 'u'], [{}, undefined], [{ draftId: 'trial_2' }, 'trial_1']] as const) expect(await raw('p1', 'get_editor_state', args, draft)).toMatchObject({ isError: true, content: expect.stringContaining('不能换草稿') });
  expect((await raw('p1', 'list_browser_drafts', {}, 'trial_1')).content).toBe('trial_1:list_browser_drafts');

  // 用户自己的智能体：没有别的草稿开着就停下
  expect((await raw('user', 'get_editor_state')).content).toContain('正在进行 Agent 评测');
  const u = await page('u', undefined, { activeAtMs: 2 });
  expect((await raw('user', 'get_editor_state')).content).toBe('u:get_editor_state');
  for (const [tool, args, draft] of [['get_editor_state', { draftId: 'trial_1' }, undefined], ['open_draft', { draftId: 'trial_1' }, undefined], ['x', {}, 'trial_1']] as const) expect(await raw('user', tool, args, draft)).toMatchObject({ isError: true, content: expect.stringContaining('只有参加评测的') });
  const missing = (await raw('user', 'x', {}, 'zzz')).content;
  expect(missing).toContain('「稿 u」'); expect(missing).not.toContain('trial_');

  // 选手的页面关掉了：不提别的草稿
  one.ws.terminate(); await new Promise((ok) => setTimeout(ok, 30));
  const gone = (await raw('p1', 'x', {}, 'trial_1')).content;
  expect(gone).toContain('没有打开'); expect(gone).not.toMatch(/稿 u|trial_2/);
  expect([home.calls.length, two.calls.length, u.calls.length]).toEqual([0, 0, 1]);
  expect((await liveStatus(port))!.pages.map((p) => p.projectId)).toEqual([null, 'u']);
});

it('耗时任务回到原来的页面去等，即使用户已经换到别的窗口', async () => {
  let id = '';
  await page('a', (c) => { if (c.tool === 'slow') { id = c.id; return null; } return { content: `a:${c.tool}` }; });
  const one = client();
  await one.call('slow');
  await page('b', undefined, { activeAtMs: Date.now() + 9000 });
  expect((await one.call('wait_task', { taskId: `task_${id.slice(0, 8)}` })).content).toBe('a:wait_task');
  expect((await one.call('wait_task', { taskId: 'task_nope' })).isError).toBe(true);
});

it('耗时操作先回复进展；页面中途关闭时立即说明', async () => {
  const p = await page('a', (c, ws) => { if (c.tool === 'close') ws.terminate(); return null; });
  expect((await client().call('slow')).content).toBe('running');
  expect(p.overdue).toHaveLength(1);
  expect((await client().call('close')).content).toContain('关闭或刷新');
});

it('窗口刚好关掉时，打开草稿自动换到还开着的窗口；修改则不会重试', async () => {
  const now = Date.now(), closing = (c: LiveCall, ws: WebSocket) => { if (c.tool !== 'x') ws.terminate(); return null; };
  await page('b');
  await page('a', closing, { activeAtMs: now + 9000 });
  expect((await client().call('open_draft', { draftId: 'a' })).content).toBe('b:open_draft');
  const again = await page('a', closing, { activeAtMs: now + 9000 });
  expect((await client('a').call('apply_edits')).content).toContain('关闭或刷新');
  expect(again.calls).toHaveLength(1);
});

it('素材经服务传给页面，成片写回本机，不覆盖已有文件', async () => {
  const source = join(dir, '片段.mp4'), target = join(dir, 'out.mp4');
  await writeFile(source, 'video-bytes');
  let id = '';
  const base = () => `http://127.0.0.1:${port}/api/live/file/${id}`;
  await page('a', (c) => { id = c.files[0]!.id; return { content: c.files[0]!.name }; });
  const args = { paths: ['片段.mp4'] };
  expect((await client().call('import_media', args, filesFor('import_media', args, dir))).content).toBe('片段.mp4');
  expect((await fetch(base(), { headers: { origin: 'https://evil.example' } })).status).toBe(403);
  const got = await fetch(base());
  expect([got.headers.get('content-type'), await got.text()]).toEqual(['video/mp4', 'video-bytes']);
  expect((await fetch(base())).status, '只能取一次').toBe(404);

  await client().call('export_video', {}, { write: target });
  expect((await fetch(base(), { method: 'PUT', body: 'movie' })).status).toBe(200);
  expect(await readFile(target, 'utf8')).toBe('movie');
  expect((await client().call('export_video', {}, { write: target })).content).toContain('文件已存在');
  expect((await client().call('import_media', {}, { read: [join(dir, 'none.mp4')] })).content).toContain('文件不存在');
  expect(() => filesFor('import_media', { paths: ['/etc/passwd'] }, dir)).toThrow('不支持');
  expect(() => filesFor('export_video', { path: 'a.sh' }, dir)).toThrow('.mp4');
  expect((await readdir(dir)).some((f) => f.endsWith('.part'))).toBe(false);
});

it('其他网站、没有口令的程序和冒充本机的域名都连不上', async () => {
  const p = await page('a'), url = `http://127.0.0.1:${port}/api/live/`, file = join(dir, 'home', `live-${port}.json`);
  const { token } = JSON.parse(await readFile(file, 'utf8')) as LiveEndpoint, body = JSON.stringify({ session: 's', agent: 'x', tool: 'undo', args: {} });
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
  const status = async (headers: Record<string, string>) => (await fetch(`${url}call`, { method: 'POST', headers, body })).status;
  expect(await status({})).toBe(403);
  expect(await status({ authorization: 'Bearer nope' })).toBe(403);
  expect(await status({ authorization: `Bearer ${token}`, origin: 'https://evil.example' })).toBe(403);
  const spoofed = await new Promise<number>((ok) => { httpRequest({ port, host: '127.0.0.1', path: '/api/live/status', headers: { host: 'evil.example', authorization: `Bearer ${token}` } }, (r) => { r.resume(); ok(r.statusCode!); }).end(); });
  expect(spoofed).toBe(403);
  expect(p.calls).toHaveLength(0);
  expect(await status({ authorization: `Bearer ${token}` })).toBe(200);
  for (const origin of ['https://evil.example', undefined]) await expect(new Promise((ok, bad) => { const ws = new WebSocket(`${url.replace('http', 'ws')}socket`, origin ? { origin } : {}); ws.once('open', ok); ws.once('error', bad); })).rejects.toThrow('403');
});

it('命令行操作页面；停掉的服务会被清理', async () => {
  const p = await page('a', (c) => (c.tool === 'view_frames' ? { content: '一帧', images: [{ mediaType: 'image/jpeg', base64: Buffer.from('jpg').toString('base64') }] } : c.tool === 'undo' ? { content: '不行', isError: true } : { content: 'ok' }));
  const cli = async (args: string[], stdin = '') => { let out = '', err = ''; const code = await main([...args, '--port', String(port)], { out: (s) => { out += s; }, err: (s) => { err += s; }, stdin: async () => stdin }); return { code, out, err }; };
  expect((await cli(['live'])).out).toContain('正在编辑「稿 a」');
  const none = await cli(['live', 'apply', '-'], '[]');
  expect([none.code, none.err]).toEqual([1, expect.stringContaining('「稿 a」（a）')]);
  expect((await cli(['live', 'apply', '-', '--draft', 'a', '--label', '标题'], '[{"name":"add_text","params":{}}]')).out).toBe('ok');
  expect(p.calls[0]).toMatchObject({ tool: 'apply_edits', args: { label: '标题', commands: [{ name: 'add_text' }] } });
  const shot = /图片：(.+)$/.exec((await cli(['live', 'view_frames', '{"timesMs":[0]}', '--draft', 'a'])).out)![1]!;
  expect(await readFile(shot, 'utf8')).toBe('jpg');
  await rm(join(shot, '..'), { recursive: true });
  expect(await cli(['live', 'undo', '--draft', 'a'])).toMatchObject({ code: 1, err: '不行' });
  const gone = createServer();
  await new Promise<void>((ok) => gone.listen(0, '127.0.0.1', ok));
  const dead = (gone.address() as AddressInfo).port;
  await new Promise((ok) => gone.close(ok));
  await writeFile(join(dir, 'home', `live-${dead}.json`), JSON.stringify({ port: dead, token: 'x', pid: 1 }));
  expect(await main(['live', '--port', String(dead)], { out: () => undefined, err: () => undefined, stdin: async () => '' })).toBe(1);
  expect(await readdir(join(dir, 'home'))).toEqual([`live-${port}.json`]);
  hub.close();
  expect(await readdir(join(dir, 'home'))).toEqual([]);
});
