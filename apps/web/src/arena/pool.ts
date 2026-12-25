import type { Automation } from '@/app/automation.ts';
import { create } from 'zustand';

/**
 * 正在比赛的草稿各有一个 iframe，由这里持有，不随界面切换而消失：
 * 界面需要显示时把它挪进页面，不显示时停在屏幕外，Agent 的操作不受影响。
 */
export type FrameWindow = Window & { opencut: Automation };
export const poolStore = create<{ frames: Readonly<Record<string, HTMLIFrameElement>> }>(() => ({ frames: {} }));
export const arenaBusy = (): boolean => Object.keys(poolStore.getState().frames).length > 0;

const READY_MS = 60_000;
const frameUrl = (draftId: string, mode: 'live' | 'view'): string => `${location.pathname}?embed=${mode}#/p/${draftId}`;
export function createFrame(draftId: string, mode: 'live' | 'view'): HTMLIFrameElement {
  const el = document.createElement('iframe');
  el.src = frameUrl(draftId, mode); el.tabIndex = -1;
  el.style.cssText = 'display:block;width:100%;height:100%;border:0';
  return el;
}
/** 等 iframe 打开草稿；正在比赛的还要连上本机服务。以事件而非轮询判断：后台标签页的计时器会被浏览器放慢 */
export function frameReady(el: HTMLIFrameElement, draftId: string, connected: boolean): Promise<FrameWindow> {
  return new Promise((resolve, reject) => {
    const stops: (() => void)[] = [], end = (run: () => void) => { stops.forEach((s) => s()); run(); };
    const timer = setTimeout(() => end(() => reject(new Error(connected ? '没有连上本机服务' : '草稿没有打开'))), READY_MS);
    const load = () => {
      const w = el.contentWindow as FrameWindow | null;
      if (!w?.opencut) { end(() => reject(new Error('页面没有打开'))); return; }
      const { app, editor, live } = w.opencut.stores, check = () => {
        if (app.getState().view === 'home') end(() => reject(new Error('草稿没有打开')));
        else if (app.getState().view === 'editor' && editor.getState().projectId === draftId && (!connected || live.getState().info)) end(() => resolve(w));
      };
      stops.push(app.subscribe(check), live.subscribe(check));
      check();
    };
    stops.push(() => clearTimeout(timer), () => el.removeEventListener('load', load));
    if ((el.contentWindow as FrameWindow | null)?.opencut) load(); else el.addEventListener('load', load);
  });
}

/** 停放处在屏幕外，保持正常尺寸，画面照常渲染 */
let parking: HTMLElement | null = null;
function park(): HTMLElement {
  if (!parking) { parking = document.createElement('div'); parking.inert = true; parking.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;overflow:hidden'; document.body.append(parking); }
  return parking;
}
/** 能不能挪动而不重新加载。旧版 Chrome 不能：重新加载期间 Agent 的操作会失败，所以比赛中的一直停在屏幕外 */
export const movable = typeof Element !== 'undefined' && 'moveBefore' in Element.prototype;
const move = (el: HTMLElement, to: HTMLElement): void => { if (movable && el.isConnected && to.isConnected) (to as HTMLElement & { moveBefore(node: Node, before: Node | null): void }).moveBefore(el, null); else to.append(el); };
export function placeFrame(el: HTMLIFrameElement, host: HTMLElement): () => void {
  move(el, host);
  return () => { if (el.parentElement === host) move(el, park()); };
}
export async function openFrame(draftId: string): Promise<FrameWindow> {
  const el = createFrame(draftId, 'live');
  park().append(el);
  poolStore.setState((s) => ({ frames: { ...s.frames, [draftId]: el } }));
  const w = await frameReady(el, draftId, true);
  w.opencut.stores.playback.setState({ muted: true });
  return w;
}
export function closeFrame(draftId: string): void {
  const { [draftId]: el, ...frames } = poolStore.getState().frames;
  if (!el) return;
  poolStore.setState({ frames });
  el.remove();
}
