import { stripTypeScriptTypes } from 'node:module';
import { text } from 'node:stream/consumers';
import { inspect } from 'node:util';
import { createContext, runInContext } from 'node:vm';
import { CommandError, diffDrafts } from '@opencut/core';
import { createScriptDraft } from './api.ts';
import type { ScriptJob, ScriptOutcome } from './run.ts';

// 在受限的子进程中运行一段脚本：读入草稿与代码，写出执行过的命令。不接触真正的草稿
const job = JSON.parse(await text(process.stdin)) as ScriptJob, logs: string[] = [];
for (const name of ['fetch', 'WebSocket', 'EventSource']) Reflect.deleteProperty(globalThis, name);
const FILE = 'script.ts', format = (v: unknown) => (typeof v === 'string' ? v : inspect(v, { depth: 5, breakLength: 160, maxArrayLength: 200 }));

async function run(): Promise<ScriptOutcome> {
  const { api, batch } = createScriptDraft(job.draft, job.scene);
  try {
    const log = (...v: unknown[]) => { logs.push(v.map(format).join(' ')); };
    const context = createContext({ d: api, args: job.args, console: { log, info: log, warn: log, error: log } }, { codeGeneration: { strings: false, wasm: false } });
    const source = stripTypeScriptTypes(`(async () => {\n${job.code}\n})`, { mode: 'strip' });
    const returned = await (runInContext(source, context, { filename: FILE, lineOffset: -1 }) as () => Promise<unknown>)();
    const out = batch.finish();
    if (!out.ok) return { ok: false, error: out.error, logs };
    return { ok: true, calls: [...batch.calls], changes: diffDrafts(job.draft, out.draft).map((c) => c.text), logs, ...(returned !== undefined ? { returned: format(returned) } : {}) };
  } catch (e) {
    const error = e as Error, line = Number(new RegExp(`${FILE}:(\\d+)`).exec(error.stack ?? '')?.[1]), source = job.code.split('\n')[line - 1]?.trim();
    const detail = e instanceof CommandError ? { path: e.path.replace(/^commands\[\d+\]\.?/, ''), ...(e.hint ? { hint: e.hint } : {}), ...(e.command ? { command: e.command } : {}) } : {};
    return { ok: false, logs, error: { message: error?.message ?? String(e), ...detail, ...(line ? { line, source } : {}) } };
  }
}
process.stdout.write(JSON.stringify(await run()));
