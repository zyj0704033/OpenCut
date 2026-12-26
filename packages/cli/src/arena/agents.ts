import type { AgentInfo, RunEvent, RunMetrics } from './protocol.ts';

/** 能由本机服务启动的 Agent。命令名写死 */
export type Program = AgentInfo['kind'];
export const PROGRAMS: Record<Program, { name: string; install: string; login: string; update: string }> = {
  claude: { name: 'Claude Code', install: '先安装 Claude Code，再在终端运行 claude 登录', login: '在终端运行 claude，按提示登录后再试', update: '在终端运行 claude update 升级' },
  codex: { name: 'Codex', install: '先安装 Codex，再在终端运行 codex login 登录', login: '在终端运行 codex login 登录后再试', update: '把 Codex 升级到最新版' },
};
export interface Setup { mcp: { command: string; args: string[] }; model: string; env: Record<string, string> }

/** 自动运行与手动运行用同样的限制：只有 OpenCut 的工具，不能执行命令、读写文件或上网 */
export function agentArgs(program: Program, { mcp, model, env }: Setup, interactive: boolean): string[] {
  if (program === 'claude') return [
    ...(interactive ? [] : ['-p', '--output-format', 'stream-json', '--verbose', '--no-session-persistence']), ...(model ? ['--model', model] : []),
    '--mcp-config', JSON.stringify({ mcpServers: { opencut: { ...mcp, ...(Object.keys(env).length ? { env } : {}) } } }), '--allowedTools', 'mcp__opencut', '--tools', '', '--strict-mcp-config',
  ];
  // 值按 TOML 解析，JSON 的字符串与数组写法正好也是合法的 TOML
  const set = (key: string, value: unknown) => ['-c', `${key}=${JSON.stringify(value)}`], server = 'mcp_servers.opencut';
  return [
    ...(interactive ? [] : ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config']), '--sandbox', 'read-only', ...(model ? ['--model', model] : []),
    ...set(`${server}.command`, mcp.command), ...set(`${server}.args`, mcp.args), ...Object.entries(env).flatMap(([k, v]) => set(`${server}.env.${k}`, v)),
    // 连不上就直接报错；一步操作可能要几十秒
    ...set(`${server}.required`, true), ...set(`${server}.startup_timeout_sec`, 30), ...set(`${server}.tool_timeout_sec`, 300),
    // 不询问用户。never 会拒绝所有需要批准的调用，所以要把 OpenCut 的工具设为无需批准
    ...set('approval_policy', 'never'), ...set(`${server}.default_tools_approval_mode`, 'approve'),
    ...set('web_search', 'disabled'), ...['shell_tool', 'apps', 'plugins', 'multi_agent', 'image_generation'].flatMap((f) => set(`features.${f}`, false)),
    ...(interactive ? [] : ['-']),
  ];
}

const TITLES: Record<string, string> = {
  get_editor_state: '查看草稿', get_timeline: '查看时间线', get_clip: '查看片段', get_asset: '查看素材', get_transcript: '查看文稿', list_motions: '查看跟踪目标', list_properties: '查看可调属性', search_resources: '搜索资源',
  describe_commands: '查看操作说明', script_api: '查看脚本函数', view_frames: '查看画面', view_asset: '查看素材画面', list_smart_tools: '查看智能工具', run_smart_tool: '运行智能工具', wait_task: '等待任务完成',
  apply_edits: '修改草稿', run_script: '用脚本修改草稿', undo: '撤销', import_media: '导入素材', export_video: '导出视频', show_in_editor: '定位到画面',
  list_browser_drafts: '查看草稿列表', open_draft: '打开草稿', create_draft: '新建草稿', list_drafts: '查看草稿文件', validate_draft: '检查草稿文件',
};
type Json = Record<string, unknown>;
const record = (v: unknown): Json => (v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {});
const records = (v: unknown): Json[] => (Array.isArray(v) ? v.map(record) : []);
const string = (v: unknown): string => (typeof v === 'string' ? v : '');
const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const clip = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max)}…` : s);
const describe = (tool: string, input: Json): string => {
  const title = TITLES[tool] ?? '', extra = string(input.label) || (tool === 'run_smart_tool' ? string(input.name) : tool === 'search_resources' ? string(input.text) : '');
  return clip([title, extra].filter(Boolean).join('：'), 200);
};
/** 工具返回的内容里取出说明 */
function reason(content: unknown): string {
  const text = typeof content === 'string' ? content : records(content).map((c) => string(c.text)).join('\n').trim();
  try { const { error } = JSON.parse(text) as { error?: { message?: string } }; if (error?.message) return clip(error.message, 500); } catch { /* 不是 JSON */ }
  return clip(text || '没有说明原因', 500);
}

/** 读 Agent 的输出，累计用量。两种格式不同，结果一致 */
export interface Reader {
  /** 逐行读入 */
  read(line: string): Extract<RunEvent, { type: 'call' | 'call_failed' | 'say' }>[];
  metrics: Omit<RunMetrics, 'seconds'>;
  /** 正常说完了 */
  finished: boolean;
  /** Agent 自己报告的失败原因 */
  error: string | null;
  /** 没有接上 OpenCut 的工具，不必再等 */
  disconnected: boolean;
}
export function createReader(program: Program, model: string): Reader {
  const tools = new Map<string, string>();
  const called = (id: string, tool: string, input: Json) => { tools.set(id, tool); reader.metrics.calls++; return { type: 'call' as const, tool, detail: describe(tool, input) }; };
  const failed = (tool: string, message: string) => { reader.metrics.errors++; return { type: 'call_failed' as const, tool, message }; };
  const say = (text: string) => { reader.metrics.summary = text; return { type: 'say' as const, text }; };

  function claude(e: Json): ReturnType<Reader['read']> {
    const { metrics } = reader;
    if (e.type === 'system' && e.subtype === 'init') {
      metrics.model = string(e.model) || metrics.model;
      reader.disconnected = records(e.mcp_servers).some((s) => s.name === 'opencut' && s.status === 'failed');
    }
    if (e.type === 'assistant' || e.type === 'user') return records(record(e.message).content).flatMap((b): ReturnType<Reader['read']> => {
      if (b.type === 'tool_use') return [called(string(b.id), string(b.name).replace(/^mcp__opencut__/, ''), record(b.input))];
      if (b.type === 'tool_result' && b.is_error === true) return [failed(tools.get(string(b.tool_use_id)) ?? '', reason(b.content))];
      return b.type === 'text' && e.type === 'assistant' && string(b.text).trim() ? [say(string(b.text).trim())] : [];
    });
    if (e.type === 'result') {
      const usage = record(e.usage), input = count(usage.input_tokens);
      metrics.inputTokens = input === null ? null : input + (count(usage.cache_read_input_tokens) ?? 0) + (count(usage.cache_creation_input_tokens) ?? 0);
      metrics.outputTokens = count(usage.output_tokens); metrics.cost = count(e.total_cost_usd);
      const text = string(e.result).trim();
      if (e.is_error === true || e.subtype !== 'success') reader.error = text || (Array.isArray(e.errors) ? e.errors.join('；') : '') || string(e.subtype);
      else { reader.finished = true; metrics.summary = text || metrics.summary; }
    }
    return [];
  }
  function codex(e: Json): ReturnType<Reader['read']> {
    const { metrics } = reader, item = record(e.item), id = string(item.id);
    if (e.type === 'turn.completed') {
      const usage = record(e.usage);
      // input_tokens 已包含命中缓存的部分
      metrics.inputTokens = count(usage.input_tokens); metrics.outputTokens = count(usage.output_tokens); reader.finished = true;
    }
    // error 之后仍可能恢复，以最后有没有 turn.completed 为准
    if (e.type === 'turn.failed') { reader.error = string(record(e.error).message); reader.finished = false; }
    if (e.type === 'error') reader.error = string(e.message);
    if (e.type !== 'item.started' && e.type !== 'item.completed') return [];
    if (item.type === 'agent_message') return e.type === 'item.completed' && string(item.text).trim() ? [say(string(item.text).trim())] : [];
    const tool = item.type === 'mcp_tool_call' ? string(item.tool) : item.type === 'command_execution' ? '执行命令' : item.type === 'web_search' ? '搜索网页' : '';
    if (!tool) return [];
    const events: ReturnType<Reader['read']> = tools.has(id) ? [] : [called(id, tool, record(item.arguments))];
    if (e.type === 'item.completed' && (item.status === 'failed' || item.status === 'declined')) events.push(failed(tool, string(record(item.error).message) ? reason(string(record(item.error).message)) : reason(record(item.result).content)));
    return events;
  }
  const reader: Reader = {
    metrics: { calls: 0, errors: 0, inputTokens: null, outputTokens: null, cost: null, model: model || null, summary: '' }, finished: false, error: null, disconnected: false,
    read(line) { let e: Json; try { e = record(JSON.parse(line)); } catch { return []; } return program === 'claude' ? claude(e) : codex(e); },
  };
  return reader;
}

/** 把命令自己的报错换成用户看得懂的说法 */
export function explain(program: Program, text: string, model: string): { message: string; hint?: string } {
  const { name, login, update } = PROGRAMS[program], raw = clip(text.replace(/\u001b\[[0-9;]*m/g, '').trim(), 300);
  if (/unexpected argument|unknown option|unrecognized (option|argument|subcommand)/i.test(text)) return { message: `${name} 的版本太旧，不支持评测需要的参数`, hint: update };
  if (/not logged in|\/login|\b401\b|unauthorized|invalid (api|x-api) key|authentication|(token|session).{0,30}(expired|revoked)|missing bearer/i.test(text)) return { message: `${name} 还没有登录，或登录已过期`, hint: login };
  if (/(usage|session|weekly|spend|opus|sonnet).{0,12}limit|hit your .*limit|limit reached|quota|credit balance|billing|insufficient.{0,10}(credit|fund)/i.test(text)) return { message: `${name} 的额度用完了`, hint: raw };
  if (/\b429\b|rate.?limit|too many requests/i.test(text)) return { message: `${name} 请求太频繁，被暂时限制`, hint: '过几分钟再试，或减少同时运行的数量' };
  if (/model.{0,120}(not exist|not found|not supported|not have access|not available|invalid|unknown)|selected model|(unknown|invalid|unsupported) model|model_not_found/is.test(text)) return { message: model ? `模型「${model}」用不了` : `${name} 的默认模型用不了`, hint: `检查模型名有没有写错，以及你的账号能不能用它。原话：${raw}` };
  if (/mcp.{0,80}(fail|timed? ?out|required)|required mcp/is.test(text)) return { message: `${name} 没有接上 OpenCut`, hint: raw };
  if (/overloaded|\b5(00|02|03|29)\b|ECONN|ENOTFOUND|ETIMEDOUT|network|connection|stream disconnected/i.test(text)) return { message: `${name} 连不上模型服务`, hint: `检查网络后再试。原话：${raw}` };
  return { message: `${name} 没有跑完`, ...(raw ? { hint: raw } : {}) };
}
