import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** 新对比页上的选择。记在本机：Agent 改过之后回来，直接点开始就是同一套题 */
export interface Setup { caseIds: string[]; contenderIds: string[]; attempts: number; mode: 'auto' | 'manual' }
export const setupStore = create<Setup>()(persist((): Setup => ({ caseIds: [], contenderIds: [], attempts: 1, mode: 'auto' }), { name: 'opencut-arena-setup', version: 1 }));
export const toggled = (list: readonly string[], id: string): string[] => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
export const selectCase = (id: string): void => { setupStore.setState((s) => ({ caseIds: s.caseIds.includes(id) ? s.caseIds : [...s.caseIds, id] })); };
