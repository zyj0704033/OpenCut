import { AudioLines } from 'lucide-react';
import type { AppRegistry, MatteProvider } from '@/contracts';
import { removeSilence } from './silence.ts';
import { selectedClips } from '@/store';

/** 抠像模型接入前不提供遮罩，渲染器按无抠像处理 */
export const createMatteProvider = (): MatteProvider => ({ getMatte: async () => null, peekMatte: () => null });

export function register(app: AppRegistry): void {
  app.actions([{
    id: 'ai.removeSilence', title: '智能去静音', icon: AudioLines, group: '智能', order: 1, placements: ['clipMenu', 'timelineToolbar'],
    enabled: () => { const [c] = selectedClips(); return c?.type === 'video' || c?.type === 'audio'; }, run: removeSilence,
  }]);
}
