import type { AppRegistry } from '@/contracts';
import { timelineActions } from './actions.ts';
import { Timeline } from './timeline.tsx';

export function register(app: AppRegistry): void {
  app.region('timeline', Timeline);
  app.actions(timelineActions);
}
