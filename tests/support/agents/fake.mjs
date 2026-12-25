// 测试用的假 claude 与 codex：不调用模型，但像真的一样接上 MCP 服务修改草稿，并按各自的格式输出过程。
// 有脚本工具的版本照要求改对；更早的版本只有命令工具，故意改错，还会试着新建草稿。模型名为 slow 时改之前先等一会儿。
import { basename } from 'node:path';
import { text } from 'node:stream/consumers';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const args = process.argv.slice(2), claude = basename(process.argv[1]) === 'claude', option = (name) => args[args.indexOf(name) + 1];
if (args[0] === '--version') { console.log(`${claude ? '' : 'codex-cli '}0.0.0-test`); process.exit(); }

const auto = args.includes(claude ? '-p' : 'exec'), prompt = auto ? await text(process.stdin) : args.at(-1), model = args.includes('--model') ? option('--model') : 'default';
/** codex 的配置写成 -c 键=值 */
const config = (key) => JSON.parse(args.find((a) => a.startsWith(`mcp_servers.opencut.${key}=`)).split('=').slice(1).join('='));
const server = claude ? JSON.parse(option('--mcp-config')).mcpServers.opencut : { command: config('command'), args: config('args') };
const out = (e) => { if (auto) console.log(JSON.stringify(e)); };
const say = (words) => out(claude ? { type: 'assistant', message: { content: [{ type: 'text', text: words }] } } : { type: 'item.completed', item: { id: 'say', type: 'agent_message', text: words } });

const mcp = new Client({ name: claude ? 'claude-code' : 'codex-mcp-client', version: '0' });
await mcp.connect(new StdioClientTransport({ command: server.command, args: server.args, env: { ...process.env, ...server.env } }));
if (claude) out({ type: 'system', subtype: 'init', model: `claude-${model}-real`, mcp_servers: [{ name: 'opencut', status: 'connected' }] }); else { out({ type: 'thread.started', thread_id: 't' }); out({ type: 'turn.started' }); }

let count = 0;
async function call(tool, input = {}) {
  const id = `call_${count++}`, item = { id, type: 'mcp_tool_call', server: 'opencut', tool, arguments: input, result: null, error: null, status: 'in_progress' };
  out(claude ? { type: 'assistant', message: { content: [{ type: 'tool_use', id, name: `mcp__opencut__${tool}`, input }] } } : { type: 'item.started', item });
  const r = await mcp.callTool({ name: tool, arguments: input }, undefined, { timeout: 120_000 }), failed = Boolean(r.isError);
  out(claude ? { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: failed, content: r.content }] } } : { type: 'item.completed', item: { ...item, status: failed ? 'failed' : 'completed', result: { content: r.content, structured_content: null } } });
  return r.content[0].text;
}

const [, title] = /改成“(.+?)”/.exec(prompt), color = /#[0-9A-Fa-f]{6}/.exec(prompt)[0], scripts = (await mcp.listTools()).tools.some((t) => t.name === 'run_script');
say('先看看草稿');
const state = await call('get_editor_state');
if (model === 'slow') await new Promise((r) => setTimeout(r, 10_000));
if (scripts) await call('run_script', { label: '改标题', code: `for (const c of d.clips('text')) { d.setText({ clipId: c.id, content: ${JSON.stringify(title)} }); d.setTextStyle({ clipIds: [c.id], style: { color: '${color}' } }); }` });
else {
  await call('create_draft', { name: '走错地方' });
  await call('apply_edits', { label: '改标题', commands: [{ name: 'set_text', params: { clipId: /(clip_\w+) [\d-]+ text/.exec(state)[1], content: '写错了' } }] });
}
await mcp.close();
const last = scripts ? '标题改好了' : '应该改好了';
if (claude) out({ type: 'result', subtype: 'success', is_error: false, result: last, total_cost_usd: scripts ? 0.02 : 0.05, usage: { input_tokens: 100, cache_read_input_tokens: 800, cache_creation_input_tokens: 50, output_tokens: scripts ? 50 : 1050 } });
else { say(last); out({ type: 'turn.completed', usage: { input_tokens: 900, cached_input_tokens: 800, output_tokens: 100, reasoning_output_tokens: 0 } }); }
