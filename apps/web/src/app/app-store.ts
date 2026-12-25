import { create } from 'zustand';

export interface AppState {
  view: 'home' | 'editor' | 'arena' | 'loading';
  /** 评测页内的位置，即地址 #/arena/ 之后的部分 */
  arenaPath: string;
  /** 精简布局里只看画面 */
  pictureOnly: boolean;
}
export const appStore = create<AppState>(() => ({ view: 'loading', arenaPath: '', pictureOnly: false }));
