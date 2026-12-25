import { spawn } from 'node:child_process';
import { join, resolve } from 'node:path';
import type { Draft, RawCall } from '@opencut/core';
import type { ScriptScene } from './api.ts';

export interface ScriptJob { draft: Draft; scene: ScriptScene; code: string; args: unknown }
export type ScriptOutcome =
  | { ok: true; calls: RawCall[]; changes: string[]; logs: string[]; returned?: string }
  | { ok: false; error: { message: string; path?: string; hint?: string | undefined; command?: string; line?: number; source?: string | undefined }; logs: string[] };

const ROOT_DIR = resolve(import.meta.dirname, '../../../..'), TIMEOUT_MS = 30_000;
/**
 * 在单独的进程里运行智能体写的脚本。进程不能写文件、不能启动程序、只能读本仓库、没有环境变量；
 * 脚本所在的环境里也没有 import、fetch 和 process，只有草稿 d。
 */
export function runScript(job: ScriptJob, timeoutMs = TIMEOUT_MS): Promise<ScriptOutcome> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--permission', `--allow-fs-read=${ROOT_DIR}`, '--disable-warning=ExperimentalWarning', '--max-old-space-size=1024', join(import.meta.dirname, 'worker.ts')], { cwd: ROOT_DIR, env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', late = false;
    const timer = setTimeout(() => { late = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (s: string) => { out += s; });
    child.stderr.setEncoding('utf8').on('data', (s: string) => { err += s; });
    child.stdin.on('error', () => undefined);
    child.on('error', (e) => { clearTimeout(timer); done({ ok: false, logs: [], error: { message: `无法运行脚本：${e.message}` } }); });
    child.on('close', () => {
      clearTimeout(timer);
      if (late) { done({ ok: false, logs: [], error: { message: `脚本运行超过 ${timeoutMs / 1000} 秒，已停止`, hint: '检查是否有不会结束的循环' } }); return; }
      try { done(JSON.parse(out) as ScriptOutcome); } catch { done({ ok: false, logs: [], error: { message: `脚本异常退出：${err.trim().split('\n').slice(-3).join(' ').slice(0, 400) || '没有结果'}` } }); }
    });
    child.stdin.end(JSON.stringify(job));
  });
}
