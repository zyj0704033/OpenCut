import { findClip, graphicOf, type Clip, type Draft, type Graphic, type GraphicChange, type GraphicParam } from '@opencut/core';
import { create } from 'zustand';
import { isAbort, runJob } from '@/ai/jobs.ts';
import { editor, editorStore } from '@/store';
import { toast } from '@/ui/toast.tsx';
import { updateGraphic } from './place.ts';
import { GraphicError, graphicStatus, renderGraphic, type GraphicStatus } from './service.ts';

/** 停手这么久后开始更新画面 */
export const SETTLE_MS = 1200;
export interface GraphicEdit extends GraphicChange {
  key: string; clipIds: string[];
  /** 改动所依据的那一版 */
  assetId: string; params: GraphicParam[]; label: string;
  /** settling 等用户停手；queued 等前一段渲染完；failed 出错，等用户决定；blocked 代码未经同意 */
  stage: 'settling' | 'queued' | 'rendering' | 'failed' | 'blocked';
  detail: string; ratio: number; error: GraphicError | null; trust: boolean;
}
interface State { edits: Record<string, GraphicEdit>; /** undefined 还没查过；null 没有本机服务 */ status: GraphicStatus | null | undefined }
/** 还没有体现在画面上的参数改动。画面更新后才写入草稿，因此撤销、保存的总是参数与画面一致的版本 */
export const graphicStore = create<State>(() => ({ edits: {}, status: undefined }));
const get = graphicStore.getState;
export const editKey = (clips: readonly Pick<Clip, 'id'>[]): string => clips.map((c) => c.id).sort().join();
const patch = (key: string, change: Partial<GraphicEdit>): void => graphicStore.setState((s) => (s.edits[key] ? { edits: { ...s.edits, [key]: { ...s.edits[key], ...change } } } : s));

export async function refreshStatus(): Promise<void> { const status = await graphicStatus(); graphicStore.setState({ status }); }

const timers = new Map<string, ReturnType<typeof setTimeout>>();
let active: { key: string; abort: AbortController } | null = null;
const stop = (key: string): void => { clearTimeout(timers.get(key)); timers.delete(key); if (active?.key === key) active.abort.abort(); };

/** 放弃改动，参数回到与画面一致的值 */
export function discardEdit(key: string): void {
  stop(key);
  graphicStore.setState((s) => { const { [key]: _, ...edits } = s.edits; return { edits }; });
}
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
/** 记下参数改动，停手后自动更新画面。clips 须共用同一份动效 */
export function changeGraphic(clips: readonly Clip[], change: GraphicChange & { params?: GraphicParam[] }, { label = '修改动效', now = false, hold = false }: { label?: string; now?: boolean; /** 只记下，还不开始计时，用于输入法选字途中 */ hold?: boolean } = {}): void {
  const g = graphicOf(editor.draft, clips[0]!), key = editKey(clips);
  if (!g) return;
  stop(key);
  const old = get().edits[key], props = Object.fromEntries(Object.entries({ ...old?.props, ...change.props }).filter(([k, v]) => !same(v, g.props[k])));
  const pick = <K extends 'durationMs' | 'whole' | 'startMs'>(k: K) => { const v = change[k] ?? old?.[k]; return v === undefined ? {} : { [k]: v }; };
  const edit: GraphicEdit = {
    key, clipIds: clips.map((c) => c.id), assetId: (clips[0] as Extract<Clip, { type: 'video' }>).assetId, props, params: change.params ?? old?.params ?? g.params, label,
    ...pick('durationMs'), ...pick('whole'), ...pick('startMs'), stage: 'settling', detail: '', ratio: 0, error: null, trust: old?.trust ?? false,
  };
  if (edit.durationMs === g.durationMs && !edit.whole) delete edit.durationMs;
  // 改回了原来的值，不必重做
  if (!Object.keys(props).length && edit.durationMs === undefined && !edit.whole && same(edit.params, g.params)) { discardEdit(key); return; }
  graphicStore.setState((s) => ({ edits: { ...s.edits, [key]: edit } }));
  if (!hold) timers.set(key, setTimeout(() => { timers.delete(key); enqueue(key); }, now ? 0 : SETTLE_MS));
}
function enqueue(key: string): void { patch(key, { stage: 'queued', error: null }); pump(); }
/** 出错后重试；trust 为用户同意运行来自别处的代码 */
export function retryEdit(key: string, trust = false): void { stop(key); if (trust) patch(key, { trust }); enqueue(key); }

/** 改动所在的片段仍在用那一版画面 */
const holders = (draft: Draft, e: GraphicEdit): string[] => e.clipIds.filter((id) => { const c = findClip(draft, id)?.clip; return c?.type === 'video' && c.assetId === e.assetId; });
/** 把改动代入动效的当前内容 */
export const edited = (g: Graphic, e: Pick<GraphicEdit, 'props' | 'params' | 'durationMs'> | undefined): Graphic => (e ? { ...g, props: { ...g.props, ...e.props }, params: e.params, ...(e.durationMs === undefined ? {} : { durationMs: e.durationMs }) } : g);

/** 渲染很占电脑，一次只做一段 */
function pump(): void {
  if (active) return;
  const edit = Object.values(get().edits).find((e) => e.stage === 'queued'), g = edit && editor.draft.assets[edit.assetId]?.graphic;
  if (!edit || !g) return;
  const { key } = edit, abort = new AbortController(), mine = { key, abort }, current = () => active === mine && !abort.signal.aborted && get().edits[key]?.stage === 'rendering';
  active = mine;
  patch(key, { stage: 'rendering', detail: '准备', ratio: 0 });
  runJob(edit.label, async (job) => {
    const { file, graphic } = await renderGraphic(edited(g, edit), { signal: job.signal, trust: edit.trust, onProgress: ({ detail, ratio }) => { job.update(detail, ratio); if (current()) patch(key, { detail, ratio }); } });
    await updateGraphic({
      file, graphic, clipIds: edit.clipIds, label: edit.label, ...(edit.whole ? { whole: true } : {}), ...(edit.startMs === undefined ? {} : { startMs: edit.startMs }),
      stillWanted: () => { job.signal.throwIfAborted(); return holders(editor.draft, edit); },
    });
  }, { signal: abort.signal, silent: true }).then(
    () => { if (current()) discardEdit(key); },
    (e: unknown) => {
      // 被新的改动取代时，那边会重新排队；在顶栏取消则放弃改动
      if (abort.signal.aborted) return;
      if (isAbort(e)) { discardEdit(key); return; }
      const error = e instanceof GraphicError ? e : new GraphicError('failed', e instanceof Error ? e.message : String(e));
      if (!(e instanceof GraphicError)) console.warn('更新动效', e);
      patch(key, { stage: error.kind === 'untrusted' ? 'blocked' : 'failed', error });
      if (error.kind === 'untrusted') askTrust?.(key);
      else {
        if (error.kind !== 'failed') void refreshStatus();
        // 正看着面板时那里已有说明
        if (editKey(editorStore.getState().selectedClipIds.map((id) => ({ id }))) !== key) toast.error(`动效没有更新：${error.message}`);
      }
    },
  ).finally(() => { if (active === mine) active = null; pump(); });
}
let askTrust: ((key: string) => void) | null = null;

/** 片段被删除、撤销或换成别的版本后，改动失去依据；换草稿时全部放弃 */
export function installGraphicEdits(ask: (key: string) => void): void {
  askTrust = ask;
  // 改动还没画出来就关掉页面会丢失
  window.addEventListener('beforeunload', (e) => { if (Object.values(get().edits).some((x) => x.stage !== 'failed' && x.stage !== 'blocked')) e.preventDefault(); });
  let { projectId } = editorStore.getState();
  editorStore.subscribe((s, before) => {
    if (s.committed === before.committed && s.projectId === projectId) return;
    const moved = s.projectId !== projectId;
    projectId = s.projectId;
    for (const e of Object.values(get().edits)) {
      if (!moved && holders(s.committed, e).length) continue;
      // 被 Agent 换成了新版，或撤销到了别的版本：说一声，免得用户以为改动丢了
      const now = moved ? undefined : findClip(s.committed, e.clipIds[0]!)?.clip, g = now && graphicOf(s.committed, now);
      if (g && Object.entries(e.props).some(([k, v]) => !same(g.props[k], v))) toast.info('这段动效刚换成了别的版本，没生效的改动已放弃');
      discardEdit(e.key);
    }
  });
}
