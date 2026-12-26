import {
  ROOT, DraftEditor, call, copyClips, createDraft, findClip, getSequence, sequenceDuration,
  type Clip, type Clipboard, type CommandCall, type CommandInput, type CommandName, type Draft, type HistoryEntry, type RawCall, type RunOptions, type RunResult, type SingleResult,
} from '@opencut/core';
import { useMemo } from 'react';
import { create } from 'zustand';
import { toast } from '@/ui/toast.tsx';
import { playbackStore } from './playback.ts';

export interface KeyframeRef { clipId: string; path: string; /** 相对片段开头 */ timeMs: number }
export type Monitor = { kind: 'timeline' } | { kind: 'asset'; assetId: string };
/** 时间线监看用同一对象，避免无意义的变更通知 */
const TIMELINE: Monitor = { kind: 'timeline' };
export interface EditorState {
  projectId: string | null;
  /** 界面应显示的草稿：拖动等预览期间为临时结果，其余时间与 committed 相同 */
  draft: Draft;
  committed: Draft;
  previewing: boolean;
  /** 正在编辑的时间线，root 或复合片段内容 ID */
  sequenceId: string;
  /** 进入复合片段的路径，首项恒为 root */
  sequencePath: string[];
  selectedClipIds: string[];
  /** 选中的转场，以其所在的前一个片段 ID 表示 */
  selectedTransition: string | null;
  selectedKeyframes: KeyframeRef[];
  /** 播放器正在看什么：时间线或单个素材 */
  monitor: Monitor;
  clipboard: Clipboard | null;
  history: { entries: readonly HistoryEntry[]; position: number };
  saveState: 'saved' | 'saving' | 'error';
  /** 还没写入草稿的改动（动效重新渲染后才生效）：撤销先放弃它们，不越过它们去撤更早的操作 */
  held: { undo?: HeldStep; redo?: HeldStep };
}
interface HeldStep { label: string; run(): void }

/** 当前草稿会话。换草稿时调用 openDraft，实例保持不变。 */
export const editor = new DraftEditor(createDraft({ id: 'draft_empty' }));

export const editorStore = create<EditorState>(() => ({
  projectId: null, draft: editor.draft, committed: editor.draft, previewing: false, sequenceId: ROOT, sequencePath: [ROOT],
  selectedClipIds: [], selectedTransition: null, selectedKeyframes: [], monitor: TIMELINE, clipboard: null,
  history: editor.history, saveState: 'saved', held: {},
}));
export const useEditor = editorStore;
const get = editorStore.getState, set = editorStore.setState;

/** 草稿变化后修正失效的引用：进入的复合片段、选中的片段与关键帧 */
function reconcile(draft: Draft): Partial<EditorState> {
  const state = get();
  let path = state.sequencePath;
  const broken = path.findIndex((id) => !getSequence(draft, id));
  if (broken > 0) path = path.slice(0, broken);
  const sequenceId = path[path.length - 1]!;
  const ids = new Set(getSequence(draft, sequenceId)!.tracks.flatMap((t) => t.clips.map((c) => c.id)));
  const keep = <T,>(list: T[], ok: (x: T) => boolean) => (list.every(ok) ? list : list.filter(ok));
  const transitionClip = state.selectedTransition ? findClip(draft, state.selectedTransition)?.clip : undefined;
  return {
    sequencePath: path, sequenceId, selectedClipIds: keep(state.selectedClipIds, (id) => ids.has(id)),
    selectedKeyframes: keep(state.selectedKeyframes, (k) => findClip(draft, k.clipId)?.clip.keyframes[k.path]?.some((f) => f.timeMs === k.timeMs) ?? false),
    selectedTransition: transitionClip && 'transition' in transitionClip && transitionClip.transition ? state.selectedTransition : null,
    monitor: state.monitor.kind === 'asset' && !draft.assets[state.monitor.assetId] ? TIMELINE : state.monitor,
  };
}
editor.subscribe((draft) => set({ draft, committed: draft, previewing: false, history: { ...editor.history }, ...reconcile(draft) }));

/** 监看时长随草稿与监看对象更新 */
editorStore.subscribe((state, previous) => {
  if (state.draft === previous.draft && state.monitor === previous.monitor && state.sequenceId === previous.sequenceId) return;
  const sequence = getSequence(state.draft, state.sequenceId);
  const durationMs = state.monitor.kind === 'asset' ? state.draft.assets[state.monitor.assetId]?.durationMs ?? 0 : sequence ? sequenceDuration(sequence) : 0;
  if (playbackStore.getState().durationMs !== durationMs) playbackStore.setState({ durationMs });
});

export function openDraft(draft: Draft): void {
  set({ projectId: draft.id, sequenceId: ROOT, sequencePath: [ROOT], selectedClipIds: [], selectedTransition: null, selectedKeyframes: [], monitor: TIMELINE, saveState: 'saved' });
  editor.load(draft);
}

// ---------- 修改草稿 ----------

export interface DispatchOptions extends RunOptions { /** 失败时不弹提示，由调用方处理 */ silent?: boolean }

function report(error: { message: string; hint?: string }, silent?: boolean): void {
  if (!silent) toast.error(error.message);
}
/** 执行一条命令。失败会弹出提示并返回 ok:false，草稿不变。 */
export function dispatch<N extends CommandName>(name: N, params: CommandInput<N>, options: DispatchOptions = {}): SingleResult<N> {
  pending = null;
  const r = editor.dispatch(name, params, options);
  if (!r.ok) { report(r.error, options.silent); if (get().previewing) cancelPreview(); }
  return r;
}
/** 原子执行多条命令，一次撤销 */
export function dispatchAll(calls: readonly (CommandCall | RawCall)[], options: DispatchOptions = {}): RunResult {
  pending = null;
  const r = editor.run(calls, options);
  if (!r.ok) { report(r.error, options.silent); if (get().previewing) cancelPreview(); }
  return r;
}

let pending: readonly (CommandCall | RawCall)[] | null = null;
/**
 * 拖动预览：在已提交的草稿上试运行这组命令，把结果显示出来但不进历史。每次调用都从已提交状态重新计算，因此传入的是「相对拖动开始」的完整命令。
 * 失败（如位置冲突）时保留上一次有效预览并返回 false。
 */
export function preview(calls: readonly (CommandCall | RawCall)[]): RunResult {
  const r = editor.run(calls, { dryRun: true, quick: true });
  if (r.ok) { pending = calls; set({ draft: r.draft, previewing: true }); }
  return r;
}
/** 把最近一次有效预览正式提交，对应一次撤销 */
export function commitPreview(options: DispatchOptions = {}): RunResult | null {
  const calls = pending;
  pending = null;
  if (!calls) { cancelPreview(); return null; }
  const r = editor.run(calls, options);
  if (!r.ok || r.historyId === null) cancelPreview();
  if (!r.ok) report(r.error, options.silent);
  return r;
}
export function cancelPreview(): void {
  pending = null;
  set({ draft: editor.draft, previewing: false });
}
/** 正在看还没应用的方案或预览时，第一次撤销只是放弃它，不会连带撤掉用户自己的上一步 */
export function undo(): void { const { previewing, held } = get(); if (previewing) cancelPreview(); else if (held.undo) held.undo.run(); else editor.undo(); }
export function redo(): void { const { previewing, held } = get(); if (previewing) cancelPreview(); else if (held.redo) held.redo.run(); else editor.redo(); }
/** 下一步撤销、恢复的是什么；没有可撤的为 null */
export const undoLabel = ({ held } = get()): string | null => held.undo?.label ?? (editor.canUndo ? editor.history.entries[editor.history.position - 1]!.label : null);
export const redoLabel = ({ held } = get()): string | null => held.redo?.label ?? (editor.canRedo ? editor.history.entries[editor.history.position]!.label : null);

// ---------- 选择与导航 ----------

/** 选中片段（自动带上同组片段）。mode：replace 替换；toggle 增减；add 追加 */
export function selectClips(ids: readonly string[], mode: 'replace' | 'toggle' | 'add' = 'replace'): void {
  const { draft, sequenceId, selectedClipIds } = get();
  const clips = getSequence(draft, sequenceId)?.tracks.flatMap((t) => t.clips) ?? [];
  const groups = new Set(clips.filter((c) => ids.includes(c.id) && c.groupId).map((c) => c.groupId));
  const expanded = [...new Set([...ids, ...clips.filter((c) => c.groupId && groups.has(c.groupId)).map((c) => c.id)])];
  let next = expanded;
  if (mode === 'add') next = [...new Set([...selectedClipIds, ...expanded])];
  if (mode === 'toggle') next = expanded.every((id) => selectedClipIds.includes(id)) ? selectedClipIds.filter((id) => !expanded.includes(id)) : [...new Set([...selectedClipIds, ...expanded])];
  set({ selectedClipIds: next, selectedTransition: null, selectedKeyframes: [], monitor: TIMELINE });
}
export function clearSelection(): void { set({ selectedClipIds: [], selectedTransition: null, selectedKeyframes: [] }); }
export function selectTransition(clipId: string): void { set({ selectedTransition: clipId, selectedClipIds: [], selectedKeyframes: [], monitor: TIMELINE }); }
export function selectKeyframes(keys: KeyframeRef[]): void { set({ selectedKeyframes: keys }); }
export function setMonitor(monitor: Monitor): void {
  const { monitor: old } = get();
  if (monitor.kind === old.kind && (monitor.kind === 'timeline' || (old.kind === 'asset' && monitor.assetId === old.assetId))) return;
  set({ monitor: monitor.kind === 'timeline' ? TIMELINE : monitor });
}
/** 双击复合片段进入其内部时间线 */
export function enterCompound(compoundId: string): void {
  set({ sequencePath: [...get().sequencePath, compoundId], sequenceId: compoundId, selectedClipIds: [], selectedTransition: null, selectedKeyframes: [], monitor: TIMELINE });
}
/** 返回到路径中的某一层，缺省上一层 */
export function leaveCompound(depth = get().sequencePath.length - 1): void {
  const sequencePath = get().sequencePath.slice(0, Math.max(1, depth));
  set({ sequencePath, sequenceId: sequencePath[sequencePath.length - 1]!, selectedClipIds: [], selectedTransition: null, selectedKeyframes: [] });
}
export function copySelection(): boolean {
  const { draft, selectedClipIds } = get();
  const clipboard = copyClips(draft, selectedClipIds);
  if (clipboard) set({ clipboard });
  return clipboard !== null;
}

// ---------- 读取 ----------

export const currentSequence = (state: EditorState = get()) => getSequence(state.draft, state.sequenceId)!;
/** 当前时间线总时长。playbackStore.durationMs 在监看素材时是素材时长，时间线界面用这里的值 */
export const timelineDuration = (state: EditorState = get()): number => sequenceDuration(currentSequence(state));
export const selectedClips = (state: EditorState = get()): Clip[] => {
  const wanted = new Set(state.selectedClipIds);
  return wanted.size ? currentSequence(state).tracks.flatMap((t) => t.clips.filter((c) => wanted.has(c.id))) : [];
};
export function useSelectedClips(): Clip[] {
  const draft = useEditor((s) => s.draft), ids = useEditor((s) => s.selectedClipIds), sequenceId = useEditor((s) => s.sequenceId);
  return useMemo(() => selectedClips({ ...get(), draft, selectedClipIds: ids, sequenceId }), [draft, ids, sequenceId]);
}
export { call };
