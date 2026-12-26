import { diffDrafts, findClip, formatSeconds, sequenceDuration, type Canvas, type Draft, type HistoryEntry, type RawCall, type RunResult } from '@opencut/core';
import { FREE_TOOLS, taskIdOf, type LiveCall, type LiveReply } from '../../../../../packages/cli/src/live/protocol.ts';
import { embed } from '@/app/embed.ts';
import { importFiles } from '@/app/import.ts';
import { openDrafts } from '@/app/ownership.ts';
import { createProject, openProject, saveNow } from '@/app/projects.ts';
import { seekTimeline } from '@/app/seek.ts';
import { services } from '@/app/services.ts';
import { settleEdits } from '@/graphics/edits.ts';
import { cancelPreview, editor, editorStore, headTime, selectClips } from '@/store';
import { arenaBusy } from '@/arena/pool.ts';
import { isArenaDraft } from '@/arena/types.ts';
import { DEFAULT_EXPORT, formatBytes, planExport } from '@/workspace/lib/export-plan.ts';
import { situation } from '../assistant/store.ts';
import { runTool, smartToolSpecs, toolTitle } from '../assistant/tools.ts';
import { Notice } from '../features/common.ts';
import { getSmartTool } from '../features/index.ts';
import { isAbort, jobStore, runJob } from '../jobs.ts';
import { contextForAgent, renderForAgent, sourceForAgent } from './graphic.ts';
import { beginActivity, dropActivity, patchActivity } from './store.ts';

type Outcome = LiveReply;
const ok = (value: unknown): Outcome => ({ content: typeof value === 'string' ? value : JSON.stringify(value), isError: false });
const fail = (message: string, hint?: string): Outcome => ({ content: JSON.stringify({ ok: false, error: { message, ...(hint ? { hint } : {}) } }), isError: true });

/** 每个智能体会话上次看到的草稿。之后用户改过内容，它手里的时间和位置就可能过时 */
const seen = new Map<string, Draft>();
/** 智能体自己提交、可由它撤销的历史步骤 */
const mine = new Map<string, Set<number>>();
/** 脚本运行所依据的草稿；提交时必须仍是它 */
const snapshots = new Map<string, { token: string; draft: Draft }>();
let tokens = 0;
const TITLES: Record<string, string> = { script_begin: '准备脚本', script_commit: '运行脚本', get_editor_state: '查看时间线', list_smart_tools: '查阅智能工具', import_media: '导入素材', export_video: '导出成片', render_graphic: '渲染动效', graphic_context: '查看现场', open_graphic: '取回动效源码', show_in_editor: '定位到画面', list_browser_drafts: '查看草稿列表', open_draft: '打开草稿', create_draft: '新建草稿', undo: '撤销自己的修改' };

const lastEntry = (): HistoryEntry | undefined => { const { entries, position } = editor.history; return entries[position - 1]; };
/** 直接作用于打开着的草稿，与界面走同一条命令通道，进入同一份撤销记录 */
function commit(session: string, projectId: string, note: (historyId: number) => void) {
  return (calls: readonly RawCall[], options: { label?: string; dryRun?: boolean } = {}): RunResult => {
    if (editorStore.getState().projectId !== projectId) return { ok: false, error: { code: 'NOT_FOUND', message: '用户已经换到另一份草稿，没有修改', path: '', hint: '用 get_editor_state 查看现在打开的草稿' } };
    const fresh = seen.get(session) === editor.draft, r = editor.run(calls, { origin: 'ai', ...options });
    if (r.ok && r.historyId !== null) {
      // 用户在这期间也改过时，保留旧的参照，让它下次先核对
      if (fresh) seen.set(session, editor.draft);
      const ids = mine.get(session) ?? new Set();
      mine.set(session, ids.add(r.historyId));
      note(r.historyId);
    }
    return r;
  };
}
const list = (changes: string[]): string => [...changes.slice(0, 20), ...(changes.length > 20 ? [`等共 ${changes.length} 处`] : [])].join('；');
/** 它看过之后时间线又变了：告诉它变了什么，并以现在的内容为准 */
function stale(session: string): Outcome | null {
  const before = seen.get(session), now = editor.draft;
  if (!before || before === now || before.id !== now.id) return null;
  const changes = diffDrafts(before, now).map((c) => c.text);
  seen.set(session, now);
  return changes.length ? fail(`没有执行：你上次查看之后，时间线有了变化（多半是用户手动改的）：${list(changes)}`, '按最新内容核对时间和片段 ID，确认后重新提交；需要全貌时用 get_timeline') : null;
}

/** 现场说明，开头写明是哪份草稿 */
const present = (): Outcome => ({ ...ok(`草稿「${editor.draft.name}」，编号 ${editor.draft.id}。之后的操作只作用于这份草稿（命令行请都加上 --draft ${editor.draft.id}）\n${situation(editor.draft)}`), bind: editor.draft.id });

async function execute({ session, tool, args, files, draft: locked }: LiveCall, activity: number, signal: AbortSignal): Promise<Outcome> {
  const { projectId, sequenceId } = editorStore.getState(), contest = locked !== null && isArenaDraft(locked);
  // 本机服务已经挡住；这里再核对，正在比赛的草稿只接受它的选手
  if (embed && !contest) return fail('正在进行 Agent 评测，不能修改选手的草稿');
  if ((tool === 'create_draft' || (tool === 'open_draft' && args.draftId !== projectId)) && (contest || arenaBusy())) return fail('正在进行 Agent 评测，不能换草稿', '只操作指定的那份草稿；没有指定时，请用户等评测结束');
  if (FREE_TOOLS.includes(tool)) switch (tool) {
    case 'list_smart_tools': return ok(smartToolSpecs());
    case 'list_browser_drafts': return contest ? fail('正在进行 Agent 评测，看不到其他草稿', '只操作指定的那份草稿') : ok((await services().projects.list()).map((p) => ({ draftId: p.id, name: p.name, duration: formatSeconds(p.durationMs), size: `${p.width}x${p.height}`, updatedAt: new Date(p.updatedAtMs).toLocaleString(), ...(p.id === projectId ? { open: true } : {}) })));
    case 'open_draft': {
      const id = String(args.draftId ?? '');
      // 刚关掉的窗口要过一会儿才释放草稿
      for (let i = 0; i < 8 && id !== projectId && (await openDrafts()).has(id); i++) await new Promise((r) => { setTimeout(r, 300); });
      if (id !== projectId && (await openDrafts()).has(id)) return fail('这份草稿正在另一个窗口里编辑', '请用户切到那个窗口后再试');
      if (id !== projectId && !(await openProject(id))) return fail('没能打开这份草稿', '用 list_browser_drafts 查看可用的 draftId');
      break;
    }
    case 'create_draft': if (!(await createProject({ ...(typeof args.name === 'string' && args.name ? { name: args.name } : {}), ...(typeof args.ratio === 'string' ? { ratio: args.ratio as Canvas['ratio'] } : {}) }))) return fail('没能新建草稿');
  }
  if (tool === 'open_draft' || tool === 'create_draft') {
    seen.set(session, editor.draft);
    if (tool === 'create_draft' && typeof args.fps === 'number') { const r = commit(session, editor.draft.id, () => undefined)([{ name: 'set_canvas', params: { fps: args.fps } }]); if (!r.ok) return fail(r.error.message); }
    return present();
  }
  if (!projectId) return fail('网页停在首页，没有打开草稿', '用 list_browser_drafts 和 open_draft 打开已有的草稿，或用 create_draft 新建');
  // 本机服务已经按草稿选过窗口；这里再核对，防止用户恰好在途中切换
  if (locked && locked !== projectId) return fail('没有执行：用户刚刚离开了你要操作的草稿', '停下来告诉用户，请他打开这份草稿。不要改别的草稿');

  let historyId: number | null = null;
  const run = commit(session, projectId, (id) => { historyId = id; patchActivity(activity, { historyId: id }); });
  switch (tool) {
    case 'get_editor_state': seen.set(session, editor.draft); return present();
    case 'undo': {
      const changed = stale(session), last = lastEntry();
      if (changed) return changed;
      if (!last || !mine.get(session)?.has(last.id)) return fail(last ? `最近一步「${last.label}」不是你做的，没有撤销` : '没有可以撤销的修改');
      if (editorStore.getState().previewing) cancelPreview();
      editor.undo();
      seen.set(session, editor.draft);
      return ok(`已撤销：${last.label}`);
    }
    case 'import_media': {
      const loaded: File[] = [], reasons: string[] = [];
      for (const f of files) {
        const r = await fetch(`/api/live/file/${f.id}`, { signal });
        if (!r.ok) reasons.push(`${f.name}：读取失败`); else { const blob = await r.blob(); loaded.push(new File([blob], f.name, { type: blob.type === 'application/octet-stream' ? '' : blob.type })); }
      }
      const ids = await importFiles(loaded, { run: (calls, label) => run(calls, { label }), onFailures: (r) => reasons.push(...r) });
      if (!ids.length) return fail(`没有导入素材：${reasons.join('；') || '草稿已经切换'}`);
      return ok({ ok: true, assets: ids.map((id) => { const a = editor.draft.assets[id]!; return { assetId: id, name: a.name, type: a.type, durationMs: a.durationMs, width: a.width, height: a.height, hasAudio: a.hasAudio }; }), ...(reasons.length ? { failed: reasons } : {}) });
    }
    case 'graphic_context': seen.set(session, editor.draft); return contextForAgent(args, signal);
    case 'open_graphic': return sourceForAgent(String(args.clipId));
    case 'render_graphic': {
      const changed = args.previewMs ? null : stale(session);
      if (changed) return changed;
      if (!seen.has(session)) seen.set(session, editor.draft);
      const r = await renderForAgent(args, (calls, options) => run(calls, options), signal);
      patchActivity(activity, { note: typeof args.name === 'string' ? args.name : '' });
      return r;
    }
    case 'export_video': return exportVideo(args, files[0]!.id, signal);
    case 'show_in_editor': {
      const ids = Array.isArray(args.clipIds) ? args.clipIds.map(String) : [], found = ids.map((id) => findClip(editor.draft, id)), first = found[0];
      if (found.some((f) => f?.sequenceId !== sequenceId)) return fail('有片段不在当前时间线上');
      if (ids.length) selectClips(ids);
      await seekTimeline(typeof args.timeMs === 'number' ? args.timeMs : first?.clip.startMs ?? 0);
      return ok({ ok: true });
    }
  }
  if (tool === 'script_begin') {
    // 脚本里可能写着先前看到的时间，内容变了要先让它核对；之后运行期间的改动由重跑解决
    const changed = args.dryRun === true ? null : stale(session);
    if (changed) return changed;
    seen.set(session, editor.draft);
    const token = `${++tokens}`, { selectedClipIds } = editorStore.getState();
    snapshots.set(session, { token, draft: editor.draft });
    return ok({ token, draft: editor.draft, scene: { playheadMs: Math.round(headTime()), selectedClipIds, sequenceId } });
  }
  if (tool === 'script_commit') {
    const from = snapshots.get(session);
    if (from?.token !== args.token || from?.draft !== editor.draft) { seen.set(session, editor.draft); return { content: JSON.stringify({ ok: false, conflict: true, error: { message: '用户一直在修改时间线，脚本没能提交', hint: '稍等一下再试' } }), isError: true }; }
    const r = run(args.calls as RawCall[], typeof args.label === 'string' ? { label: args.label } : { label: '运行脚本' });
    patchActivity(activity, { note: typeof args.label === 'string' ? args.label : '' });
    return r.ok ? ok({ ok: true }) : { content: JSON.stringify(r), isError: true };
  }
  if (tool === 'apply_edits' && args.dryRun !== true) { const changed = stale(session); if (changed) return changed; }
  const smart = tool === 'run_smart_tool', suggest = smart && args.suggest === true;
  if (smart && !getSmartTool(String(args.name))) return fail(`没有智能工具 ${String(args.name)}`, `可用：${smartToolSpecs().map((t) => t.name).join(', ')}`);
  if (!smart && getSmartTool(tool)) return fail(`${tool} 要通过 run_smart_tool 运行`);
  // 分析期间用户也可能在改，以开始时看到的为准
  if (!smart) { if (tool !== 'apply_edits') seen.set(session, editor.draft); else if (!seen.has(session)) seen.set(session, editor.draft); }
  const { outcome, note } = await runTool({ id: '', name: smart ? String(args.name) : tool, args: JSON.stringify(smart ? args.params ?? {} : args) }, {
    scratch: { get draft() { return editor.draft; }, run }, sequenceId, signal, onBatch: () => undefined, suggest,
  });
  patchActivity(activity, { note });
  return { content: outcome.content, isError: outcome.isError, ...(outcome.images ? { images: outcome.images } : {}) };
}

async function exportVideo(args: Record<string, unknown>, fileId: string, signal: AbortSignal): Promise<Outcome> {
  // 用户刚改过动效参数时，等画面更新完，成片才是他想要的样子
  await settleEdits(signal);
  const { draft } = editor, total = sequenceDuration(draft), format = /\.(\w+)$/.exec(String(args.path))![1]!.toLowerCase();
  if (!total) return fail('时间线上还没有内容');
  const { exporter } = services().media, capabilities = await exporter.getCapabilities();
  if (!(capabilities.formats as readonly string[]).includes(format)) return fail(`这个浏览器不能导出 ${format}`, `可用：${capabilities.formats.join(', ')}`);
  const audio = format === 'mp3' || format === 'm4a' || format === 'wav', side = typeof args.shortSide === 'number' ? args.shortSide : null, fps = typeof args.fps === 'number' ? args.fps : null;
  const startMs = typeof args.fromMs === 'number' ? args.fromMs : 0, endMs = Math.min(total, typeof args.toMs === 'number' ? args.toMs : total);
  if (startMs >= endMs) return fail(`导出范围无效：成片全长 ${total}ms`);
  const options = planExport({
    ...DEFAULT_EXPORT, kind: audio ? 'audio' : format === 'gif' ? 'gif' : 'video', ...(audio ? { audioFormat: format } : format === 'webm' ? { format, codec: 'vp9' } : {}),
    ...(side ? { shortSide: side, gifShortSide: side } : {}), ...(fps ? { fps, gifFps: Math.min(25, fps) } : {}),
  }, draft.canvas, draft.name, capabilities, startMs || endMs < total ? { startMs, endMs } : undefined);
  const result = (await runJob('导出成片', (job) => exporter.run(draft, options, { signal: job.signal, onProgress: (p) => job.update('正在导出', p.ratio) }), { signal, silent: true }))!;
  const saved = await fetch(`/api/live/file/${fileId}`, { method: 'PUT', body: result.blob, signal }), body = await saved.json() as { path?: string; error?: string };
  if (!saved.ok) return fail(body.error ?? '文件没有写入');
  return ok({ ok: true, path: body.path, size: formatBytes(result.blob.size), durationMs: Math.round(result.durationMs), ...(audio ? {} : { width: options.width, height: options.height, fps: options.fps }), ...(result.warning ? { warning: result.warning } : {}) });
}

interface Task { title: string; done: Promise<Outcome>; result: Outcome | null }
const tasks = new Map<string, Task>();
/** 本机服务发来「等得较久」时，先回复进展，任务继续在后台进行 */
const overdue = new Map<string, () => void>();
export const reportOverdue = (id: string): void => overdue.get(id)?.();

/** 执行一次调用。耗时超过一次调用能等的时间就转为后台任务，由 wait_task 取结果 */
export async function handleCall(call: LiveCall): Promise<Outcome> {
  let taskId: string, task: Task;
  if (call.tool === 'wait_task') {
    taskId = String(call.args.taskId);
    const found = tasks.get(taskId);
    if (!found) return fail('没有这个任务，或结果已经取走', '用 get_timeline 查看当前内容');
    task = found;
  } else {
    taskId = taskIdOf(call.id);
    const title = call.tool === 'run_smart_tool' ? toolTitle(String(call.args.name)) : TITLES[call.tool] ?? toolTitle(call.tool), activity = beginActivity(call.agent, title);
    // 开始时打开着哪份，智能体之后就锁定哪份
    const bind = FREE_TOOLS.includes(call.tool) ? null : editorStore.getState().projectId;
    const before = editor.draft;
    const done = execute(call, activity, new AbortController().signal).then(async (r) => {
      // 用户多半在看终端，这个页面在后台：浏览器会放慢后台页面的计时器，等自动保存可能要一分钟，因此改完立即保存
      if (editor.draft !== before) await saveNow();
      return bind && !call.draft ? { bind, ...r } : r;
    }).catch((e: unknown): Outcome => {
      if (!isAbort(e) && !(e instanceof Notice)) console.warn(call.tool, e);
      return fail(isAbort(e) ? '用户取消了这一步' : e instanceof Error ? e.message : String(e));
    });
    task = { title, done, result: null };
    void done.then((r) => { task.result = r; if (call.tool === 'script_begin' && !r.isError) { dropActivity(activity); return; } patchActivity(activity, { state: r.isError ? 'error' : 'ok', ...(r.isError ? { note: reason(r.content) } : {}) }); });
  }
  const waited = await Promise.race([task.done, new Promise<null>((resolve) => { overdue.set(call.id, () => resolve(null)); })]);
  overdue.delete(call.id);
  if (waited) { tasks.delete(taskId); return waited; }
  tasks.set(taskId, task);
  if (tasks.size > 50) tasks.delete(tasks.keys().next().value!);
  const job = jobStore.getState().jobs.find((j) => j.title === task.title);
  return ok({ status: 'running', taskId, title: task.title, ...(job ? { detail: job.detail, ...(job.ratio !== null ? { progress: `${Math.round(job.ratio * 100)}%` } : {}) } : {}), hint: '还在进行，用 wait_task 继续等' });
}
const reason = (content: string): string => { try { return (JSON.parse(content) as { error: { message: string } }).error.message; } catch { return ''; } };
