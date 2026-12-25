import { create } from 'zustand';
import { uiStore } from '@/store';

export type AiTab = 'chat' | 'tools' | 'live' | 'arena';
export const panelStore = create<{ tab: AiTab; focusAt: number; /** 正在做文稿剪辑的片段 */ speechClip: string | null }>(() => ({ tab: 'chat', focusAt: 0, speechClip: null }));
export const PANEL_ID = 'ai';
export function openPanel(tab?: AiTab): void { uiStore.getState().set({ sidePanel: PANEL_ID }); panelStore.setState((s) => ({ tab: tab ?? s.tab, focusAt: s.focusAt + 1 })); }
export function togglePanel(): void { if (uiStore.getState().sidePanel === PANEL_ID) uiStore.getState().set({ sidePanel: null }); else openPanel(); }
