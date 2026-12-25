import { ARENA_PATH, type AgentInfo, type LaunchInfo, type RunEvent, type RunRequest, type VersionInfo } from '../../../../packages/cli/src/arena/protocol.ts';

/** 应用不一定由自带的服务器提供（如放在静态网站上），此时返回 null */
async function read<T>(route: string): Promise<T | null> {
  try { const r = await fetch(`${ARENA_PATH}${route}`); return r.ok && r.headers.get('content-type')?.includes('json') ? await r.json() as T : null; } catch { return null; }
}
export const fetchAgents = (): Promise<AgentInfo[] | null> => read('agents');
export const fetchVersions = (): Promise<VersionInfo[] | null> => read('versions');

const post = (route: string, body: unknown, signal?: AbortSignal): Promise<Response> => fetch(`${ARENA_PATH}${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) });
async function check(r: Response): Promise<Response> {
  if (r.ok) return r;
  const { error } = await r.json().catch(() => ({})) as { error?: string };
  throw new Error(error ?? '本机服务没有响应，请确认运行 npm start 的终端还开着');
}
export const fetchLaunch = async (request: Omit<RunRequest, 'agent'> & { agent: string }): Promise<LaunchInfo> => (await check(await post('launch', request))).json() as Promise<LaunchInfo>;

/** 启动 Agent 并逐条读取过程，直到结束。中止 signal 即断开连接，本机服务随之终止它 */
export async function streamRun(request: RunRequest, signal: AbortSignal, onEvent: (e: RunEvent) => void): Promise<void> {
  const { body } = await check(await post('run', request, signal));
  let rest = '';
  const line = (s: string) => { if (s.trim()) onEvent(JSON.parse(s) as RunEvent); };
  for await (const chunk of body!.pipeThrough(new TextDecoderStream())) {
    const lines = (rest + chunk).split('\n');
    rest = lines.pop()!;
    lines.forEach(line);
  }
  line(rest);
}
