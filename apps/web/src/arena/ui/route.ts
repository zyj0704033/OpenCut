import { appStore } from '@/app/app-store.ts';
import { openArena } from '@/app/projects.ts';

/** 地址即状态，刷新和前进后退都能回到原处 */
export type Route =
  /** case 为打开时直接选中的题目 */
  | { page: 'new'; case: string | null }
  | { page: 'board' }
  /** 一轮对比；round 为空时取最近一轮 */
  | { page: 'round'; round: string | null; case: string | null; attempt: number }
  /** 从成绩单挑出来回看的一到两份成绩 */
  | { page: 'view'; trials: string[] };

export function parseRoute(path: string): Route {
  const [page, ...rest] = path.split('/').filter(Boolean);
  if (page === 'board') return { page };
  if (page === 'round') return { page, round: rest[0] ?? null, case: rest[1] ?? null, attempt: Math.max(1, Number(rest[2]) || 1) };
  if (page === 'view' && rest.length) return { page, trials: rest.slice(0, 2) };
  return { page: 'new', case: rest[0] ?? null };
}
export const go = (...path: (string | number)[]): void => { void openArena(path.join('/')); };
export const useRoute = (): Route => parseRoute(appStore((s) => s.arenaPath));
