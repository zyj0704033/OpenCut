// 对比两种编辑方式：真实网页 + 真实的 claude 命令行。会消耗模型额度。
// node tests/bench/run.mjs <应用地址> <素材视频> <结果.jsonl> [--runs 3] [--model sonnet] [--only id,id] [--modes tools,code] [--jobs 5]
import { spawn } from 'node:child_process';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright';
import { launchOptions } from '../support/chrome.ts';
import { tasks } from './tasks.ts';

const { values: v, positionals: [url, video, output] } = parseArgs({ allowPositionals: true, options: { runs: { type: 'string', default: '3' }, model: { type: 'string', default: 'sonnet' }, only: { type: 'string' }, modes: { type: 'string', default: 'tools,code' }, jobs: { type: 'string', default: '5' } } });
const bin = join(import.meta.dirname, '../../packages/cli/src/main.ts'), cwd = mkdtempSync(join(tmpdir(), 'opencut-bench-'));
const browser = await chromium.launch({ ...launchOptions, timeout: 60_000 }), context = await browser.newContext();

function claude(prompt, mode) {
  const config = JSON.stringify({ mcpServers: { opencut: { command: process.execPath, args: [bin, 'mcp', '--port', new URL(url).port, '--edit', mode] } } });
  return new Promise((done) => {
    const child = spawn('claude', ['-p', prompt, '--model', v.model, '--mcp-config', config, '--strict-mcp-config', '--allowedTools', 'mcp__opencut', '--tools', '', '--output-format', 'stream-json', '--verbose'], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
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
    const input = await page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; return i; });
    await input.setInputFiles(video);
    const [asset] = await input.evaluate((i) => window.opencut.importFiles([...i.files]));
    const ready = await page.evaluate((c) => window.opencut.run(c, { origin: 'user' }).ok, task.setup(asset));
    if (!ready) throw new Error('准备草稿失败');
    const read = () => page.evaluate(() => JSON.parse(JSON.stringify(window.opencut.draft())));
    const before = await read(), events = await claude(`用 OpenCut 剪辑草稿「${before.name}」（编号 ${before.id}），只改这一份。我想要：${task.prompt}`, mode), after = await read();
    const result = events.findLast((e) => e.type === 'result'), blocks = events.flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : [])), uses = blocks.filter((b) => b.type === 'tool_use');
    const u = result?.usage ?? {}, problems = result ? task.check(before, after) : ['没有完成'];
    const row = {
      task: task.id, mode, run, ok: !problems.length, problems, seconds: Math.round((result?.duration_ms ?? 0) / 1000), turns: result?.num_turns ?? 0, calls: uses.length, errors: blocks.filter((b) => b.type === 'tool_result' && b.is_error).length,
      input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens ?? 0, cost: result?.total_cost_usd ?? 0, model: Object.keys(result?.modelUsage ?? {}).join(), tools: uses.map((b) => b.name.replace('mcp__opencut__', '')).join(' '),
    };
    appendFileSync(output, `${JSON.stringify(row)}\n`);
    appendFileSync(output.replace(/\.jsonl$/, '.log'), `${JSON.stringify({ key: `${task.id}-${mode}-${run}`, blocks: blocks.map((b) => (b.type === 'tool_result' ? { ...b, content: JSON.stringify(b.content).slice(0, 1500) } : b)) })}\n`);
    console.log(row.ok ? '✓' : '✗', `${task.id}-${mode}-${run}`, `${row.seconds}s`, `调用 ${row.calls}`, `出错 ${row.errors}`, `输出 ${row.output}`, row.problems.join('；'));
  } catch (e) { console.log('!', `${task.id}-${mode}-${run}`, e.message); } finally { await page.close(); }
}
const queue = [];
for (let run = 1; run <= Number(v.runs); run++) for (const task of tasks.filter((t) => !v.only || v.only.split(',').includes(t.id))) for (const mode of v.modes.split(',')) queue.push([task, mode, run]);
await Promise.all(Array.from({ length: Number(v.jobs) }, async () => { for (let job; (job = queue.shift());) await one(...job); }));
await browser.close();
