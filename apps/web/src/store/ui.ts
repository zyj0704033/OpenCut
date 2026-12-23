import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** 界面偏好与布局，保存在 localStorage，不进草稿 */
export interface UiState {
  leftPanel: string;
  inspectorTab: string | null;
  sidePanel: string | null;
  leftWidth: number;
  rightWidth: number;
  timelineHeight: number;
  /** 时间线缩放：每秒像素 */
  pxPerSecond: number;
  snapping: boolean;
  /** 收藏与最近使用的资源 ID */
  favorites: string[];
  recents: string[];
  set(patch: Partial<Omit<UiState, 'set'>>): void;
}
export const uiStore = create<UiState>()(persist((set) => ({
  leftPanel: 'media', inspectorTab: null, sidePanel: null, leftWidth: 400, rightWidth: 340, timelineHeight: 330,
  pxPerSecond: 60, snapping: true, favorites: [], recents: [],
  set: (patch) => set(patch),
}), { name: 'opencut-ui', version: 1 }));
export const useUi = uiStore;

export function toggleFavorite(id: string): void {
  const { favorites, set } = uiStore.getState();
  set({ favorites: favorites.includes(id) ? favorites.filter((x) => x !== id) : [id, ...favorites] });
}
export function markRecent(id: string): void {
  const { recents, set } = uiStore.getState();
  set({ recents: [id, ...recents.filter((x) => x !== id)].slice(0, 60) });
}
