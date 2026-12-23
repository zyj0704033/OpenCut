import { DraftEditor, clipEnd, diffDrafts, findClip, formatSeconds, summarizeDraft, catalog, type Draft, type DraftChange } from '@opencut/core';
import { create } from 'zustand';
import { cancelPreview, dispatchAll, editor, editorStore, playbackStore, preview, selectClips } from '@/store';
import { services } from '@/app/services.ts';
import { confirmDialog, toast } from '@/ui';
import { isAbort } from '../jobs.ts';
import { aiSettings } from '../settings.ts';
import { runAgent } from './agent.ts';
import { flatten, rebase, type Batch } from './batches.ts';
import { createProvider } from './providers.ts';
import { toolTitle } from './tools.ts';
import type { Message } from './types.ts';

export type ChatItem =
  | { id: number; kind: 'user'; text: string }
  | { id: number; kind: 'assistant'; text: string; streaming: boolean }
  | { id: number; kind: 'tool'; title: string; state: 'running' | 'ok' | 'error'; note: string }
  | { id: number; kind: 'error'; text: string }
  | { id: number; kind: 'proposal'; proposal: Proposal };
export interface Proposal {
  label: string;
  changes: DraftChange[];
  status: 'pending' | 'applied' | 'discarded' | 'reverted';
  historyId: number | null;
}
interface AssistantState {
  items: ChatItem[];
  running: boolean;
  /** 模型在思考，还没有输出 */
  thinking: boolean;
  /** 时间线上正在显示方案效果 */
  previewing: boolean;
}
export const assistantStore = create<AssistantState>(() => ({ items: [], running: false, thinking: false, previewing: false }));
const set = assistantStore.setState, get = assistantStore.getState;

let nextId = 1;
/** 对话历史（发给模型的），与界面条目分开 */
let messages: Message[] = [];
let abort: AbortController | null = null;
/** 尚未应用的方案：基于哪个草稿、做了哪些批次 */
let pending: { base: Draft; editor: DraftEditor; batches: Batch[]; label: string; projectId: string | null; sequenceId: string } | null = null;

const push = <T extends Omit<ChatItem, 'id'>>(item: T): number => { const id = nextId++; set((s) => ({ items: [...s.items, { ...item, id } as unknown as ChatItem] })); return id; };
const patch = (id: number, change: object) => set((s) => ({ items: s.items.map((i) => (i.id === id ? ({ ...i, ...change } as ChatItem) : i)) }));
const setProposal = (id: number, change: Partial<Proposal>) => set((s) => ({ items: s.items.map((i) => (i.id === id && i.kind === 'proposal' ? { ...i, proposal: { ...i.proposal, ...change } } : i)) }));
const pendingItem = () => get().items.findLast((i): i is Extract<ChatItem, { kind: 'proposal' }> => i.kind === 'proposal' && i.proposal.status === 'pending');

/** 随每条用户消息附上的草稿状态 */
function context(draft: Draft): string {
  const { sequenceId, selectedClipIds, history } = editorStore.getState();
  const last = history.entries[history.position - 1];
  return [
    '<草稿状态>', summarizeDraft(draft, { catalog, sequenceId, maxClipsPerTrack: 80 }),
    `当前时间线：${sequenceId}；播放头：${Math.round(playbackStore.getState().timeMs)}ms；选中：${selectedClipIds.join(', ') || '无'}`,
    ...(last ? [`最近一次操作：${last.label}（${last.origin === 'ai' ? '助手' : '用户'}）`] : []),
    '</草稿状态>',
  ].join('\n');
}

/** 在时间线和播放器里直接显示方案效果；不进历史 */
export function showPreview(on: boolean): void {
  if (!on || !pending || !pending.batches.length) { if (get().previewing) cancelPreview(); set({ previewing: false }); return; }
  const plan = editor.draft === pending.base ? { ok: true as const, calls: flatten(pending.batches) } : rebase(pending.batches, editor.draft);
  set({ previewing: plan.ok && preview(plan.calls).ok });
}
// 用户动手编辑会结束预览，界面状态随之更新
editorStore.subscribe((s, before) => {
  if (before.previewing && !s.previewing && get().previewing) set({ previewing: false });
  if (s.projectId !== before.projectId && get().items.length) resetChat();
});

export async function send(text: string): Promise<void> {
  if (get().running || !text.trim()) return;
  const { sequenceId, projectId } = editorStore.getState();
  // 上一个方案还没处理时，在它的基础上继续改；草稿已被改动过则先挪到最新草稿上
  if (pending && (pending.projectId !== projectId || pending.sequenceId !== sequenceId)) dropPending('discarded');
  if (pending && editor.draft !== pending.base) {
    const moved = rebase(pending.batches, editor.draft);
    if (!moved.ok) dropPending('discarded');
    else pending = begin(moved.calls.length ? [moved.calls] : [], pending.label);
  }
  const plan = pending ??= begin([], '');
  const first = !plan.batches.length;
  push({ kind: 'user', text: text.trim() });
  messages.push({ role: 'user', text: `${context(plan.editor.draft)}\n${first ? '' : '（以上状态包含你上一个方案中的修改，用户还没有应用，可以继续调整。）\n'}\n${text.trim()}` });

  abort = new AbortController();
  set({ running: true, thinking: true });
  let speaking: number | null = null, spoken = '';
  const endSpeech = () => { if (speaking !== null) patch(speaking, { streaming: false }); speaking = null; spoken = ''; };
  let tool = 0;
  try {
    const outcome = await runAgent(await createProvider(aiSettings.getState().connection), messages, {
      scratch: plan.editor, sequenceId, signal: abort.signal,
      onBatch(batch, label) {
        plan.batches.push(batch);
        if (label) plan.label = plan.label && plan.label !== label ? `${plan.label}、${label}` : label;
        // 边做边在时间线上显示
        if (editor.draft === plan.base) showPreview(true);
      },
    }, {
      onText(delta) { if (speaking === null) speaking = push({ kind: 'assistant', text: '', streaming: true }); spoken += delta; patch(speaking, { text: spoken }); if (get().thinking) set({ thinking: false }); },
      onThinking() { if (!get().thinking && speaking === null) set({ thinking: true }); },
      onTurnEnd() { endSpeech(); set({ thinking: false }); },
      onToolStart(call) { tool = push({ kind: 'tool', title: toolTitle(call.name), state: 'running', note: '' }); },
      onToolEnd(_, ok, note) { patch(tool, { state: ok ? 'ok' : 'error', note }); set({ thinking: true }); },
    });
    if (outcome === 'limit') push({ kind: 'error', text: '步骤较多，先停在这里。可以回复「继续」。' });
    if (outcome === 'refusal') { messages.pop(); push({ kind: 'error', text: '模型拒绝了这个请求，请换个说法。' }); }
  } catch (e) {
    if (isAbort(e)) push({ kind: 'error', text: '已停止' });
    else push({ kind: 'error', text: e instanceof Error ? e.message : String(e) });
    // 没有得到回复的用户消息不留在历史里，重发时不会重复
    if (messages.at(-1)?.role === 'user') messages.pop();
  } finally {
    endSpeech();
    set((s) => ({ running: false, thinking: false, items: s.items.map((i) => (i.kind === 'tool' && i.state === 'running' ? { ...i, state: 'error', note: '已停止' } : i)) }));
    abort = null;
    finishPlan(plan, text.trim());
  }
}
function begin(calls: ReturnType<typeof flatten>[], label: string): NonNullable<typeof pending> {
  const { projectId, sequenceId } = editorStore.getState(), scratch = new DraftEditor(editor.draft), batches: Batch[] = [];
  for (const c of calls) { const r = scratch.run(c, { origin: 'ai' }); if (r.ok) batches.push({ calls: c, results: r.results }); }
  return { base: editor.draft, editor: scratch, batches, label, projectId, sequenceId };
}
/** 把本轮修改整理成一张方案卡片 */
function finishPlan(plan: NonNullable<typeof pending>, request: string): void {
  if (plan !== pending) return;
  const changes = diffDrafts(plan.base, plan.editor.draft);
  const old = pendingItem();
  if (!plan.batches.length || !changes.length) { if (!old) { pending = null; showPreview(false); } return; }
  // 继续修改上一个方案时，旧卡片让位给合并后的新卡片
  if (old) set((s) => ({ items: s.items.filter((i) => i.id !== old.id) }));
  plan.label ||= request.replace(/\s+/g, ' ').slice(0, 20);
  push({ kind: 'proposal', proposal: { label: plan.label, changes, status: 'pending', historyId: null } });
  if (editor.draft === plan.base && !get().previewing) showPreview(true);
}
export function stop(): void { abort?.abort(); }

function dropPending(status: 'discarded'): void { const item = pendingItem(); pending = null; showPreview(false); if (item) setProposal(item.id, { status }); }
export function discardProposal(): void {
  dropPending('discarded');
  messages.push({ role: 'user', text: '（用户放弃了刚才的方案，草稿没有改变。）' }, { role: 'assistant', text: '好的。', calls: [], raw: null });
}
/** 应用方案：全部修改作为一步历史提交，来源标记为 AI */
export function applyProposal(): void {
  const item = pendingItem();
  if (!pending || !item) return;
  const plan = editor.draft === pending.base ? { ok: true as const, calls: flatten(pending.batches) } : rebase(pending.batches, editor.draft);
  if (!plan.ok) { toast.error(`草稿已变化，方案无法直接应用：${plan.error.message}`); return; }
  const r = dispatchAll(plan.calls, { origin: 'ai', label: pending.label.slice(0, 40) });
  if (!r.ok) return;
  pending = null;
  set({ previewing: false });
  setProposal(item.id, { status: 'applied', historyId: r.historyId, changes: r.changes });
}
/** 撤销已应用的方案。之后还有别的操作时先说明会一并撤销 */
export async function revertProposal(id: number): Promise<void> {
  const item = get().items.find((i) => i.id === id);
  if (item?.kind !== 'proposal') return;
  const { entries, position } = editor.history, index = entries.findIndex((e) => e.id === item.proposal.historyId);
  if (index < 0 || index >= position) { toast.info('这次修改已经被撤销，或已超出历史记录范围'); setProposal(id, { status: 'reverted' }); return; }
  const later = position - 1 - index;
  if (later && !(await confirmDialog({ title: '撤销助手的修改', message: `在它之后还有 ${later} 步操作，会一并撤销。之后仍可用「恢复」找回。`, confirm: '撤销' }))) return;
  cancelPreview();
  editor.goTo(index);
  setProposal(id, { status: 'reverted' });
}
// 用户用快捷键撤销/恢复时，卡片状态保持一致
editor.subscribe((_, event) => {
  if (event.type !== 'undo' && event.type !== 'redo') return;
  const { entries, position } = editor.history;
  for (const i of get().items) {
    if (i.kind !== 'proposal' || i.proposal.historyId === null) continue;
    const at = entries.findIndex((e) => e.id === i.proposal.historyId), status = at >= 0 && at < position ? 'applied' : 'reverted';
    if (i.proposal.status !== status) setProposal(i.id, { status });
  }
});
export function resetChat(): void {
  stop();
  messages = [];
  pending = null;
  if (get().previewing) cancelPreview();
  set({ items: [], previewing: false });
}
/** 点击消息中的片段 ID：选中并定位 */
export function revealClip(id: string): void {
  const { draft, sequenceId } = editorStore.getState(), found = findClip(draft, id);
  if (!found) { toast.info(`${id} 不在当前时间线上`); return; }
  if (found.sequenceId === sequenceId) selectClips([id]);
  void services().media.player.seek(found.clip.startMs);
}
export const describeSpan = (id: string): string => { const f = findClip(editorStore.getState().draft, id); return f ? `${formatSeconds(f.clip.startMs)}–${formatSeconds(clipEnd(f.clip))}` : ''; };
