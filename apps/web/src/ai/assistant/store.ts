import { DraftEditor, clipEnd, diffDrafts, findClip, formatSeconds, type Draft } from '@opencut/core';
import { create } from 'zustand';
import { captureFrames } from '@/app/capture.ts';
import { seekTimeline } from '@/app/seek.ts';
import { cancelPreview, dispatchAll, editor, editorStore, headTime, preview, selectClips } from '@/store';
import { confirmDialog, toast } from '@/ui';
import { Notice, readCache, writeCache } from '../features/common.ts';
import { getSmartTool } from '../features/index.ts';
import { isAbort } from '../jobs.ts';
import { aiSettings } from '../settings.ts';
import { runAgent } from './agent.ts';
import { flatten, rebase, type Batch } from './batches.ts';
import { compact } from './compact.ts';
import { describeSituation, hasPicture } from './context.ts';
import { createProvider } from './providers.ts';
import { reviewChanges, type Review } from './review.ts';
import { applySmartTool, base64, toolTitle, type PlanStep } from './tools.ts';
import type { ImagePart, Message } from './types.ts';

export type ChatItem =
  | { id: number; kind: 'user'; text: string; /** 随消息附上的画面 */ picture?: string }
  | { id: number; kind: 'assistant'; text: string; streaming: boolean }
  | { id: number; kind: 'tool'; title: string; state: 'running' | 'ok' | 'error' | 'skipped'; note: string }
  | { id: number; kind: 'plan'; steps: PlanStep[] }
  | { id: number; kind: 'notice'; text: string }
  | { id: number; kind: 'error'; text: string; /** 可以一键重试的请求 */ retry?: string }
  | { id: number; kind: 'proposal'; proposal: Proposal };
export interface Proposal {
  label: string;
  review: Review;
  /** 方案中几个时刻的画面，稍后填入 */
  shots: { timeMs: number; url: string }[];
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
/** 每次清空对话加一：之前还没结束的请求不再往新对话里写东西 */
let session = 0;
/** 尚未应用的方案：基于哪个草稿、做了哪些批次 */
let pending: { base: Draft; editor: DraftEditor; batches: Batch[]; label: string; projectId: string | null; sequenceId: string } | null = null;

const push = <T extends Omit<ChatItem, 'id'>>(item: T): number => { const id = nextId++; set((s) => ({ items: [...s.items, { ...item, id } as unknown as ChatItem] })); return id; };
const patch = (id: number, change: object) => set((s) => ({ items: s.items.map((i) => (i.id === id ? ({ ...i, ...change } as ChatItem) : i)) }));
const setProposal = (id: number, change: Partial<Proposal>) => set((s) => ({ items: s.items.map((i) => (i.id === id && i.kind === 'proposal' ? { ...i, proposal: { ...i.proposal, ...change } } : i)) }));
const pendingItem = () => get().items.findLast((i): i is Extract<ChatItem, { kind: 'proposal' }> => i.kind === 'proposal' && i.proposal.status === 'pending');

/** 编辑现场：随每条用户消息附上，本地智能体也用它了解用户在看什么 */
export function situation(draft: Draft): string {
  const { sequenceId, selectedClipIds, selectedTransition, monitor, history } = editorStore.getState(), last = history.entries[history.position - 1];
  return describeSituation(draft, { sequenceId, headMs: headTime(), selectedClipIds, selectedTransition, viewingAsset: monitor.kind === 'asset' ? monitor.assetId : null, lastEdit: last ? { label: last.label, byAssistant: last.origin === 'ai' } : null });
}
/** 播放头处的画面。画不出来或太慢就不附，不耽误提问 */
async function currentFrame(draft: Draft): Promise<{ image: ImagePart; url: string } | null> {
  const { sequenceId } = editorStore.getState();
  if (!aiSettings.getState().sendFrame || !hasPicture(draft, sequenceId)) return null;
  try {
    const blobs = await Promise.race([captureFrames(draft, [Math.round(headTime())], { sequenceId, height: 360, quality: 0.8 }), new Promise<null>((r) => { setTimeout(() => r(null), 6000); })]), blob = blobs?.[0];
    return blob ? { image: { mediaType: 'image/jpeg', base64: await base64(blob) }, url: URL.createObjectURL(blob) } : null;
  } catch { return null; }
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
  if (s.projectId !== before.projectId) { clearChat(); if (s.projectId) void restore(s.projectId); }
});

/** 上一个方案还没处理时在它的基础上继续改；草稿已被改动过则先挪到最新草稿上 */
function openPlan(): NonNullable<typeof pending> {
  const { sequenceId, projectId } = editorStore.getState();
  if (pending && (pending.projectId !== projectId || pending.sequenceId !== sequenceId)) dropPending('discarded');
  if (pending && editor.draft !== pending.base) {
    const moved = rebase(pending.batches, editor.draft);
    if (!moved.ok) dropPending('discarded');
    else pending = begin(moved.calls.length ? [moved.calls] : [], pending.label);
  }
  return pending ??= begin([], '');
}
/** 执行工具时共用的回调：登记修改、实时预览、显示计划与各步进度 */
function hooks(plan: NonNullable<typeof pending>) {
  let planItem: number | null = null, step: number | null = null;
  return {
    onBatch(batch: Batch, label: string | undefined) {
      plan.batches.push(batch);
      if (label && !plan.label.split('、').includes(label)) plan.label = plan.label ? `${plan.label}、${label}` : label;
      // 边做边在时间线上显示
      if (editor.draft === plan.base) showPreview(true);
    },
    onPlan(steps: PlanStep[]) { if (planItem === null) planItem = push({ kind: 'plan', steps }); else patch(planItem, { steps }); },
    onStep(s: { title: string; state: 'running' | 'ok' | 'skipped'; note: string }) { if (s.state === 'running') step = push({ kind: 'tool', title: s.title, state: 'running', note: '' }); else if (step !== null) patch(step, { state: s.state, note: s.note }); },
  };
}
function settle(plan: NonNullable<typeof pending>, request: string, mine: number): void {
  if (mine !== session) return;
  set((s) => ({ running: false, thinking: false, items: s.items.map((i) => (i.kind === 'tool' && i.state === 'running' ? { ...i, state: 'error', note: '已停止' } : i)) }));
  abort = null;
  finishPlan(plan, request);
  void remember();
}

export async function send(text: string): Promise<void> {
  const request = text.trim();
  if (get().running || !request) return;
  const plan = openPlan(), mine = session, first = !plan.batches.length, item = push({ kind: 'user', text: request });
  abort = new AbortController();
  const { signal } = abort;
  set({ running: true, thinking: true });
  let speaking: number | null = null, spoken = '', tool = 0;
  const endSpeech = () => { if (speaking !== null) patch(speaking, { streaming: false }); speaking = null; spoken = ''; };
  try {
    const provider = await createProvider(aiSettings.getState().connection), frame = await currentFrame(plan.editor.draft);
    signal.throwIfAborted();
    if (frame) patch(item, { picture: frame.url });
    messages.push({ role: 'user', ...(frame ? { images: [frame.image] } : {}), text: `${situation(plan.editor.draft)}\n${frame ? '（附图为播放头处的当前画面。）\n' : ''}${first ? '' : '（以上状态包含你上一个方案中的修改，用户还没有应用，可以继续调整。）\n'}\n${request}` });
    const outcome = await runAgent(provider, messages, { scratch: plan.editor, sequenceId: plan.sequenceId, signal, ...hooks(plan) }, {
      onText(delta) { if (speaking === null) speaking = push({ kind: 'assistant', text: '', streaming: true }); spoken += delta; patch(speaking, { text: spoken }); if (get().thinking) set({ thinking: false }); },
      onThinking() { if (!get().thinking && speaking === null) set({ thinking: true }); },
      onTurnEnd() { endSpeech(); set({ thinking: false }); },
      // 计划有自己的卡片，不再逐条列出更新
      onToolStart(call) { tool = call.name === 'update_plan' ? 0 : push({ kind: 'tool', title: toolTitle(call.name), state: 'running', note: '' }); },
      onToolEnd(_, ok, note) { patch(tool, { state: ok ? 'ok' : 'error', note }); set({ thinking: true }); },
      onNotice(notice, restart) {
        if (restart && speaking !== null) { const half = speaking; set((s) => ({ items: s.items.filter((i) => i.id !== half) })); speaking = null; spoken = ''; }
        push({ kind: 'notice', text: notice }); set({ thinking: true });
      },
    }, { state: () => situation(plan.editor.draft) });
    if (outcome === 'limit') push({ kind: 'error', text: '步骤较多，先停在这里。', retry: '继续' });
    if (outcome === 'refusal') { messages.pop(); push({ kind: 'error', text: '模型拒绝了这个请求，请换个说法。' }); }
  } catch (e) {
    if (mine !== session) return;
    const halted = isAbort(e);
    push({ kind: 'error', text: halted ? '已停止' : e instanceof Error ? e.message : String(e), ...(halted ? {} : { retry: plan.batches.length && !first ? '继续' : request }) });
    // 没有得到回复的用户消息不留在历史里，重发时不会重复
    if (messages.at(-1)?.role === 'user') messages.pop();
  } finally { endSpeech(); settle(plan, request, mine); }
}

/** 重新发送失败的请求：去掉失败的那一问一答，不在对话里重复 */
export function retry(id: number): void {
  const { items, running } = get(), at = items.findIndex((i) => i.id === id), failed = items[at];
  if (running || failed?.kind !== 'error' || !failed.retry) return;
  const asked = items.findLastIndex((i, k) => k < at && i.kind === 'user'), clean = asked >= 0 && items.slice(asked + 1, at).every((i) => i.kind === 'notice');
  set({ items: items.filter((_, k) => k !== at && !(clean && k >= asked && k < at)) });
  void send(failed.retry);
}

/** 不经过大模型的一键流程：同样先给出方案预览，满意再应用 */
export async function runWorkflow(name: string, params: Record<string, unknown> = {}): Promise<void> {
  const smart = getSmartTool(name);
  if (get().running || !smart) return;
  const plan = openPlan(), mine = session;
  push({ kind: 'user', text: smart.title });
  abort = new AbortController();
  set({ running: true, thinking: false });
  try {
    const { result, error } = await applySmartTool(smart, smart.params.parse(params), { scratch: plan.editor, sequenceId: plan.sequenceId, signal: abort.signal, ...hooks(plan) });
    if (error) throw new Error(error.message);
    push({ kind: 'assistant', text: `${result.summary}。`, streaming: false });
    // 之后接着聊时，模型知道刚才做过什么
    messages.push({ role: 'user', text: `（用户运行了一键「${smart.title}」，参数 ${JSON.stringify(params)}）` }, { role: 'assistant', text: `已完成：${result.summary}`, calls: [], raw: null });
  } catch (e) {
    if (mine !== session) return;
    push({ kind: 'error', text: isAbort(e) ? '已停止' : e instanceof Error ? e.message : String(e) });
    if (!isAbort(e) && !(e instanceof Notice)) console.warn(name, e);
  } finally { settle(plan, smart.title, mine); }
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
  const review = reviewChanges(plan.base, plan.editor.draft, changes, plan.sequenceId), id = push({ kind: 'proposal', proposal: { label: plan.label, review, shots: [], status: 'pending', historyId: null } });
  if (editor.draft === plan.base && !get().previewing) showPreview(true);
  void illustrate(id, plan.editor.draft, plan.sequenceId, review.moments);
}
/** 逐张渲染方案画面，不阻塞操作；卡片已处理掉就不再继续 */
async function illustrate(id: number, draft: Draft, sequenceId: string, moments: readonly number[]): Promise<void> {
  const shots: Proposal['shots'] = [];
  for (const timeMs of moments) {
    if (!get().items.some((i) => i.id === id)) break;
    try { const [blob] = await captureFrames(draft, [timeMs], { sequenceId, height: 144, quality: 0.75 }); if (blob) { shots.push({ timeMs, url: URL.createObjectURL(blob) }); setProposal(id, { shots: [...shots] }); } } catch { return; }
  }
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
  setProposal(item.id, { status: 'applied', historyId: r.historyId });
  void remember();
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
function clearChat(): void {
  stop();
  session++; abort = null;
  messages = [];
  pending = null;
  if (get().previewing) cancelPreview();
  for (const i of get().items) { if (i.kind === 'proposal') for (const x of i.proposal.shots) URL.revokeObjectURL(x.url); if (i.kind === 'user' && i.picture) URL.revokeObjectURL(i.picture); }
  set({ items: [], previewing: false, running: false, thinking: false });
}
export function resetChat(): void { clearChat(); void remember(); }

// ---------- 对话随草稿保存在本机 ----------

interface Saved { items: ChatItem[]; digest: string | null }
const chatKey = (projectId: string) => `chat|${projectId}`;
/** 画面和未处理的方案不保存；模型历史存成概要，下次接着聊时作为开头 */
async function remember(): Promise<void> {
  const { projectId } = editorStore.getState();
  if (!projectId || get().running) return;
  const items = get().items.slice(-60).map((i): ChatItem => (i.kind === 'proposal' ? { ...i, proposal: { ...i.proposal, shots: [], historyId: null, status: i.proposal.status === 'pending' ? 'discarded' : i.proposal.status } } : i.kind === 'user' ? { id: i.id, kind: 'user', text: i.text } : i.kind === 'error' ? { id: i.id, kind: 'error', text: i.text } : i));
  await writeCache(chatKey(projectId), { items, digest: messages.length ? compact(messages, '', 6000).text : null } satisfies Saved);
}
async function restore(projectId: string): Promise<void> {
  const saved = await readCache<Saved>(chatKey(projectId));
  if (!saved?.items.length || editorStore.getState().projectId !== projectId || get().items.length || get().running) return;
  set({ items: saved.items.map((i) => ({ ...i, id: nextId++ })) });
  messages = saved.digest ? [{ role: 'user', text: saved.digest }, { role: 'assistant', text: '好的，我记得之前的内容。', calls: [], raw: null }] : [];
}
/** 点击消息中的片段 ID：选中并定位 */
export function revealClip(id: string): void {
  const { draft, sequenceId } = editorStore.getState(), found = findClip(draft, id);
  if (!found) { toast.info(`${id} 不在当前时间线上`); return; }
  if (found.sequenceId === sequenceId) selectClips([id]);
  void seekTimeline(found.clip.startMs);
}
export const describeSpan = (id: string): string => { const f = findClip(editorStore.getState().draft, id); return f ? `${formatSeconds(f.clip.startMs)}–${formatSeconds(clipEnd(f.clip))}` : ''; };
