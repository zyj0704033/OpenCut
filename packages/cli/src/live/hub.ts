import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { rename, rm } from 'node:fs/promises';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname, extname } from 'node:path';
import type { Duplex } from 'node:stream';
import { text } from 'node:stream/consumers';
import { pipeline } from 'node:stream/promises';
import { WebSocketServer, type WebSocket } from 'ws';
import { isArenaDraft } from '../arena/protocol.ts';
import { isLocal, isSameOrigin } from '../local.ts';
import { endpointDir, endpointPath } from './endpoint.ts';
import { FREE_TOOLS, LIVE_PATH, taskIdOf, type AgentRequest, type FromPage, type LiveEndpoint, type LiveReply, type LiveStatus, type PageState, type ToPage } from './protocol.ts';

/** 先催网页回复进展，再过一会儿仍没有动静才算无响应。计时放在这里：后台标签页的计时器会被浏览器放慢 */
const OVERDUE_MS = 40_000, DEAD_MS = 20_000, PING_MS = 25_000;
const MAX_MESSAGE = 128 * 1024 * 1024, MAX_REQUEST = 32 * 1024 * 1024;
const TYPES: Record<string, string> = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac' };

interface Page { socket: WebSocket; state: PageState; alive: boolean }
interface Waiting { page: Page; settle(reply: LiveReply): void }
interface Handout { path: string; mode: 'read' | 'write'; page: Page }

const failure = (message: string, hint?: string): LiveReply => ({ content: JSON.stringify({ ok: false, error: { message, ...(hint ? { hint } : {}) } }), isError: true });

const GONE = failure('OpenCut 页面在操作途中关闭或刷新了', '重新打开后先用 get_timeline 确认当前内容');
/** 重复执行没有副作用：遇上刚好关掉的窗口，可以换到还开着的窗口再来 */
const REPEATABLE: readonly string[] = ['open_draft', 'list_browser_drafts', 'list_smart_tools'];

export interface LiveHub {
  /** 处理了请求返回 true；与自己无关的路径返回 false */
  handle(request: IncomingMessage, response: ServerResponse): boolean;
  /** 接到 HTTP 服务上，监听成功后登记地址供智能体查找 */
  attach(server: Server): void;
  close(): void;
}
/**
 * 应用自己的服务器附带的中转：本地智能体（命令行、MCP）的操作交给打开着的网页执行，因此两边看到的始终是同一份草稿。
 * 智能体一侧凭只有当前用户能读的口令访问；网页一侧只接受本应用的页面。
 */
export function createLiveHub(options: { /** 仓库目录 */ root: string; overdueMs?: number }): LiveHub {
  const token = randomBytes(24).toString('hex'), pages = new Set<Page>(), waiting = new Map<string, Waiting>(), files = new Map<string, Handout>();
  /** 转到后台的任务在哪个页面上 */
  const tasks = new Map<string, Page>();
  /** 每个会话是不是评测选手，由第一次请求决定：选手为它的草稿，其余为 null */
  const contestants = new Map<string, string | null>();
  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE });
  let registered: string | null = null, address = '';

  const send = (page: Page, message: ToPage): void => page.socket.send(JSON.stringify(message));
  const json = (response: ServerResponse, status: number, body: unknown): void => { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(body)); };
  const authorized = (request: IncomingMessage): boolean => {
    const given = Buffer.from(/^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''), wanted = Buffer.from(token);
    return !request.headers.origin && given.length === wanted.length && timingSafeEqual(given, wanted);
  };
  const recent = (): Page[] => [...pages].filter((p) => p.state.activeAtMs > 0).sort((a, b) => b.state.activeAtMs - a.state.activeAtMs);
  const inArena = (p: Page): boolean => p.state.projectId !== null && isArenaDraft(p.state.projectId);
  const named = (p: Page) => `「${p.state.name}」（${p.state.projectId}）`;
  /** 锁定了草稿就只找它所在的窗口，绝不换成别的；没有锁定时取用户最近在看的编辑窗口 */
  function choose({ session, tool, args, draft }: AgentRequest): Page | LiveReply {
    const own = contestants.get(session) ?? null, wanted = tool === 'open_draft' || tool === 'get_editor_state' ? args.draftId || draft : draft;
    if (own && (draft !== own || wanted !== own)) return failure('正在进行 Agent 评测，不能换草稿', '只操作指定的那份草稿');
    if (!own && (draft && isArenaDraft(draft) || typeof wanted === 'string' && isArenaDraft(wanted))) return failure('这是 Agent 评测用的草稿，只有参加评测的 Agent 能操作');
    // 选手只看得到自己的那一份，其他智能体看不到选手的
    const all = recent().filter((p) => (own ? p.state.projectId === own : !inArena(p))), viewing = all[0];
    if (own && !viewing) return failure(`没有执行：草稿 ${own} 现在没有打开`, '停下来告诉用户，不要改别的草稿');
    if (!viewing) return failure('没有打开着的 OpenCut 页面', `请用户用 Chrome 打开 ${address}，或替用户打开它，然后重试`);
    if (tool === 'wait_task') return tasks.get(String(args.taskId)) ?? failure('没有这个任务，或结果已经取走', '用 get_timeline 查看当前内容');
    if (FREE_TOOLS.includes(tool)) return all.find((p) => tool === 'open_draft' && p.state.projectId === args.draftId) ?? viewing;
    const editing = all.find((p) => p.state.projectId);
    if (!draft) return editing ?? ([...pages].some(inArena) ? failure('正在进行 Agent 评测，没有打开着的其他草稿', '请用户在另一个窗口打开要编辑的草稿，或等评测结束') : viewing);
    const others = all.filter((p) => p.state.projectId).map(named);
    return all.find((p) => p.state.projectId === draft) ?? failure(`没有执行：草稿 ${draft} 现在没有打开${others.length ? `，打开着的是${others.join('、')}` : ''}`, '停下来告诉用户，请他打开这份草稿。不要改别的草稿，也不要自行打开；用户明确要求换草稿时才用 open_draft，或带上新的草稿编号调用 get_editor_state');
  }

  async function call(request: AgentRequest): Promise<LiveReply> {
    if (!contestants.has(request.session)) contestants.set(request.session, request.draft && isArenaDraft(request.draft) ? request.draft : null);
    const page = choose(request);
    if ('content' in page) return page;
    if (!page.state.enabled) return failure('用户暂停了本地 Agent 编辑', '请用户在 OpenCut 的「AI 助手 → 本地 Agent」里重新打开');
    const handed: { id: string; name: string }[] = [], hand = (path: string, mode: Handout['mode']) => { const id = randomUUID(); files.set(id, { path, mode, page }); handed.push({ id, name: basename(path) }); };
    for (const path of request.read ?? []) {
      if (!statSync(path, { throwIfNoEntry: false })?.isFile()) return failure(`文件不存在：${path}`);
      hand(path, 'read');
    }
    if (request.write) {
      if (existsSync(request.write)) return failure(`文件已存在：${request.write}`, '换一个文件名');
      if (!existsSync(dirname(request.write))) return failure(`文件夹不存在：${dirname(request.write)}`);
      hand(request.write, 'write');
    }
    const id = randomUUID(), overdueMs = options.overdueMs ?? OVERDUE_MS;
    const reply = await new Promise<LiveReply>((resolve) => {
      let dead: ReturnType<typeof setTimeout> | undefined;
      const overdue = setTimeout(() => {
        tasks.set(taskIdOf(id), page);
        send(page, { type: 'overdue', id });
        dead = setTimeout(() => settle(failure('OpenCut 页面没有响应', '页面可能卡住或被浏览器休眠了，请用户切到那个标签页看一下。刚才的操作可能已经生效，重试前先用 get_timeline 确认')), DEAD_MS);
      }, overdueMs);
      const settle = (r: LiveReply) => { clearTimeout(overdue); clearTimeout(dead); waiting.delete(id); resolve(r); };
      waiting.set(id, { page, settle });
      send(page, { type: 'call', call: { id, session: request.session, agent: request.agent, tool: request.tool, args: request.args, draft: request.draft ?? null, files: handed } });
    });
    if (reply === GONE && REPEATABLE.includes(request.tool) && pages.size) return call(request);
    // 用户可能同时在看另一份：说明一下，由智能体判断指的是哪份
    const viewing = contestants.get(request.session) ? undefined : recent().find((p) => !inArena(p));
    if (request.tool === 'get_editor_state' && !reply.isError && request.draft && viewing && viewing !== page && viewing.state.projectId) return { ...reply, content: `${reply.content}\n（用户此刻在看另一份草稿${named(viewing)}。你锁定的仍是上面这份）` };
    return reply;
  }

  async function transfer(request: IncomingMessage, response: ServerResponse, id: string): Promise<void> {
    const file = files.get(id);
    if (!file || request.method !== (file.mode === 'read' ? 'GET' : 'PUT')) { json(response, 404, { error: '文件不存在或已经用过' }); return; }
    files.delete(id);
    if (file.mode === 'read') {
      const size = statSync(file.path, { throwIfNoEntry: false })?.size;
      if (size === undefined) { json(response, 404, { error: '文件不存在' }); return; }
      response.writeHead(200, { 'content-type': TYPES[extname(file.path).toLowerCase()] ?? 'application/octet-stream', 'content-length': size, 'cache-control': 'no-store' });
      await pipeline(createReadStream(file.path), response).catch(() => response.destroy());
      return;
    }
    // 写完整了才出现在目标位置
    const part = `${file.path}.part`;
    try {
      await pipeline(request, createWriteStream(part, { flags: 'wx' }));
      if (existsSync(file.path)) throw new Error('文件已存在');
      await rename(part, file.path);
      json(response, 200, { path: file.path });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') await rm(part, { force: true });
      json(response, 500, { error: `无法写入 ${file.path}：${(e as Error).message}` });
    }
  }

  function handle(request: IncomingMessage, response: ServerResponse): boolean {
    const path = (request.url ?? '/').split('?')[0]!;
    if (!path.startsWith(LIVE_PATH)) return false;
    if (!isLocal(request)) { json(response, 403, { error: '只接受本机访问' }); return true; }
    const route = path.slice(LIVE_PATH.length);
    if (!route || route.startsWith('file/')) {
      if (!isSameOrigin(request)) json(response, 403, { error: '只接受 OpenCut 页面的请求' });
      else if (!route) json(response, 200, { live: true });
      else void transfer(request, response, route.slice(5));
      return true;
    }
    if (!authorized(request)) { json(response, 403, { error: '口令不正确' }); return true; }
    if (route === 'status' && request.method === 'GET') json(response, 200, { url: address, pages: [...pages].map((p) => p.state) } satisfies LiveStatus);
    else if (route === 'call' && request.method === 'POST') {
      if (Number(request.headers['content-length'] ?? 0) > MAX_REQUEST) { json(response, 413, { error: '请求内容过大' }); return true; }
      void text(request).then((body) => call(JSON.parse(body) as AgentRequest)).then((r) => json(response, 200, r), (e: Error) => json(response, 400, { error: e.message }));
    } else json(response, 404, { error: '没有这个接口' });
    return true;
  }

  function upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    if ((request.url ?? '').split('?')[0] !== `${LIVE_PATH}socket`) return;
    if (!isLocal(request) || !request.headers.origin || !isSameOrigin(request)) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      const page: Page = { socket: ws, state: { projectId: null, name: '', enabled: false, activeAtMs: 0 }, alive: true };
      pages.add(page);
      send(page, { type: 'hello', info: { root: options.root, windows: process.platform === 'win32' } });
      ws.on('pong', () => { page.alive = true; });
      ws.on('message', (data) => {
        page.alive = true;
        const m = JSON.parse(String(data)) as FromPage;
        if (m.type === 'state') page.state = m.state; else waiting.get(m.id)?.settle(m.reply);
      });
      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        pages.delete(page);
        for (const [id, f] of files) if (f.page === page) files.delete(id);
        for (const [id, p] of tasks) if (p === page) tasks.delete(id);
        for (const w of [...waiting.values()]) if (w.page === page) w.settle(GONE);
      });
    });
  }
  const heartbeat = setInterval(() => { for (const p of pages) { if (!p.alive) p.socket.terminate(); else { p.alive = false; p.socket.ping(); } } }, PING_MS);
  heartbeat.unref();

  function close(): void {
    clearInterval(heartbeat);
    for (const p of pages) p.socket.terminate();
    if (!registered) return;
    // 同一端口可能已经换成了新启动的服务
    try { if ((JSON.parse(readFileSync(registered, 'utf8')) as LiveEndpoint).token === token) rmSync(registered); } catch { /* 已经不在 */ }
    registered = null;
  }
  return {
    handle, close,
    attach(server) {
      server.on('upgrade', upgrade);
      const register = () => {
        const { port } = server.address() as AddressInfo, path = endpointPath(port);
        address = `http://localhost:${port}`;
        try {
          mkdirSync(endpointDir(), { recursive: true, mode: 0o700 });
          rmSync(path, { force: true });
          writeFileSync(path, JSON.stringify({ port, token, pid: process.pid } satisfies LiveEndpoint), { mode: 0o600 });
          registered = path;
        } catch (e) { console.warn(`本地 Agent 暂时连不上：无法写入 ${path}（${(e as Error).message}）`); }
      };
      if (server.listening) register(); else server.once('listening', register);
      server.once('close', close);
      process.once('exit', close);
    },
  };
}
