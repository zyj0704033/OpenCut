import { ARENA_PATH, type AgentInfo, type LaunchInfo, type RunEvent, type RunRequest, type VersionInfo } from '../../../../packages/cli/src/arena/protocol.ts';

/** 应用不一定由自带的服务器提供（如放在静态网站上），此时返回 null */
async function read<T>(route: string): Promise<T | null> {
  try { const r = await fetch(`${ARENA_PATH}${route}`); return r.ok && r.headers.get('content-type')?.includes('json') ? await r.json() as T : null; } catch { return null; }
}
export const fetchAgents = (): Promise<AgentInfo[] | null> => read('agents');
export const fetchVersions = (): Promise<VersionInfo[] | null> => read('versions');

export const OFFLINE = '和本机服务的连接断了，请确认运行 npm start 的终端还开着';
/** 浏览器自己的网络报错是英文的，换成用户看得懂的；用户主动停止的照旧抛出 */
const offline = (e: unknown, signal?: AbortSignal): never => { throw signal?.aborted ? e : new Error(OFFLINE); };
const post = (route: string, body: unknown, signal?: AbortSignal): Promise<Response> => fetch(`${ARENA_PATH}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) }).catch((e: unknown) => offline(e, signal));
async function check(r: Response): Promise<Response> {
  if (r.ok) return r;
  const { error } = await r.json().catch(() => ({})) as { error?: string };
  throw new Error(error ?? '本机服务没有响应，请确认运行 npm start 的终端还开着');
}
/** 把此刻的代码存成固定的一份，返回它的信息 */
export const freezeCurrent = async (): Promise<VersionInfo> => (await check(await post('freeze', {}))).json() as Promise<VersionInfo>;
export const fetchLaunch = async (request: Omit<RunRequest, 'agent'> & { agent: string }): Promise<LaunchInfo> => (await check(await post('launch', request))).json() as Promise<LaunchInfo>;

/** 启动 Agent 并逐条读取过程，直到结束。中止 signal 即断开连接，本机服务随之终止它 */
export async function streamRun(request: RunRequest, signal: AbortSignal, onEvent: (e: RunEvent) => void): Promise<void> {
  const { body } = await check(await post('run', request, signal));
  let rest = '';
  const line = (s: string) => { if (s.trim()) onEvent(JSON.parse(s) as RunEvent); };
  const reader = body!.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    const { done, value } = await reader.read().catch((e: unknown) => offline(e, signal));
    if (done) break;
    const lines = (rest + value).split('\n');
    rest = lines.pop()!;
    lines.forEach(line);
  }
  line(rest);
}
