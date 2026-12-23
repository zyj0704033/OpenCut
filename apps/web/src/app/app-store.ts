import { create } from 'zustand';

export interface AppState { view: 'home' | 'editor' | 'loading' }
export const appStore = create<AppState>(() => ({ view: 'loading' }));
