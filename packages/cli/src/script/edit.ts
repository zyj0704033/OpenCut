import { ROOT, type Draft } from '@opencut/core';
import { applyToFile, readDraft } from '../draft-file.ts';
import type { LiveClient } from '../live/client.ts';
import type { ScriptScene } from './api.ts';
import { runScript, type ScriptOutcome } from './run.ts';

export interface ScriptRequest { code: string; label?: string; args?: unknown; dryRun?: boolean }
export interface ScriptReport { isError: boolean; content: string }

const report = (r: ScriptOutcome, extra: object = {}): ScriptReport => ({
  isError: !r.ok,
  content: JSON.stringify(r.ok ? { ok: true, ...extra, ...(r.returned !== undefined ? { returned: r.returned } : {}), ...(r.logs.length ? { logs: r.logs.join('\n').slice(0, 12_000) } : {}), changes: r.changes.slice(0, 40), ...(r.changes.length > 40 ? { moreChanges: r.changes.length - 40 } : {}) }
    : { ok: false, error: { ...r.error, note: '脚本没有修改草稿' }, ...(r.logs.length ? { logs: r.logs.join('\n').slice(0, 4000) } : {}) }, null, 1),
});
const RETRIES = 4;
/** 在副本上运行脚本，成功后把执行过的命令一次提交。期间用户改过草稿就用最新内容重跑，脚本里的计算随之更新 */
export async function scriptOnPage(client: LiveClient, q: ScriptRequest): Promise<ScriptReport> {
  for (let attempt = 1; ; attempt++) {
    const begin = await client.call('script_begin', { dryRun: q.dryRun === true });
    if (begin.isError) return begin;
    const { token, draft, scene } = JSON.parse(begin.content) as { token: string; draft: Draft; scene: ScriptScene };
    const r = await runScript({ draft, scene, code: q.code, args: q.args ?? {} });
    if (!r.ok || q.dryRun || !r.calls.length) return report(r, q.dryRun ? { dryRun: true } : {});
    const saved = await client.call('script_commit', { token, calls: r.calls, ...(q.label ? { label: q.label } : {}) });
    if (!saved.isError) return report(r, attempt > 1 ? { note: `运行期间用户改过草稿，已按最新内容重跑（共 ${attempt} 次）` } : {});
    if (!saved.content.includes('"conflict":true') || attempt >= RETRIES) return saved;
  }
}
export async function scriptOnFile(path: string, q: ScriptRequest): Promise<ScriptReport> {
  const r = await runScript({ draft: await readDraft(path), scene: { playheadMs: 0, selectedClipIds: [], sequenceId: ROOT }, code: q.code, args: q.args ?? {} });
  if (!r.ok || q.dryRun || !r.calls.length) return report(r, q.dryRun ? { dryRun: true } : {});
  const saved = await applyToFile(path, r.calls, q.label ? { label: q.label } : {});
  return saved.ok ? report(r) : report({ ok: false, error: saved.error, logs: r.logs });
}
