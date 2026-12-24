import { setMonitor } from '@/store';
import { services } from './services.ts';

/** 定位到时间线某一刻；正在监看素材时先回到时间线 */
export function seekTimeline(timeMs: number): Promise<void> {
  setMonitor({ kind: 'timeline' });
  return services().media.player.seek(timeMs);
}
