import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** 界面偏好与布局，保存在 localStorage，不进草稿 */
export interface UiState {
  leftPanel: string;
  inspectorTab: string | null;
  sidePanel: string | null;
  /** 面板尺寸，null 为随窗口大小自动决定；用户拖过分隔条后才记数值 */
  leftWidth: number | null;
  rightWidth: number | null;
  timelineHeight: number | null;
  /** 时间线缩放：每秒像素 */
  pxPerSecond: number;
  snapping: boolean;
  /** 改一条字幕的样式或位置时，同步到同一批字幕 */
  captionSync: boolean;
  /** 收藏与最近使用的资源 ID */
  favorites: string[];
  recents: string[];
  set(patch: Partial<Omit<UiState, 'set'>>): void;
}
export const uiStore = create<UiState>()(persist((set) => ({
  leftPanel: 'media', inspectorTab: null, sidePanel: null, leftWidth: null, rightWidth: null, timelineHeight: null,
  pxPerSecond: 60, snapping: true, captionSync: true, favorites: [], recents: [],
  set: (patch) => set(patch),
}), {
  name: 'opencut-ui', version: 2,
  // 第 1 版总会写入尺寸：等于旧默认值的视为没有调过
  migrate: (old, version) => { const s = old as UiState; return version < 2 ? { ...s, leftWidth: s.leftWidth === 400 ? null : s.leftWidth, rightWidth: s.rightWidth === 340 ? null : s.rightWidth, timelineHeight: s.timelineHeight === 330 ? null : s.timelineHeight } : s; },
}));
export const useUi = uiStore;

export function toggleFavorite(id: string): void {
  const { favorites, set } = uiStore.getState();
  set({ favorites: favorites.includes(id) ? favorites.filter((x) => x !== id) : [id, ...favorites] });
}
export function markRecent(id: string): void {
  const { recents, set } = uiStore.getState();
  set({ recents: [id, ...recents.filter((x) => x !== id)].slice(0, 60) });
}
