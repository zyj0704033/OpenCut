import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { isLocal, isSameOrigin } from '../local.ts';
import { PROGRAMS, agentArgs, createReader, explain, type Program, type Setup } from './agents.ts';
import { ARENA_PATH, type AgentInfo, type AgentKind, type LaunchInfo, type RunEvent, type RunRequest } from './protocol.ts';
import { contestProjects, workspaceDir } from '../graphic/workspace.ts';
import { createVersions, type VersionServer } from './versions.ts';

const TIMEOUT_MS = 20 * 60_000, KILL_MS = 3000, MAX_BODY = 256 * 1024, MAX_PROMPT = 20_000;
/** 必须以字母或数字开头，不会被当成命令行选项 */
const MODEL = /^[A-Za-z0-9][\w.:/@[\]-]{0,119}$/, DRAFT = /^[A-Za-z0-9][\w-]{0,99}$/;
/** 服务本身可能是从 Claude Code 里启动的，这些会影响选手的表现 */
const INHERITED = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(SESSION|CHILD|MESSAGING|ENTRYPOINT|EXECPATH)\w*)$/;

class BadRequest extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}
export const promptFor = (r: Pick<RunRequest, 'draftId' | 'draftName' | 'prompt'>): string => `用 OpenCut 剪辑草稿「${r.draftName}」（编号 ${r.draftId}），只改这一份。我想要：${r.prompt}`;
/** POSIX shell 的引号：单引号里除了单引号本身，其余都原样保留 */
export const quote = (s: string): string => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`);

function parseRequest(body: string): RunRequest | (Omit<RunRequest, 'agent'> & { agent: AgentKind }) {
  let r: Record<string, unknown>;
  try { r = JSON.parse(body) as Record<string, unknown>; } catch { throw new BadRequest('请求内容不是 JSON'); }
  const { agent, model, version, edit, draftId, draftName, prompt } = r ?? {};
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'other') throw new BadRequest('不支持这个 Agent');
  if (typeof model !== 'string' || (model && !MODEL.test(model))) throw new BadRequest('模型名只能包含字母、数字和 . - _ : / @ [ ]');
  if (typeof version !== 'string' || typeof edit !== 'string') throw new BadRequest('缺少版本或编辑方式');
  if (typeof draftId !== 'string' || !DRAFT.test(draftId)) throw new BadRequest('草稿编号不正确');
  if (typeof draftName !== 'string' || draftName.length > 300) throw new BadRequest('草稿名不正确');
  if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > MAX_PROMPT || prompt.includes('\0')) throw new BadRequest(`要求不能为空，也不能超过 ${MAX_PROMPT} 字`);
  return { agent, model, version, edit: edit as RunRequest['edit'], draftId, draftName: draftName.replace(/[\0-\x1f]+/g, ' '), prompt: prompt.trim() };
}
/** 边收边数，超出就不再读 */
async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of request) { size += (c as Buffer).length; if (size > MAX_BODY) throw new BadRequest('请求内容过大', 413); chunks.push(c as Buffer); }
  return Buffer.concat(chunks).toString('utf8');
}
/** 连同它启动的 MCP 服务一起结束 */
function killGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return;
  if (process.platform === 'win32') { execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => undefined); return; }
  try { process.kill(-child.pid, signal); } catch { /* 已经结束 */ }
}

export interface ArenaService {
  /** 处理了请求返回 true；与自己无关的路径返回 false */
  handle(request: IncomingMessage, response: ServerResponse): boolean;
  /** 接到 HTTP 服务上，取得端口，并随它一起关闭 */
  attach(server: Server): void;
  close(): void;
}
/** 应用自己的服务器附带的评测服务：列出可比较的版本，用用户自己的账号在本机启动 Agent。只接受本应用的页面 */
export function createArenaService(options: { /** 仓库目录 */ root: string; timeoutMs?: number }): ArenaService {
  const versions = createVersions(options.root), running = new Set<() => void>();
  let port = 0;
  const json = (response: ServerResponse, status: number, body: unknown): void => { if (!response.destroyed) response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body)); };

  const agents = (): Promise<AgentInfo[]> => Promise.all((Object.keys(PROGRAMS) as Program[]).map((kind) => new Promise<AgentInfo>((done) => {
    execFile(kind, ['--version'], { timeout: 8000 }, (error, out) => done({ kind, installed: (error as NodeJS.ErrnoException | null)?.code !== 'ENOENT', version: /\d+\.\d+[\w.-]*/.exec(out)?.[0] ?? null }));
  })));

  function mcpFor(server: VersionServer, { edit, draftId }: Pick<RunRequest, 'edit' | 'draftId'>): Setup['mcp'] {
    const lock = pathToFileURL(join(import.meta.dirname, 'lock.ts'));
    lock.searchParams.set('draft', draftId);
    return { command: process.execPath, args: [...(server.lockable ? [] : ['--import', lock.href]), server.main, 'mcp', '--port', String(port), ...(edit === 'default' ? [] : ['--edit', edit]), ...(server.lockable ? ['--draft', draftId] : [])] };
  }
  async function setup(r: Pick<RunRequest, 'version' | 'edit' | 'draftId' | 'model'>): Promise<Setup> {
    const server = await versions.open(r.version).catch((e: Error) => { throw new BadRequest(`取不出这个版本：${e.message.split('\n')[0]}`, 500); });
    if (!server) throw new BadRequest(r.version.includes('+') ? '开始时的那份代码已经清理掉了，请重跑' : '没有这个版本，或它太旧、还不能操作网页');
    if (!server.editChoices.includes(r.edit)) throw new BadRequest('这个版本不支持所选的编辑方式');
    const { OPENCUT_HOME, OPENCUT_GRAPHICS } = process.env;
    return { mcp: mcpFor(server, r), model: r.model, env: { ...(OPENCUT_HOME ? { OPENCUT_HOME } : {}), ...(OPENCUT_GRAPHICS ? { OPENCUT_GRAPHICS } : {}), OPENCUT_GRAPHIC_PROJECTS: contestProjects(r.draftId) } };
  }

  async function launch(r: ReturnType<typeof parseRequest>): Promise<LaunchInfo> {
    const s = await setup(r), prompt = promptFor(r);
    // 空的临时目录：免得 Agent 读到所在项目的说明。放在子 shell 里，不改变用户终端的目录
    const command = r.agent === 'other' || process.platform === 'win32' ? null : `(d=$(mktemp -d) && cd "$d" && ${[r.agent, ...agentArgs(r.agent, s, true), prompt].map(quote).join(' ')}; rm -rf "$d")`;
    return { command, mcp: s.mcp, prompt };
  }

  /** 进程退出前来不及等待，直接结束全部 */
  function close(): void { for (const stop of [...running]) stop(); }
  // Ctrl+C 只到得了前台进程组，Agent 在自己的进程组里，要替它转达
  const onSignal = (signal: NodeJS.Signals): void => { close(); if (!process.listenerCount(signal)) process.kill(process.pid, signal); };
  const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  function track(stop: () => void): () => void {
    if (!running.size) { process.once('exit', close); for (const s of SIGNALS) process.once(s, onSignal); }
    running.add(stop);
    return () => { if (running.delete(stop) && !running.size) { process.off('exit', close); for (const s of SIGNALS) process.off(s, onSignal); } };
  }

  function run(r: RunRequest, s: Setup, response: ServerResponse): void {
    const started = Date.now(), reader = createReader(r.agent, r.model), send = (e: RunEvent): void => { if (!response.destroyed && !response.writableEnded) response.write(`${JSON.stringify(e)}\n`); };
    response.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' });
    send({ type: 'started', atMs: started });
    const cwd = mkdtempSync(join(tmpdir(), 'opencut-arena-'));
    const child = spawn(r.agent, agentArgs(r.agent, s, false), { cwd, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'], env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !INHERITED.test(k))) });
    let errors = '', force: ReturnType<typeof setTimeout> | undefined, ended: Extract<RunEvent, { type: 'failed' }> | null = null, settled = false;
    // 动效的源码已经随片段存进草稿，工作区里的不必留
    const cleanup = () => { for (const dir of [cwd, join(workspaceDir(), contestProjects(r.draftId))]) rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); };
    const untrack = track(() => { killGroup(child, 'SIGKILL'); cleanup(); });
    /** 先请它自己退出，不听再强制结束 */
    const stop = (why: typeof ended): void => {
      if (settled || force) return;
      ended = why;
      killGroup(child, 'SIGTERM');
      force = setTimeout(() => killGroup(child, 'SIGKILL'), KILL_MS);
    };
    const timer = setTimeout(() => stop({ type: 'failed', message: `超过 ${Math.round((options.timeoutMs ?? TIMEOUT_MS) / 60_000)} 分钟还没做完，已停止` }), options.timeoutMs ?? TIMEOUT_MS);
    const finish = (event: Extract<RunEvent, { type: 'failed' }> | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer); clearTimeout(force);
      killGroup(child, 'SIGKILL');
      untrack();
      try { cleanup(); } catch { /* 留在系统临时目录里，由系统清理 */ }
      const metrics = { seconds: Math.round((Date.now() - started) / 100) / 10, ...reader.metrics };
      send(event ? { ...event, metrics } : { type: 'done', metrics });
      response.end();
    };
    response.once('close', () => stop(null));
    child.once('error', (e: NodeJS.ErrnoException) => finish({ type: 'failed', ...(e.code === 'ENOENT' ? { message: `这台电脑上没有找到 ${r.agent} 命令`, hint: PROGRAMS[r.agent].install } : { message: `${PROGRAMS[r.agent].name} 启动失败`, hint: e.message }) }));
    child.stdin.on('error', () => undefined).end(promptFor(r));
    child.stderr.setEncoding('utf8').on('data', (t: string) => { errors = (errors + t).slice(-4000); });
    createInterface({ input: child.stdout }).on('line', (line) => {
      for (const e of reader.read(line)) send(e);
      if (reader.disconnected) stop({ type: 'failed', message: `${PROGRAMS[r.agent].name} 没有接上 OpenCut`, hint: '确认 OpenCut 的依赖已装好（在项目目录运行 npm install），再试一次' });
    });
    // 命令本身退出后，它留下的子进程可能还占着输出
    child.once('exit', () => { setTimeout(() => { if (!settled) killGroup(child, 'SIGKILL'); }, KILL_MS).unref(); });
    child.once('close', (code) => finish(ended ?? (reader.finished && !code ? null : { type: 'failed', ...explain(r.agent, reader.error || errors, r.model) })));
  }

  async function post(route: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (route === 'freeze') { await readBody(request); json(response, 200, await versions.freeze()); return; }
    const r = parseRequest(await readBody(request));
    if (route === 'launch') { json(response, 200, await launch(r)); return; }
    if (r.agent === 'other') throw new BadRequest('这个 Agent 只能手动运行');
    const s = await setup(r);
    // 准备旧版本期间页面可能已经离开
    if (!response.destroyed) run(r as RunRequest, s, response);
  }

  function handle(request: IncomingMessage, response: ServerResponse): boolean {
    const path = (request.url ?? '/').split('?')[0]!;
    if (!path.startsWith(ARENA_PATH)) return false;
    const route = path.slice(ARENA_PATH.length), refuse = (status: number, error: string) => { json(response, status, { error }); return true; };
    const fail = (e: unknown) => json(response, e instanceof BadRequest ? e.status : 500, { error: (e as Error).message });
    if (!isLocal(request)) return refuse(403, '只接受本机访问');
    if (!isSameOrigin(request)) return refuse(403, '只接受 OpenCut 页面的请求');
    if (route === 'agents' || route === 'versions') {
      if (request.method !== 'GET') return refuse(405, '不支持的请求方法');
      void (route === 'agents' ? agents() : versions.list()).then((v) => json(response, 200, v)).catch(fail);
      return true;
    }
    if (route !== 'launch' && route !== 'run' && route !== 'freeze') return refuse(404, '没有这个接口');
    if (request.method !== 'POST') return refuse(405, '不支持的请求方法');
    // 会启动程序：必须是页面里的脚本发出的，表单和别的程序都不行
    if (!request.headers.origin) return refuse(403, '只接受 OpenCut 页面的请求');
    if (!/^application\/json\s*(;|$)/i.test(request.headers['content-type'] ?? '')) return refuse(415, '内容类型应为 application/json');
    if (Number(request.headers['content-length'] ?? 0) > MAX_BODY) return refuse(413, '请求内容过大');
    void post(route, request, response).catch(fail);
    return true;
  }
  return {
    handle, close,
    attach(server) {
      const learn = () => { port = (server.address() as AddressInfo).port; };
      if (server.listening) learn(); else server.once('listening', learn);
      server.once('close', close);
    },
  };
}
