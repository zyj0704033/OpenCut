import { randomUUID } from 'node:crypto';
import { readFile, readdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { isArenaDraft } from '../arena/protocol.ts';
import { FileError } from '../container.ts';
import { endpointDir, endpointPath, portOf } from './endpoint.ts';
import { LIVE_PATH, type AgentRequest, type LiveEndpoint, type LiveReply, type LiveStatus } from './protocol.ts';

interface Service { endpoint: LiveEndpoint; status: LiveStatus }
/** 网页里的操作没有完成：内容已是给智能体看的说明 */
export class LiveError extends Error {}

const origin = (e: LiveEndpoint) => `http://127.0.0.1:${e.port}${LIVE_PATH}`;
const auth = (e: LiveEndpoint) => ({ authorization: `Bearer ${e.token}` });
const causeCode = (e: unknown): string | undefined => ((e as Error).cause as NodeJS.ErrnoException | undefined)?.code;

/** 正在运行的 OpenCut 服务。端口不固定，从登记文件中找；已经停掉的顺手清理 */
async function findServices(port?: number): Promise<Service[]> {
  const names = await readdir(endpointDir()).catch(() => []), ports = names.map(portOf).filter((p) => p !== null && (!port || p === port)) as number[];
  let blocked = false;
  const found = await Promise.all(ports.map(async (p): Promise<Service | null> => {
    try {
      const endpoint = JSON.parse(await readFile(endpointPath(p), 'utf8')) as LiveEndpoint;
      const r = await fetch(`${origin(endpoint)}status`, { headers: auth(endpoint), signal: AbortSignal.timeout(3000) });
      return r.ok ? { endpoint, status: await r.json() as LiveStatus } : null;
    } catch (e) {
      if (causeCode(e) === 'ECONNREFUSED') await rm(endpointPath(p), { force: true }).catch(() => undefined);
      else if (causeCode(e) === 'EPERM' || causeCode(e) === 'EACCES') blocked = true;
      return null;
    }
  }));
  const alive = found.filter((s) => s !== null);
  if (!alive.length && blocked) throw new LiveError('当前环境禁止访问本机端口，连不上 OpenCut。请允许这条命令访问本机网络，或改用 MCP 接入（opencut mcp）');
  return alive;
}
/** 开着锁定的草稿的优先，其次是有打开草稿的，再其次是用户最近在看的 */
const best = (services: Service[], draft?: string): Service | undefined => {
  const score = ({ status }: Service) => Math.max(-1, ...status.pages.map((p) => (draft && p.projectId === draft ? 1e16 : p.projectId ? 1e15 : 0) + p.activeAtMs));
  return services.sort((a, b) => score(b) - score(a))[0];
};
/** 正在评测的草稿不列出来，免得被当成用户打开着的 */
export async function liveStatus(port?: number): Promise<LiveStatus | null> { const status = best(await findServices(port))?.status; return status ? { ...status, pages: status.pages.filter((p) => !p.projectId || !isArenaDraft(p.projectId)) } : null; }

const NOT_RUNNING = `OpenCut 没有在运行。请在 ${resolve(import.meta.dirname, '../../../..')} 里运行 npm start（保持运行），再用 Chrome 打开它给出的地址`;

export interface LiveClient { call(tool: string, args?: Record<string, unknown>, files?: { read?: string[]; write?: string }): Promise<LiveReply> }
/**
 * 智能体与网页的一次会话。第一次操作后锁定那份草稿：之后用户在网页里换到哪里，都只操作它，
 * 直到明确换草稿（open_draft、create_draft，或带 draftId 的 get_editor_state）。
 * 启动时就指定了草稿的（--draft），始终只操作那一份，不能换。
 */
export function createLiveClient(options: { agent(): string; session?: string; port?: number | undefined; draft?: string | undefined }): LiveClient {
  const session = options.session ?? randomUUID(), fixed = options.draft;
  let draft = fixed;
  return {
    async call(tool, args = {}, files = {}) {
      if (fixed && (tool === 'create_draft' || ((tool === 'open_draft' || tool === 'get_editor_state') && args.draftId && args.draftId !== fixed))) return { content: JSON.stringify({ ok: false, error: { message: `不能换草稿：启动时指定了只操作 ${fixed}`, hint: '不带 draftId 调用 get_editor_state，查看指定的那份' } }), isError: true };
      if (tool === 'get_editor_state' && typeof args.draftId === 'string' && args.draftId) draft = args.draftId;
      const service = best(await findServices(options.port), draft);
      if (!service) throw new LiveError(NOT_RUNNING);
      let response: Response;
      try {
        response = await fetch(`${origin(service.endpoint)}call`, { method: 'POST', headers: { ...auth(service.endpoint), 'content-type': 'application/json' }, body: JSON.stringify({ session, agent: options.agent(), tool, args, ...(draft ? { draft } : {}), ...files } satisfies AgentRequest) });
      } catch { throw new LiveError('与 OpenCut 的连接断开了，它可能刚被关闭'); }
      const body = await response.json() as LiveReply & { error?: string };
      if (!response.ok) throw new LiveError(body.error ?? 'OpenCut 没有接受这个请求');
      if (body.bind && !fixed) draft = body.bind;
      return body;
    },
  };
}

const MEDIA = /\.(mp4|m4v|mov|mkv|webm|jpe?g|png|webp|gif|mp3|wav|m4a|aac|ogg|flac|cube|ttf|otf|woff2?)$/i, OUTPUT = /\.(mp4|webm|gif|mp3|m4a|wav)$/i;
/** 涉及本机文件的工具：路径按智能体所在目录解析，只碰媒体文件 */
export function filesFor(tool: string, args: Record<string, unknown>, base: string): { read?: string[]; write?: string } {
  if (tool === 'import_media') {
    const paths = args.paths;
    if (!Array.isArray(paths) || !paths.length || paths.some((p) => typeof p !== 'string')) throw new FileError('paths 应为非空的文件路径数组');
    const bad = (paths as string[]).find((p) => !MEDIA.test(p));
    if (bad) throw new FileError(`不支持的素材格式：${bad}`);
    return { read: (paths as string[]).map((p) => resolve(base, p)) };
  }
  if (tool === 'export_video') {
    if (typeof args.path !== 'string' || !OUTPUT.test(args.path)) throw new FileError('path 应以 .mp4、.webm、.gif、.mp3、.m4a 或 .wav 结尾');
    return { write: resolve(base, args.path) };
  }
  return {};
}
/** 调用方是哪个智能体，显示给用户看 */
export const callerName = (env: NodeJS.ProcessEnv = process.env): string => (env.CLAUDECODE ? 'claude-code' : Object.keys(env).some((k) => k.startsWith('CODEX_')) ? 'codex' : env.CURSOR_TRACE_ID ? 'cursor' : env.GEMINI_CLI ? 'gemini-cli' : 'cli');
