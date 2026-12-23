import { create } from 'zustand';

/** 面板试听：全局同时只响一个，与时间线播放互不影响 */
export const previewStore = create<{ url: string | null; ratio: number }>(() => ({ url: null, ratio: 0 }));
let element: HTMLAudioElement | null = null;
export function stopPreview(): void { element?.pause(); element = null; previewStore.setState({ url: null, ratio: 0 }); }
export function togglePreview(url: string, onError: () => void, fromRatio?: number): void {
  if (previewStore.getState().url === url && element) {
    if (fromRatio === undefined) { stopPreview(); return; }
    if (Number.isFinite(element.duration)) element.currentTime = element.duration * fromRatio;
    return;
  }
  stopPreview();
  const audio = new Audio(url);
  element = audio;
  audio.ontimeupdate = () => { if (element === audio) previewStore.setState({ ratio: audio.duration ? audio.currentTime / audio.duration : 0 }); };
  audio.onended = () => { if (element === audio) stopPreview(); };
  if (fromRatio) audio.onloadedmetadata = () => { audio.currentTime = audio.duration * fromRatio; };
  previewStore.setState({ url, ratio: fromRatio ?? 0 });
  audio.play().catch((error: unknown) => { if (element !== audio) return; stopPreview(); if (!(error instanceof DOMException && error.name === 'AbortError')) onError(); });
}
