import { ROOT, clipEnd, clipToSourceTime, findClip, getSequence, graphicOf, graphicRestMs, sourceToClipTime, type Clip, type Draft, type Graphic, type GraphicChange, type GraphicParam } from '@opencut/core';
import { create } from 'zustand';
import { isAbort, runJob } from '@/ai/jobs.ts';
import { patchRenderOptions } from '@/app/render-options.ts';
import { seekTimeline } from '@/app/seek.ts';
import { editor, editorStore, headTime, playbackStore } from '@/store';
import { toast } from '@/ui/toast.tsx';
import { updateGraphic } from './place.ts';
import { GraphicError, graphicStatus, renderGraphic, renderStills, type GraphicStatus } from './service.ts';

type VideoClip = Extract<Clip, { type: 'video' }>;
/** 停手这么久后先画眼前这一帧，再过一会儿才更新整段：连续调整时每次只等一帧 */
export const STILL_MS = 350, SETTLE_MS = 3000;
type Content = Pick<GraphicChange, 'props' | 'durationMs' | 'whole' | 'startMs'> & { params: GraphicParam[]; label: string };
export interface GraphicEdit extends Content {
  key: string;
  /** 渲染途中从这些片段分割、复制出来的也算在内 */
  clipIds: string[];
  /** 改动所依据的那一版 */
  assetId: string;
  /** settling 等用户停手；queued 等前一段渲染完；failed 出错，等用户决定；blocked 代码未经同意 */
  stage: 'settling' | 'queued' | 'rendering' | 'failed' | 'blocked';
  detail: string; ratio: number; /** 按已用时间估算 */ etaMs: number | null; error: GraphicError | null; trust: boolean;
  /** 每一项改动之前的样子，供撤销；序号越大越近 */
  steps: (Content | null)[]; order: number;
}
/** 整段画面更新之前，先在预览里画出的那一帧 */
export interface GraphicStill { key: string; clipId: string; timeMs: number; url: string | null }
interface State { edits: Record<string, GraphicEdit>; still: GraphicStill | null; /** 刚更新完的片段，提示几秒 */ updated: readonly string[]; /** undefined 还没查过；null 没有本机服务 */ status: GraphicStatus | null | undefined }
/** 还没有体现在画面上的参数改动。画面更新后才写入草稿，因此撤销、保存的总是参数与画面一致的版本 */
export const graphicStore = create<State>(() => ({ edits: {}, still: null, updated: [], status: undefined }));
const get = graphicStore.getState;
export const editKey = (clips: readonly Pick<Clip, 'id'>[]): string => clips.map((c) => c.id).sort().join();
const patch = (key: string, change: Partial<GraphicEdit>): void => graphicStore.setState((s) => (s.edits[key] ? { edits: { ...s.edits, [key]: { ...s.edits[key], ...change } } } : s));
/** 某个片段还没生效的改动 */
export const editOf = (edits: State['edits'], clipId: string): GraphicEdit | undefined => Object.values(edits).find((e) => e.clipIds.includes(clipId));
/** 还在等待或渲染；出错、等用户决定的不算 */
export const working = (e: GraphicEdit): boolean => e.stage !== 'failed' && e.stage !== 'blocked';

export async function refreshStatus(): Promise<void> { const status = await graphicStatus(); graphicStore.setState({ status }); }

const timers = new Map<string, ReturnType<typeof setTimeout>>();
let active: { key: string; abort: AbortController } | null = null, serial = 0;
const stop = (key: string): void => { clearTimeout(timers.get(key)); timers.delete(key); if (active?.key === key) active.abort.abort(); };

/** 放弃改动，参数回到与画面一致的值 */
export function discardEdit(key: string): void {
  stop(key);
  if (get().still?.key === key) clearStill();
  graphicStore.setState((s) => { const { [key]: _, ...edits } = s.edits; return { edits }; });
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const content = ({ props, params, label, durationMs, whole, startMs }: Content): Content => ({ props, params, label, ...(durationMs === undefined ? {} : { durationMs }), ...(whole ? { whole } : {}), ...(startMs === undefined ? {} : { startMs }) });

/** 记下参数改动：先画出眼前这一帧，停手后更新整段画面。clips 须共用同一份动效 */
export function changeGraphic(clips: readonly Clip[], change: GraphicChange & { params?: GraphicParam[] }, { label = '修改动效', now = false, hold = false }: { label?: string; /** 不必等，马上更新整段 */ now?: boolean; /** 只记下，还不开始计时，用于输入法选字途中 */ hold?: boolean } = {}): void {
  const first = clips[0] as VideoClip, g = graphicOf(editor.draft, first), key = editKey(clips), old = editOf(get().edits, first.id);
  if (!g) return;
  undone = [];
  // 这几个片段从此跟着新的改动走，不再受别的改动影响
  for (const e of Object.values(get().edits)) if (e.key !== key && e.clipIds.some((id) => clips.some((c) => c.id === id))) {
    const rest = e.clipIds.filter((id) => !clips.some((c) => c.id === id));
    if (rest.length) patch(e.key, { clipIds: rest }); else discardEdit(e.key);
  }
  const base = old?.assetId === first.assetId ? old : undefined, props = Object.fromEntries(Object.entries({ ...base?.props, ...change.props }).filter(([k, v]) => !same(v, g.props[k])));
  const next = content({ props, params: change.params ?? base?.params ?? g.params, label, durationMs: change.durationMs ?? base?.durationMs, whole: change.whole ?? base?.whole, startMs: change.startMs ?? base?.startMs } as Content);
  if (next.durationMs === g.durationMs && !next.whole) delete next.durationMs;
  // 改回了原来的值，不必重做
  if (!Object.keys(props).length && next.durationMs === undefined && !next.whole && same(next.params, g.params)) { discardEdit(key); return; }
  // 接连改同一项（如打字）算一步
  const steps = !base ? [null] : base.label === label ? base.steps : [...base.steps, content(base)];
  begin({ ...next, key, clipIds: clips.map((c) => c.id), assetId: first.assetId, stage: 'settling', detail: '', ratio: 0, etaMs: null, error: null, trust: base?.trust ?? false, steps, order: ++serial }, now ? 0 : SETTLE_MS, hold);
  if (hold || now) return;
  // 播放头不在这段动效上时，改了什么也看不到
  if (!playbackStore.getState().playing && getSequence(editor.draft, editorStore.getState().sequenceId)?.tracks.some((t) => t.clips.some((c) => c.id === first.id)) && !covers(first, headTime())) void seekTimeline(restTime(first));
}
function begin(edit: GraphicEdit, delayMs: number, hold = false): void {
  stop(edit.key);
  graphicStore.setState((s) => ({ edits: { ...s.edits, [edit.key]: edit }, updated: [] }));
  if (hold) return;
  settleLater(edit.key, delayMs);
  if (delayMs) sketchSoon(STILL_MS);
}
function settleLater(key: string, delayMs = SETTLE_MS): void { clearTimeout(timers.get(key)); timers.set(key, setTimeout(() => { timers.delete(key); enqueue(key); }, delayMs)); }
function enqueue(key: string): void { patch(key, { stage: 'queued', error: null }); pump(); }
/** 出错后重试；trust 为用户同意运行来自别处的代码 */
export function retryEdit(key: string, trust = false): void { stop(key); if (trust) patch(key, { trust }); enqueue(key); }

/** 改动所在的片段仍在用那一版画面 */
const holders = (draft: Draft, e: GraphicEdit): string[] => e.clipIds.filter((id) => { const c = findClip(draft, id)?.clip; return c?.type === 'video' && c.assetId === e.assetId; });
/** 把改动代入动效的当前内容 */
export const edited = (g: Graphic, e: Pick<GraphicEdit, 'props' | 'params' | 'durationMs'> | undefined): Graphic => (e ? { ...g, props: { ...g.props, ...e.props }, params: e.params, ...(e.durationMs === undefined ? {} : { durationMs: e.durationMs }) } : g);
/** 连同用户还没生效的改动，这个片段的动效现在应是什么样。出错或未经同意的改动不算 */
export function wantedGraphic(clip: VideoClip): Graphic | null {
  const g = graphicOf(editor.draft, clip), e = editOf(get().edits, clip.id);
  return g && edited(g, e && working(e) && e.assetId === clip.assetId ? e : undefined);
}
/** 等待更新的动效 */
export const pendingEdits = (): GraphicEdit[] => Object.values(get().edits);
/** 停手的不再等，现在就开始更新 */
export function flushEdits(): void { for (const e of pendingEdits()) if (e.stage === 'settling') { stop(e.key); enqueue(e.key); } }

/** 现在就更新，等到没有还在更新的为止；出错或等用户决定的不等 */
export function settleEdits(signal?: AbortSignal): Promise<void> {
  flushEdits();
  return new Promise((resolve, reject) => {
    const check = () => { if (!pendingEdits().some(working)) { off(); resolve(); } }, abort = () => { off(); reject(signal!.reason as Error); };
    const stopListening = graphicStore.subscribe(check), off = () => { stopListening(); signal?.removeEventListener('abort', abort); };
    signal?.addEventListener('abort', abort);
    if (signal?.aborted) abort(); else check();
  });
}

// ---------- 先看眼前这一帧 ----------

const covers = (c: Clip, timeMs: number): boolean => timeMs >= c.startMs && timeMs < clipEnd(c);
/** 内容出齐的一刻在时间线何处 */
const restTime = (c: VideoClip): number => { const g = graphicOf(editor.draft, c)!; return Math.round(c.startMs + Math.min(c.durationMs - 1, Math.max(0, c.freezeMs === null ? sourceToClipTime(c, graphicRestMs(g.durationMs)) : 0))); };
let sketching: AbortController | null = null, sketchTimer: ReturnType<typeof setTimeout> | undefined;
function clearStill(): void {
  sketching?.abort(); sketching = null;
  const { still } = get();
  if (!still) return;
  graphicStore.setState({ still: null });
  if (!still.url) return;
  patchRenderOptions({ stand: undefined });
  setTimeout(() => URL.revokeObjectURL(still.url!), 2000);
}
function sketchSoon(delayMs: number): void { clearTimeout(sketchTimer); sketchTimer = setTimeout(() => void sketch(), delayMs); }
/** 用改过的参数画出播放头所在的一帧，盖在预览上。只画最近的那一项改动 */
async function sketch(): Promise<void> {
  const edit = pendingEdits().filter((e) => e.stage === 'settling').sort((a, b) => b.order - a.order)[0], timeMs = playbackStore.getState().timeMs, { sequenceId, monitor } = editorStore.getState();
  const clip = edit?.clipIds.map((id) => findClip(editor.draft, id)).find((f) => f?.sequenceId === sequenceId && covers(f.clip, timeMs))?.clip as VideoClip | undefined, asset = clip && editor.draft.assets[clip.assetId], g = asset?.graphic;
  if (!edit || !clip || !g || monitor.kind !== 'timeline' || playbackStore.getState().playing || get().status === null) return;
  sketching?.abort();
  const { key } = edit, abort = sketching = new AbortController(), next = edited(g, edit), before = get().still, still: GraphicStill = { key, clipId: clip.id, timeMs, url: before?.key === key && before.timeMs === timeMs ? before.url : null };
  graphicStore.setState({ still });
  if (before?.url && !still.url) { patchRenderOptions({ stand: undefined }); URL.revokeObjectURL(before.url); }
  try {
    const at = Math.min(next.durationMs - 1, Math.max(0, Math.round(clip.freezeMs ?? clipToSourceTime(clip, timeMs - clip.startMs))));
    const { images } = await renderStills(next, [at], { signal: abort.signal, trust: edit.trust });
    if (abort.signal.aborted) return;
    const url = URL.createObjectURL(await (await fetch(`data:image/png;base64,${images[0]!}`)).blob());
    if (abort.signal.aborted) { URL.revokeObjectURL(url); return; }
    graphicStore.setState({ still: { ...still, url } });
    patchRenderOptions({ stand: { clipId: clip.id, timeMs, asset: { ...asset!, id: `${asset!.id}_still`, type: 'image', source: { kind: 'url', url }, mimeType: 'image/png' } } });
    if (still.url) setTimeout(() => URL.revokeObjectURL(still.url!), 2000);
  } catch (e) {
    if (abort.signal.aborted) return;
    clearStill();
    // 一帧都画不出来，整段也画不出来，不必再等
    if (get().edits[key]?.stage === 'settling') { stop(key); fail(key, e); }
  }
}

// ---------- 更新整段 ----------

function fail(key: string, e: unknown): void {
  const error = e instanceof GraphicError ? e : new GraphicError('failed', e instanceof Error ? e.message : String(e));
  if (!(e instanceof GraphicError)) console.warn('更新动效', e);
  patch(key, { stage: error.kind === 'untrusted' ? 'blocked' : 'failed', error });
  if (error.kind === 'untrusted') { askTrust?.(key); return; }
  if (error.kind !== 'failed') void refreshStatus();
  // 正看着面板时那里已有说明
  if (!watching(get().edits[key]?.clipIds ?? [])) toast.error(`动效没有更新：${error.message}`);
}
/** 用户正选着这段动效 */
const watching = (clipIds: readonly string[]): boolean => { const { selectedClipIds } = editorStore.getState(); return selectedClipIds.length > 0 && selectedClipIds.every((id) => clipIds.includes(id)); };
let updatedTimer: ReturnType<typeof setTimeout> | undefined;
function announce(clipIds: string[]): void {
  if (!watching(clipIds)) { toast.success('动效画面已更新'); return; }
  graphicStore.setState({ updated: clipIds });
  clearTimeout(updatedTimer);
  updatedTimer = setTimeout(() => graphicStore.setState({ updated: [] }), 12_000);
}

/** 渲染很占电脑，一次只做一段 */
function pump(): void {
  if (active) return;
  const edit = pendingEdits().find((e) => e.stage === 'queued'), g = edit && editor.draft.assets[edit.assetId]?.graphic;
  if (!edit || !g) return;
  const { key } = edit, abort = new AbortController(), mine = { key, abort }, current = () => active === mine && !abort.signal.aborted && get().edits[key]?.stage === 'rendering';
  let drawing: { at: number; ratio: number } | null = null, clipIds: string[] = [];
  active = mine;
  patch(key, { stage: 'rendering', detail: '准备', ratio: 0, etaMs: null });
  runJob(edit.label, async (job) => {
    const { file, graphic } = await renderGraphic(edited(g, edit), { signal: job.signal, trust: edit.trust, onProgress: ({ detail, ratio, drawn }) => {
      job.update(detail, ratio);
      if (!current()) return;
      if (drawn !== undefined) drawing ??= { at: performance.now(), ratio: drawn };
      const spent = drawing ? performance.now() - drawing.at : 0, done = drawing && drawn !== undefined ? drawn - drawing.ratio : 0;
      patch(key, { detail, ratio, etaMs: drawn !== undefined && spent > 1500 && done > 0.05 ? (spent * (1 - drawn)) / done : null });
    } });
    await updateGraphic({
      file, graphic, clipIds: edit.clipIds, label: edit.label, ...(edit.whole ? { whole: true } : {}), ...(edit.startMs === undefined ? {} : { startMs: edit.startMs }),
      stillWanted: () => { job.signal.throwIfAborted(); const now = get().edits[key]; clipIds = now ? holders(editor.draft, now) : []; return clipIds; },
    });
    // 写入草稿时这项改动已经了结，后面的步骤不会再走到
    if (clipIds.length) announce(clipIds);
  }, { signal: abort.signal, silent: true }).then(
    () => { if (current()) discardEdit(key); },
    (e: unknown) => {
      // 被新的改动取代时，那边会重新排队；在顶栏取消则放弃改动
      if (abort.signal.aborted) return;
      if (isAbort(e)) discardEdit(key); else fail(key, e);
    },
  ).finally(() => { if (active === mine) active = null; pump(); });
}
let askTrust: ((key: string) => void) | null = null;

// ---------- 撤销 ----------

/** 撤回的改动，供恢复。草稿变化或有新的改动后作废 */
let undone: GraphicEdit[] = [];
/** 撤销先放弃还没生效的改动：它们不在撤销记录里，越过它们会撤掉更早的、不相干的操作 */
const latestEdit = (): GraphicEdit | undefined => pendingEdits().filter((e) => working(e) || watching(e.clipIds)).sort((a, b) => b.order - a.order)[0];
function undoEdit(): void {
  const e = latestEdit();
  if (!e) return;
  const before = e.steps.at(-1), kept = [...undone, e];
  if (before) begin({ ...e, durationMs: undefined, whole: undefined, startMs: undefined, ...before, steps: e.steps.slice(0, -1), stage: 'settling', detail: '', ratio: 0, etaMs: null, error: null } as GraphicEdit, SETTLE_MS); else discardEdit(e.key);
  undone = kept;
  offerHistory();
}
function redoEdit(): void {
  const e = undone.at(-1);
  if (!e) return;
  const rest = undone.slice(0, -1);
  if (holders(editor.draft, e).length) begin({ ...e, stage: 'settling', detail: '', ratio: 0, etaMs: null, error: null }, SETTLE_MS);
  undone = rest;
  offerHistory();
}
function offerHistory(): void {
  const e = latestEdit(), back = undone.at(-1), { held } = editorStore.getState();
  if (held.undo?.label === e?.label && held.redo?.label === back?.label) return;
  editorStore.setState({ held: { ...(e ? { undo: { label: e.label, run: undoEdit } } : {}), ...(back ? { redo: { label: back.label, run: redoEdit } } : {}) } });
}

// ---------- 跟随草稿变化 ----------

const videosOf = (draft: Draft): { clip: VideoClip; place: string }[] => [ROOT, ...Object.keys(draft.compounds)].flatMap((id) => getSequence(draft, id)!.tracks.flatMap((t) => t.clips.flatMap((c) => (c.type === 'video' ? [{ clip: c, place: t.id }] : []))));
/** 改动还没生效时，片段又被分割或复制：新出来的那份跟着一起更新，否则两截内容对不上 */
function adopt(before: Draft, after: Draft): void {
  for (const e of pendingEdits()) {
    const old = videosOf(before).filter((x) => x.clip.assetId === e.assetId), known = new Set(old.map((x) => x.clip.id));
    const more = videosOf(after).filter(({ clip: c, place }) => {
      if (c.assetId !== e.assetId || known.has(c.id)) return false;
      // 分割出来的落在原片段的范围里；复制出来的取用同一段画面
      const split = old.filter((x) => x.place === place && c.startMs > x.clip.startMs && c.startMs < clipEnd(x.clip)), from = split.length ? split : old.filter((x) => same(x.clip.source, c.source));
      return from.length > 0 && from.every((x) => e.clipIds.includes(x.clip.id));
    });
    if (more.length) patch(e.key, { clipIds: [...e.clipIds, ...more.map((x) => x.clip.id)] });
  }
}
/** 片段被删除、撤销或换成别的版本后，改动失去依据；换草稿时全部放弃 */
export function installGraphicEdits(ask: (key: string) => void): void {
  askTrust = ask;
  // 改动还没画出来就关掉页面会丢失
  window.addEventListener('beforeunload', (e) => { if (pendingEdits().some(working)) e.preventDefault(); });
  graphicStore.subscribe((s, old) => { if (s.edits !== old.edits) offerHistory(); });
  // 停手等待期间移动播放头：还在看别处的样子，先不急着更新整段
  playbackStore.subscribe((s, old) => {
    if (s.timeMs === old.timeMs || s.playing) return;
    const waiting = [...timers.keys()].filter((key) => get().edits[key]?.stage === 'settling');
    waiting.forEach((key) => settleLater(key));
    if (waiting.length) sketchSoon(STILL_MS);
  });
  let { projectId } = editorStore.getState();
  editorStore.subscribe((s, before) => {
    if (s.selectedClipIds !== before.selectedClipIds) offerHistory();
    if (s.committed === before.committed && s.projectId === projectId) return;
    const moved = s.projectId !== projectId;
    projectId = s.projectId;
    undone = [];
    if (!moved) adopt(before.committed, s.committed);
    for (const e of pendingEdits()) {
      if (!moved && holders(s.committed, e).length) continue;
      // 被 Agent 换成了新版，或撤销到了别的版本：说一声，免得用户以为改动丢了
      const now = moved ? undefined : findClip(s.committed, e.clipIds[0]!)?.clip, g = now && graphicOf(s.committed, now);
      if (g && Object.entries(e.props).some(([k, v]) => !same(g.props[k], v))) toast.info('这段动效刚换成了别的版本，没生效的改动已放弃');
      discardEdit(e.key);
    }
    offerHistory();
  });
}
