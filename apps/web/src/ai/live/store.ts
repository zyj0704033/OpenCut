import { create } from 'zustand';
import { embed } from '@/app/embed.ts';
import type { LiveInfo } from '../../../../../packages/cli/src/live/protocol.ts';

/** 本地智能体的一次操作，显示给用户看 */
export interface Activity { id: number; agent: string; title: string; state: 'running' | 'ok' | 'error'; note: string; atMs: number; /** 对应的历史步骤，据此撤销 */ historyId: number | null }
interface LiveState {
  /** 已连上本机服务；null 为这个网址没有提供 */
  info: LiveInfo | null;
  enabled: boolean;
  items: Activity[];
  /** 最近操作过的智能体 */
  agent: string | null;
}
const KEY = 'opencut-live-paused';
export const liveStore = create<LiveState>(() => ({ info: null, enabled: embed !== null || localStorage.getItem(KEY) !== '1', items: [], agent: null }));
export function setLiveEnabled(enabled: boolean): void { if (enabled) localStorage.removeItem(KEY); else localStorage.setItem(KEY, '1'); liveStore.setState({ enabled }); }

let nextId = 1;
export function beginActivity(agent: string, title: string): number { const id = nextId++; liveStore.setState((s) => ({ agent, items: [...s.items.slice(-59), { id, agent, title, state: 'running', note: '', atMs: Date.now(), historyId: null }] })); return id; }
export const dropActivity = (id: number): void => liveStore.setState((s) => ({ items: s.items.filter((i) => i.id !== id) }));
export const patchActivity = (id: number, change: Partial<Activity>): void => liveStore.setState((s) => ({ items: s.items.map((i) => (i.id === id ? { ...i, ...change } : i)) }));

const NAMES: [RegExp, string][] = [[/claude/i, 'Claude Code'], [/codex/i, 'Codex'], [/cursor/i, 'Cursor'], [/gemini/i, 'Gemini CLI'], [/^(cli|agent)$/, '本地 Agent']];
export const agentName = (id: string): string => NAMES.find(([re]) => re.test(id))?.[1] ?? id.slice(0, 24);
