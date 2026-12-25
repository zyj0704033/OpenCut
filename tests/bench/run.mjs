// 对比两种编辑方式：真实网页 + 真实的 claude 命令行。会消耗模型额度。
// 题目与网页「评测」里的内置题是同一份，只跑能由程序核对的。
// node tests/bench/run.mjs <应用地址> <结果.jsonl> [--runs 3] [--model sonnet] [--only id,id] [--modes tools,code] [--jobs 5]
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { launchOptions } from '../support/chrome.ts';
import { agentArgs, createReader } from '../../packages/cli/src/arena/agents.ts';
import { promptFor } from '../../packages/cli/src/arena/service.ts';
import { tasks as all } from '../../apps/web/src/arena/cases/tasks.ts';

const { values: v, positionals: [url, output] } = parseArgs({ allowPositionals: true, options: { runs: { type: 'string', default: '3' }, model: { type: 'string', default: 'sonnet' }, only: { type: 'string' }, modes: { type: 'string', default: 'tools,code' }, jobs: { type: 'string', default: '5' } } });
const tasks = all.filter((t) => t.check);
const bin = join(import.meta.dirname, '../../packages/cli/src/main.ts'), cwd = mkdtempSync(join(tmpdir(), 'opencut-bench-'));
const browser = await chromium.launch({ ...launchOptions, timeout: 60_000 }), context = await browser.newContext();

function claude(prompt, mode) {
  const mcp = { command: process.execPath, args: [bin, 'mcp', '--port', new URL(url).port, '--edit', mode] };
  return new Promise((done) => {
    const child = spawn('claude', agentArgs('claude', { mcp, model: v.model, env: {} }, false), { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.end(prompt);
    let out = '';
    const timer = setTimeout(() => child.kill(), 600_000);
    child.stdout.setEncoding('utf8').on('data', (s) => { out += s; });
    child.on('close', () => { clearTimeout(timer); done(out.split('\n').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } })); });
  });
}
async function one(task, mode, run) {
  const page = await context.newPage();
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.opencut && window.opencut.stores.app.getState().view !== 'loading', null, { timeout: 90_000 });
    await page.evaluate((name) => window.opencut.createProject({ name }), `${task.id}-${mode}-${run}`);
    const files = await page.evaluate(async (paths) => Object.fromEntries(await Promise.all(paths.map(async (p) => { const r = await fetch(`content/${p}`); if (!r.ok) throw new Error(`缺少素材 ${p}`); const blob = await r.blob(); return [p, { key: await window.opencut.services().files.put(blob), size: blob.size }]; }))), task.files);
    const ready = await page.evaluate((c) => window.opencut.run(c, { origin: 'user' }).ok, task.setup(files));
    if (!ready) throw new Error('准备草稿失败');
    const read = () => page.evaluate(() => JSON.parse(JSON.stringify(window.opencut.draft())));
    const before = await read(), events = await claude(promptFor({ draftId: before.id, draftName: before.name, prompt: task.prompt }), mode), after = await read();
    const reader = createReader('claude', v.model), calls = events.flatMap((e) => reader.read(JSON.stringify(e))).filter((e) => e.type === 'call'), result = events.findLast((e) => e.type === 'result');
    const problems = reader.finished ? task.check(before, after) : ['没有完成'], { errors, inputTokens, outputTokens, cost } = reader.metrics;
    const row = {
      task: task.id, mode, run, ok: !problems.length, problems, seconds: Math.round((result?.duration_ms ?? 0) / 1000), turns: result?.num_turns ?? 0, calls: calls.length, errors,
      input: inputTokens ?? 0, output: outputTokens ?? 0, cost: cost ?? 0, model: Object.keys(result?.modelUsage ?? {}).join(), tools: calls.map((c) => c.tool).join(' '),
    };
    appendFileSync(output, `${JSON.stringify(row)}\n`);
    appendFileSync(output.replace(/\.jsonl$/, '.log'), `${JSON.stringify({ key: `${task.id}-${mode}-${run}`, blocks: events.flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : [])).map((b) => (b.type === 'tool_result' ? { ...b, content: JSON.stringify(b.content).slice(0, 1500) } : b)) })}\n`);
    console.log(row.ok ? '✓' : '✗', `${task.id}-${mode}-${run}`, `${row.seconds}s`, `调用 ${row.calls}`, `出错 ${row.errors}`, `输出 ${row.output}`, row.problems.join('；'));
  } catch (e) { console.log('!', `${task.id}-${mode}-${run}`, e.message); } finally { await page.close(); }
}
const queue = [];
for (let run = 1; run <= Number(v.runs); run++) for (const task of tasks.filter((t) => !v.only || v.only.split(',').includes(t.id))) for (const mode of v.modes.split(',')) queue.push([task, mode, run]);
await Promise.all(Array.from({ length: Number(v.jobs) }, async () => { for (let job; (job = queue.shift());) await one(...job); }));
await browser.close();
