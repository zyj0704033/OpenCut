import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { agentArgs, createReader, explain } from '../src/arena/agents.ts';
import { frozenId, type AgentInfo, type LaunchInfo, type RunEvent, type VersionInfo } from '../src/arena/protocol.ts';
import { createArenaService, promptFor, quote, type ArenaService } from '../src/arena/service.ts';

vi.setConfig({ testTimeout: 30_000 });
let dir: string, repo: string, server: Server, service: ArenaService, base: string;
const path = process.env.PATH, home = process.env.OPENCUT_HOME, commits: string[] = [];
const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { encoding: 'utf8' }).trim();
const put = (file: string, text: string) => { mkdirSync(dirname(join(repo, file)), { recursive: true }); writeFileSync(join(repo, file), text); };
const commit = (title: string) => { git('add', '-A'); git('commit', '-qm', title); commits.push(git('rev-parse', 'HEAD')); };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (ok: () => boolean) => { for (let i = 0; i < 300 && !ok(); i++) await new Promise((r) => setTimeout(r, 50)); expect(ok()).toBe(true); };

/** 假的 claude 与 codex：记下收到的参数，按模型名决定怎么表现 */
const FAKE = `#!${process.execPath}
const { writeFileSync, readFileSync } = require('node:fs'), { spawn } = require('node:child_process'), { basename } = require('node:path');
const args = process.argv.slice(2), program = basename(process.argv[1]), out = (e) => console.log(typeof e === 'string' ? e : JSON.stringify(e));
if (args[0] === '--version') { out(program + '-cli 1.2.3'); process.exit(); }
const model = args[args.indexOf('--model') + 1], prompt = readFileSync(0, 'utf8');
writeFileSync(process.env.FAKE_LOG, JSON.stringify({ args, prompt, cwd: process.cwd(), nested: process.env.CLAUDECODE ?? null }));
if (model === 'hang') {
  const helper = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  process.on('SIGTERM', () => {});
  writeFileSync(process.env.FAKE_LOG + '.pid', process.pid + ' ' + helper.pid);
  setInterval(() => {}, 1000);
} else if (model === 'offline') {
  out({ type: 'system', subtype: 'init', model, mcp_servers: [{ name: 'opencut', status: 'failed' }] }); setInterval(() => {}, 1000);
} else if (model === 'crash') { console.error('error: something odd'); process.exit(3); }
else if (program === 'claude') {
  out({ type: 'system', subtype: 'init', model: 'claude-real', mcp_servers: [{ name: 'opencut', status: 'connected' }] });
  if (model === 'nologin') { out({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' }); process.exit(1); }
  out('not json');
  out({ type: 'assistant', message: { content: [{ type: 'text', text: '先看看' }] } });
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'mcp__opencut__run_script', input: { label: '加标题', code: 'x' } }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', is_error: true, content: [{ type: 'text', text: '{"ok":false,"error":{"message":"第 1 行有误"}}' }] }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: '做好了', total_cost_usd: 0.5, usage: { input_tokens: 1, cache_read_input_tokens: 20, cache_creation_input_tokens: 300, output_tokens: 7 } });
} else {
  out({ type: 'thread.started', thread_id: 't' }); out({ type: 'turn.started' });
  if (model === 'limit') { out({ type: 'error', message: "You've hit your usage limit. Try again later." }); out({ type: 'turn.failed', error: { message: "You've hit your usage limit. Try again later." } }); process.exit(1); }
  const call = { id: 'item_0', type: 'mcp_tool_call', server: 'opencut', tool: 'get_editor_state', arguments: {}, result: null, error: null, status: 'in_progress' };
  out({ type: 'item.started', item: call });
  out({ type: 'item.completed', item: { ...call, status: 'completed', result: { content: [], structured_content: null } } });
  out({ type: 'item.started', item: { ...call, id: 'item_1', tool: 'undo' } });
  out({ type: 'item.completed', item: { ...call, id: 'item_1', tool: 'undo', status: 'failed', error: { message: '没有可以撤销的修改' } } });
  out({ type: 'item.completed', item: { id: 'item_2', type: 'agent_message', text: '完成' } });
  out({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 80, output_tokens: 9, reasoning_output_tokens: 4 } });
}
`;
const MAIN = "import { core } from '@opencut/core'; console.log(core, process.argv.slice(2).join(' '));";
/** 与真的一样：脚本进程只能读它那一版自己的目录 */
const SCRIPT = "import { execFileSync } from 'node:child_process'; import { join, resolve } from 'node:path'; const root = resolve(import.meta.dirname, '../../..'); process.stdout.write(execFileSync(process.execPath, ['--permission', `--allow-fs-read=${root}`, join(import.meta.dirname, 'worker.ts')], { encoding: 'utf8' }));", WORKER = "import { core } from '@opencut/core'; import { dep } from 'dep'; console.log(core, dep);";

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'opencut-arena-test-'))); repo = join(dir, "it's a repo");
  mkdirSync(join(dir, 'bin')); mkdirSync(repo);
  for (const name of ['claude', 'codex']) { writeFileSync(join(dir, 'bin', name), FAKE); chmodSync(join(dir, 'bin', name), 0o755); }
  process.env.PATH = `${join(dir, 'bin')}:${path}`; process.env.FAKE_LOG = join(dir, 'log'); process.env.CLAUDECODE = '1'; delete process.env.OPENCUT_HOME;
  git('init', '-qb', 'main');
  put('packages/core/package.json', '{"type":"module","exports":"./index.ts"}'); put('packages/core/index.ts', "export const core: string = 'core-1';");
  put('packages/cli/src/mcp.ts', 'file only'); put('packages/cli/src/cli.ts', "case 'mcp':"); put('packages/cli/src/main.ts', MAIN); put('packages/cli/test/x.test.ts', ''); put('.gitignore', '.opencut/\nnode_modules/'); commit('太旧');
  put('node_modules/dep/package.json', '{"type":"module","exports":"./index.js","dependencies":{"deeper":"1"}}'); put('node_modules/dep/index.js', "export { dep } from 'deeper';"); put('node_modules/dep/index.d.ts', ''); put('node_modules/deeper/package.json', '{"type":"module","exports":"./index.js"}'); put('node_modules/deeper/index.js', "export const dep = 'dep-ok';");
  put('packages/cli/src/mcp.ts', 'createLiveClient()'); commit('能连网页'); git('tag', '-am', 'x', 'v1');
  put('packages/cli/src/cli.ts', "edit: { type: 'string' }\ncase 'mcp': serve({ draft: v.draft })"); put('packages/core/index.ts', "export const core: string = 'core-2';"); put('packages/core/package.json', '{"type":"module","exports":"./index.ts","dependencies":{"dep":"1"}}'); put('packages/cli/src/script.ts', SCRIPT); put('packages/cli/src/worker.ts', WORKER); commit('能写脚本\t新');
  service = createArenaService({ root: repo });
  server = createServer((q, s) => { if (!service.handle(q, s)) s.writeHead(404).end(); });
  service.attach(server);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { service.close(); server.closeAllConnections(); await new Promise((ok) => server.close(ok)); process.env.PATH = path; delete process.env.CLAUDECODE; delete process.env.FAKE_LOG; if (home) process.env.OPENCUT_HOME = home; rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { rmSync(join(dir, 'log'), { force: true }); rmSync(join(dir, 'log.pid'), { force: true }); });

const request = { agent: 'claude', model: '', version: 'current', edit: 'default', draftId: 'trial_1', draftName: '样片', prompt: "加个标题：it's $(whoami)\n第二行" };
const post = (route: string, body: unknown, headers: Record<string, string> = {}, signal?: AbortSignal) => fetch(`${base}/api/arena/${route}`, { method: 'POST', headers: { origin: base, 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body), ...(signal ? { signal } : {}) });
const run = async (change: object): Promise<RunEvent[]> => { const r = await post('run', { ...request, ...change }); expect(r.status).toBe(200); return (await r.text()).trim().split('\n').map((l) => JSON.parse(l) as RunEvent); };
const seen = () => JSON.parse(readFileSync(join(dir, 'log'), 'utf8')) as { args: string[]; prompt: string; cwd: string; nested: string | null };

it('列出本机的 Agent 与可比较的版本', async () => {
  expect(await (await fetch(`${base}/api/arena/agents`)).json() as AgentInfo[]).toEqual([{ kind: 'claude', installed: true, version: '1.2.3' }, { kind: 'codex', installed: true, version: '1.2.3' }]);
  const list = async () => await (await fetch(`${base}/api/arena/versions`)).json() as VersionInfo[];
  const [current, ...rest] = await list();
  expect(current).toMatchObject({ id: 'current', commit: commits[2], changes: '', names: ['main'], tagged: false, before: [commits[1]], title: '能写脚本\t新', editChoices: ['default', 'code', 'tools', 'both'] });
  expect(rest.map((v) => [v.id, v.names, v.editChoices.length]).sort()).toEqual([[commits[1], ['v1'], 1], [commits[2], ['main'], 4]].sort());
  const changed = async (text: string) => { put('packages/core/new.ts', text); return (await list())[0]!.changes; }, [one, two, again] = [await changed('1'), await changed('2'), await changed('1')]; rmSync(join(repo, 'packages/core/new.ts'));
  expect([one !== '', one === two, one === again]).toEqual([true, false, true]);
  // 目录链接和读不了的文件不影响列表
  symlinkSync(tmpdir(), join(repo, 'packages/linkdir')); put('packages/core/secret', ''); chmodSync(join(repo, 'packages/core/secret'), 0);
  try { const odd = await list(); expect(odd.length).toBe(3); expect(odd[0]!.changes).toMatch(/^[0-9a-f]{8}$/); expect((await list())[0]!.changes).toBe(odd[0]!.changes); } finally { rmSync(join(repo, 'packages/linkdir')); rmSync(join(repo, 'packages/core/secret')); }
});

it('并行的分支不算以前的版本', async () => {
  git('checkout', '-qb', 'side', commits[1]!); put('packages/core/side.ts', ''); commit('并行'); const side = commits.pop()!; git('checkout', '-q', 'main');
  try {
    const list = await (await fetch(`${base}/api/arena/versions`)).json() as VersionInfo[], of = (id: string) => list.find((v) => v.id === id)!;
    expect([of('current').before, of(side).before, of(commits[1]!).before]).toEqual([[commits[1]], [commits[1]], []]);
    expect([of(commits[1]!).tagged, of(side).tagged]).toEqual([true, false]);
  } finally { git('branch', '-qD', 'side'); }
});

const scriptOf = (main: string) => execFileSync(process.execPath, [main.replace(/main\.ts$/, 'script.ts')], { encoding: 'utf8' }).trim();
it('取出的旧版本能运行脚本：依赖是目录里的真实文件；早先取出、缺依赖的会补上', async () => {
  const open = async () => (await (await post('launch', { ...request, agent: 'other', version: commits[2] })).json() as LaunchInfo).mcp.args.find((a) => a.endsWith('main.ts'))!;
  const main = await open(), modules = join(repo, '.opencut/versions', commits[2]!, 'node_modules');
  expect(scriptOf(main)).toBe('core-2 dep-ok');
  expect(readdirSync(join(modules, 'dep')).sort()).toEqual(['index.js', 'package.json']);
  rmSync(join(modules, 'dep'), { recursive: true });
  expect(scriptOf(await open())).toBe('core-2 dep-ok');
});

it('开始时把当前代码存成固定的一份，之后再改不影响它', async () => {
  const freeze = async () => await (await post('freeze', {})).json() as VersionInfo;
  // 没有修改时就用那个提交
  expect(frozenId(await freeze())).toBe(commits[2]);
  put('packages/core/index.ts', "export const core: string = 'core-3';"); put('packages/core/extra.ts', ''); rmSync(join(repo, 'packages/cli/test/x.test.ts'));
  try {
    const info = await freeze(), version = frozenId(info);
    expect(version).toBe(`${commits[2]}+${info.changes}`);
    put('packages/core/index.ts', "export const core: string = 'core-4';");
    const { mcp } = await (await post('launch', { ...request, agent: 'other', version })).json() as LaunchInfo;
    expect(execFileSync(mcp.command, mcp.args, { encoding: 'utf8' })).toMatch(/^core-3 mcp --port \d+ --draft trial_1\n$/);
    expect(scriptOf(mcp.args[0]!)).toBe('core-3 dep-ok');
    const later = await freeze();
    expect(later.changes).not.toBe(info.changes);
    rmSync(join(repo, '.opencut/versions', version), { recursive: true });
    expect((await post('launch', { ...request, version })).status).toBe(400);
  } finally { git('checkout', '-q', '.'); rmSync(join(repo, 'packages/core/extra.ts')); }
});

it('不是 Git 仓库时只有当前代码', async () => {
  const plain = createArenaService({ root: dir }), s = createServer((q, r) => { plain.handle(q, r); });
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const list = await (await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/arena/versions`)).json() as VersionInfo[];
  expect(list.map((v) => v.id)).toEqual(['current']);
  await new Promise((ok) => s.close(ok));
});

it('旧版本取出后用自己那一版的 core，同时请求只留一份', async () => {
  const old = { ...request, agent: 'other', version: commits[1] };
  const [a] = await Promise.all([1, 2, 3].map(async () => await (await post('launch', old)).json() as LaunchInfo));
  expect(a!.command).toBeNull();
  // 旧版本自己锁不住草稿，由 lock.ts 锁定
  expect(a!.mcp.args[0]).toBe('--import'); expect(a!.mcp.args[1]).toMatch(/lock\.ts\?draft=trial_1$/); expect(a!.mcp.args).not.toContain('--draft');
  expect(execFileSync(a!.mcp.command, a!.mcp.args, { encoding: 'utf8' })).toMatch(/^core-1 mcp --port \d+\n$/);
  const versions = join(repo, '.opencut/versions');
  expect(readdirSync(versions)).toContain(commits[1]); expect(existsSync(join(versions, commits[1]!, 'packages/cli/test'))).toBe(false);
  expect(git('status', '--porcelain')).toBe('');
  const newer = await (await post('launch', { ...old, version: commits[2], edit: 'tools' })).json() as LaunchInfo;
  expect(execFileSync(newer.mcp.command, newer.mcp.args, { encoding: 'utf8' })).toMatch(/^core-2 mcp --port \d+ --edit tools\n$/);
  expect(newer.mcp.args[1]).toMatch(/lock\.ts\?draft=trial_1$/);
});

it('运行 claude：参数、提示词、事件与用量', async () => {
  const events = await run({ model: 'sonnet' });
  expect(events.map((e) => e.type)).toEqual(['started', 'say', 'call', 'call_failed', 'done']);
  expect(events[2]).toEqual({ type: 'call', tool: 'run_script', detail: '用脚本修改草稿：加标题' });
  expect(events[3]).toEqual({ type: 'call_failed', tool: 'run_script', message: '第 1 行有误' });
  expect(events[4]).toMatchObject({ metrics: { calls: 1, errors: 1, inputTokens: 321, outputTokens: 7, cost: 0.5, model: 'claude-real', summary: '做好了', seconds: expect.any(Number) } });
  const { args, prompt, cwd, nested } = seen(), config = JSON.parse(args[args.indexOf('--mcp-config') + 1]!) as { mcpServers: { opencut: { args: string[] } } };
  expect(prompt).toBe(promptFor(request)); expect(args.join()).not.toContain('whoami'); expect(nested).toBeNull();
  expect(args).toEqual(expect.arrayContaining(['-p', '--strict-mcp-config', 'mcp__opencut'])); expect(args[args.indexOf('--tools') + 1]).toBe('');
  expect(config.mcpServers.opencut.args).toEqual([join(repo, 'packages/cli/src/main.ts'), 'mcp', '--port', new URL(base).port, '--draft', 'trial_1']);
  expect(cwd).toContain('opencut-arena-'); expect(existsSync(cwd)).toBe(false);
});

it('运行 codex：参数、事件与用量', async () => {
  const events = await run({ agent: 'codex', model: 'gpt-x', edit: 'code' });
  expect(events.map((e) => e.type)).toEqual(['started', 'call', 'call', 'call_failed', 'say', 'done']);
  expect(events[3]).toEqual({ type: 'call_failed', tool: 'undo', message: '没有可以撤销的修改' });
  expect(events[5]).toMatchObject({ metrics: { calls: 2, errors: 1, inputTokens: 100, outputTokens: 9, cost: null, model: 'gpt-x', summary: '完成' } });
  const { args, prompt } = seen();
  expect(args.slice(0, 7)).toEqual(['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--sandbox', 'read-only']); expect(args.at(-1)).toBe('-');
  expect(args).toEqual(expect.arrayContaining(['approval_policy="never"', 'mcp_servers.opencut.default_tools_approval_mode="approve"', 'features.shell_tool=false']));
  expect(JSON.parse(args.find((a) => a.startsWith('mcp_servers.opencut.args='))!.split(/=(.*)/s)[1]!)).toContain('--edit');
  expect(prompt).toBe(promptFor(request));
});

it('失败时说明原因', async () => {
  const last = async (change: object) => (await run(change)).at(-1);
  expect(await last({ model: 'nologin' })).toMatchObject({ type: 'failed', message: expect.stringContaining('没有登录'), hint: expect.stringContaining('claude') });
  expect(await last({ agent: 'codex', model: 'limit' })).toMatchObject({ type: 'failed', message: expect.stringContaining('额度') });
  expect(await last({ model: 'offline' })).toMatchObject({ type: 'failed', message: expect.stringContaining('没有接上 OpenCut') });
  expect(await last({ model: 'crash' })).toMatchObject({ type: 'failed', hint: 'error: something odd', metrics: { inputTokens: null, cost: null } });
  process.env.PATH = '/usr/bin-none';
  try { expect(await last({})).toMatchObject({ type: 'failed', message: expect.stringContaining('没有找到 claude') }); } finally { process.env.PATH = `${join(dir, 'bin')}:${path}`; }
  expect(explain('claude', "There's an issue with the selected model (x). It may not exist or you may not have access to it.", 'x').message).toBe('模型「x」用不了');
  expect(explain('codex', "error: unexpected argument '--ephemeral' found", '').message).toContain('太旧');
});

it('页面断开时结束整个进程组，不理会 SIGTERM 的也会被强制结束', async () => {
  const abort = new AbortController(), response = await post('run', { ...request, model: 'hang' }, {}, abort.signal);
  void response.text().catch(() => undefined);
  await until(() => existsSync(join(dir, 'log.pid')) && readFileSync(join(dir, 'log.pid'), 'utf8').includes(' '));
  const pids = readFileSync(join(dir, 'log.pid'), 'utf8').split(' ').map(Number), { cwd } = seen();
  expect(pids.every(alive)).toBe(true);
  abort.abort();
  await until(() => !pids.some(alive) && !existsSync(cwd));
});

it('服务关闭与超时都会结束正在运行的 Agent', async () => {
  const serve = async (timeoutMs?: number) => {
    const arena = createArenaService({ root: repo, ...(timeoutMs ? { timeoutMs } : {}) }), s = createServer((q, r) => { arena.handle(q, r); });
    arena.attach(s);
    await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
    const origin = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
    return { arena, start: () => fetch(`${origin}/api/arena/run`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ ...request, model: 'hang' }) }).then((r) => r.text()), stop: () => new Promise((ok) => { s.close(ok); s.closeAllConnections(); }) };
  };
  const short = await serve(200);
  expect(await short.start()).toContain('已停止');
  await short.stop();
  rmSync(join(dir, 'log.pid'), { force: true });
  const long = await serve(), text = long.start().catch(() => '');
  await until(() => existsSync(join(dir, 'log.pid')) && readFileSync(join(dir, 'log.pid'), 'utf8').includes(' '));
  const pids = readFileSync(join(dir, 'log.pid'), 'utf8').split(' ').map(Number);
  long.arena.close(); await text;
  await until(() => !pids.some(alive));
  await long.stop();
});

it('拒绝跨源、非本机和不是页面脚本发出的请求', async () => {
  expect((await post('run', request, { origin: 'https://evil.example' })).status).toBe(403);
  expect((await post('run', request, { 'content-type': 'text/plain' })).status).toBe(415);
  expect((await post('run', 'x'.repeat(300_000))).status).toBe(413);
  const raw = (headers: Record<string, string>, method = 'POST', route = 'run') => new Promise<number>((ok, bad) => { const q = httpRequest(`${base}/api/arena/${route}`, { method, headers }, (r) => { r.resume(); ok(r.statusCode!); }); q.on('error', bad); q.end(method === 'POST' ? JSON.stringify(request) : undefined); });
  expect(await raw({ 'content-type': 'application/json' })).toBe(403);
  expect(await raw({ 'content-type': 'application/json' }, 'POST', 'freeze')).toBe(403);
  expect(await raw({ host: 'evil.example', origin: 'http://evil.example', 'content-type': 'application/json' })).toBe(403);
  expect(await raw({ origin: 'https://evil.example' }, 'GET', 'versions')).toBe(403);
  expect(await raw({ 'sec-fetch-site': 'cross-site' }, 'GET', 'agents')).toBe(403);
  expect(await raw({}, 'GET', 'run')).toBe(405);
  expect(existsSync(join(dir, 'log'))).toBe(false);
});

it('拒绝带有注入的模型名、版本和草稿编号', async () => {
  for (const change of [{ model: '--dangerously-skip-permissions' }, { model: 'a b' }, { model: 'x;id' }, { model: 'x"\n' }, { version: '--output=/tmp/x' }, { version: 'main' }, { version: 'HEAD~1' }, { version: '0'.repeat(40) }, { version: commits[0] }, { version: commits[1], edit: 'code' }, { edit: '--root' }, { draftId: '--root=/' }, { agent: 'bash' }, { agent: 'other' }, { prompt: ' ' }, { prompt: null }])
    expect((await post('run', { ...request, ...change })).status, JSON.stringify(change)).toBe(400);
  expect((await post('run', 'null')).status).toBe(400); expect((await post('launch', '{')).status).toBe(400);
  expect(existsSync(join(dir, 'log'))).toBe(false);
});

it('手动运行的命令粘贴到终端就能用', async () => {
  for (const agent of ['claude', 'codex'] as const) {
    const { command, prompt } = await (await post('launch', { ...request, agent, model: 'opus[1m]' })).json() as LaunchInfo;
    for (const shell of ['sh', 'bash']) {
      execFileSync(shell, ['-c', command!], { cwd: repo, input: '' });
      const { args, cwd } = seen();
      expect(args.at(-1)).toBe(prompt); expect(args[args.indexOf('--model') + 1]).toBe('opus[1m]'); expect(args).not.toContain('-p'); expect(args).not.toContain('exec');
      expect(args.slice(0, -1)).toEqual(agentArgs(agent, { model: 'opus[1m]', env: { OPENCUT_GRAPHIC_PROJECTS: 'contest/trial_1' }, mcp: { command: process.execPath, args: [join(repo, 'packages/cli/src/main.ts'), 'mcp', '--port', new URL(base).port, '--draft', 'trial_1'] } }, true));
      expect(cwd).not.toContain(repo); expect(existsSync(cwd)).toBe(false);
    }
  }
  expect(quote("a'b")).toBe(`'a'\\''b'`); expect(quote('')).toBe("''");
});

it('codex 出错后又恢复的，以最终结果为准', () => {
  const reader = createReader('codex', '');
  reader.read('{"type":"error","message":"Reconnecting"}'); reader.read('{"type":"turn.completed","usage":{"input_tokens":1,"output_tokens":2}}');
  expect(reader.finished).toBe(true); expect(reader.metrics.model).toBeNull();
});
