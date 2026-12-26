import { spawnSync, fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Graphic } from '@opencut/core';
import type { GraphicEvent, GraphicStats } from './protocol.ts';
import type { FromWorker, RenderJob } from './worker.ts';

/** 这么久没有任何进展就算卡死；总时长另有上限 */
const STALL_MS = 120_000, TOTAL_MS = 30 * 60_000, IDLE_MS = 120_000, GRACE_MS = 3000;
export class RenderError extends Error {
  readonly hint: string | undefined; readonly at: string | undefined;
  constructor(message: string, hint?: string, at?: string) { super(message); this.hint = hint; this.at = at; }
}
export interface RenderResult { /** 视频文件，用完由调用方删除 */ output?: string; stills?: string[]; stats: GraphicStats; logs: string[] }
export interface GraphicRenderer {
  render(workspace: string, graphic: Graphic, options?: { stillsMs?: number[]; signal?: AbortSignal; onProgress?: (e: Extract<GraphicEvent, { type: 'progress' }>) => void }): Promise<RenderResult>;
  close(): void;
}

const TEMP = 'opencut-render-';
/** Linux 上 Chrome 要在临时目录里建套接字，路径超过 66 个字符就打不开；系统给的目录太长时改用 /tmp */
export const tempRoot = (root = tmpdir()): string => (process.platform === 'linux' && root.length + TEMP.length + 16 > 66 && existsSync('/tmp') ? '/tmp' : root);
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
/** 刚被结束的浏览器可能还在写文件，稍后再删一次 */
function clean(temp: string): void {
  const remove = () => { try { rmSync(temp, { recursive: true, force: true, maxRetries: 3, retryDelay: 40 }); } catch { /* 下次启动时再清理 */ } };
  remove();
  setTimeout(remove, 1500).unref();
}
/** 本机服务被强行结束时来不及清理的，下次启动时补上 */
function sweep(): void {
  const root = tempRoot();
  try { for (const name of readdirSync(root)) { const pid = name.startsWith(TEMP) ? Number(/^(\d+)-/.exec(name.slice(TEMP.length))?.[1] ?? 0) : 0; if (pid && !alive(pid)) clean(join(root, name)); } } catch { /* 读不到就算了 */ }
}
/** 渲染进程一次做一件，闲置一会儿才退出：连续修改时不用重开浏览器 */
export function createRenderer(options: { stallMs?: number; idleMs?: number } = {}): GraphicRenderer {
  let child: ChildProcess | null = null, temp = '', idle: ReturnType<typeof setTimeout> | undefined, queue: Promise<unknown> = Promise.resolve();
  function kill(c: ChildProcess | null = child): void {
    if (!c) return;
    if (child === c) child = null;
    if (c.exitCode !== null || c.signalCode !== null || !c.pid) return;
    // 连同它打开的浏览器和编码程序一起结束
    try { if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { windowsHide: true }); else process.kill(-c.pid, 'SIGKILL'); } catch { c.kill('SIGKILL'); }
    clean(temp);
  }
  function start(): ChildProcess {
    clearTimeout(idle);
    if (child?.connected) return child;
    // 动效代码用不到密钥之类的环境变量
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k === 'REMOTION_LICENSE_KEY' || !/KEY|TOKEN|SECRET|PASSW|CREDENTIAL/i.test(k)));
    // Remotion 和浏览器的临时文件都放进来，进程结束后一起删
    sweep();
    const dir = temp = mkdtempSync(join(tempRoot(), `${TEMP}${process.pid}-`));
    const c = fork(join(import.meta.dirname, 'worker.ts'), [], { env: { ...env, TMPDIR: temp, TEMP: temp, TMP: temp }, execArgv: ['--disable-warning=ExperimentalWarning'], stdio: ['ignore', 'ignore', 'pipe', 'ipc'], detached: process.platform !== 'win32', windowsHide: true } as Parameters<typeof fork>[2]);
    child = c;
    c.once('exit', () => { if (child === c) child = null; clean(dir); });
    return c;
  }

  async function run(workspace: string, graphic: Graphic, { stillsMs, signal, onProgress }: Parameters<GraphicRenderer['render']>[2] & object): Promise<RenderResult> {
    signal?.throwIfAborted();
    const cache = join(workspace, '.cache'), output = stillsMs ? undefined : join(cache, `out-${randomUUID()}.webm`);
    await mkdir(cache, { recursive: true });
    const c = start(), job: RenderJob = { workspace, graphic, ...(output ? { output } : {}), ...(stillsMs ? { stillsMs } : {}) };
    let stderr = '', broken = false, timer: ReturnType<typeof setTimeout> | undefined, force: ReturnType<typeof setTimeout> | undefined;
    const collect = (s: Buffer) => { stderr = (stderr + s.toString()).slice(-2000); };
    c.stderr?.on('data', collect);
    let off = () => undefined as void;
    try {
      const done = await new Promise<Extract<FromWorker, { type: 'done' }>>((resolve, reject) => {
        const stuck = (message: string, hint: string) => { broken = true; reject(new RenderError(message, hint)); };
        const beat = () => { clearTimeout(timer); timer = setTimeout(() => stuck('渲染没有进展，已停止', '检查代码里有没有不会结束的循环，或画面是否过于复杂'), options.stallMs ?? STALL_MS); };
        const total = setTimeout(() => stuck('渲染时间过长，已停止', '缩短动效时长，或减少模糊、阴影和元素数量'), TOTAL_MS);
        const message = (m: FromWorker) => {
          beat();
          if (signal?.aborted) { if (m.type !== 'progress') reject(signal.reason as Error); return; }
          if (m.type === 'progress') onProgress?.(m); else if (m.type === 'done') resolve(m); else reject(new RenderError(m.message, m.hint, m.at));
        };
        const exit = () => { broken = true; reject(signal?.aborted ? signal.reason as Error : new RenderError('渲染程序意外退出', stderr.trim().split('\n').slice(-3).join(' ').slice(0, 400) || '可能是内存不足，关掉一些程序后重试')); };
        // 先让它自己收尾，好留着浏览器给下一次用；不听话就整个结束
        const abort = () => { c.send({ type: 'cancel' }, () => undefined); force = setTimeout(() => { broken = true; reject(signal!.reason as Error); }, GRACE_MS); };
        off = () => { clearTimeout(total); c.off('message', message); c.off('exit', exit); c.off('error', exit); signal?.removeEventListener('abort', abort); };
        c.on('message', message); c.once('exit', exit); c.once('error', exit); signal?.addEventListener('abort', abort);
        beat();
        c.send({ type: 'render', job });
      });
      return { ...(output ? { output } : {}), ...(done.stills ? { stills: done.stills } : {}), stats: done.stats, logs: done.logs };
    } catch (e) {
      if (broken) kill(c);
      if (output) await rm(output, { force: true });
      throw e;
    } finally {
      off(); clearTimeout(timer); clearTimeout(force); c.stderr?.off('data', collect);
      clearTimeout(idle); idle = setTimeout(() => kill(), options.idleMs ?? IDLE_MS); idle.unref();
    }
  }
  const exit = () => kill();
  process.once('exit', exit);
  return {
    render(workspace, graphic, o = {}) { const job = queue.then(() => run(workspace, graphic, o)); queue = job.catch(() => undefined); return job; },
    close() { clearTimeout(idle); process.off('exit', exit); kill(); },
  };
}
