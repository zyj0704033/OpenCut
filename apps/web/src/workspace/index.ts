import { Clapperboard, Play } from 'lucide-react';
import { hasAudioProps, isVisualClip } from '@opencut/core';
import type { AppRegistry } from '@/contracts';
import { services } from '@/app/services.ts';
import { playbackStore } from '@/store';
import { Home } from './home.tsx';
import { AudioTab, Inspector, SpeedTab, VisualTab } from './inspector.tsx';
import { MediaPanel } from './media-panel.tsx';
import { Player } from './player.tsx';
import { TopBar } from './top-bar.tsx';

const player = () => services().media.player;

export function register(app: AppRegistry): void {
  app.region('home', Home); app.region('topBar', TopBar); app.region('player', Player); app.region('inspector', Inspector);
  app.panel({ id: 'media', title: '媒体', icon: Clapperboard, order: 10, component: MediaPanel });
  app.inspectorTab({ id: 'visual', title: '画面', order: 10, appliesTo: (c) => c.every(isVisualClip), component: VisualTab });
  app.inspectorTab({ id: 'audio', title: '音频', order: 20, appliesTo: (c) => c.every(hasAudioProps), component: AudioTab });
  app.inspectorTab({ id: 'speed', title: '变速', order: 30, appliesTo: (c) => c.every(hasAudioProps), component: SpeedTab });
  app.actions([
    { id: 'player.toggle', title: '播放/暂停', icon: Play, keys: ['Space'], group: '播放', order: 1, run: () => player().toggle() },
    { id: 'player.previousFrame', title: '上一帧', keys: ['ArrowLeft'], group: '播放', order: 2, run: () => player().step(-1) },
    { id: 'player.nextFrame', title: '下一帧', keys: ['ArrowRight'], group: '播放', order: 3, run: () => player().step(1) },
    { id: 'player.start', title: '跳到开头', keys: ['Home'], group: '播放', order: 4, run: () => { void player().seek(0); } },
    { id: 'player.end', title: '跳到结尾', keys: ['End'], group: '播放', order: 5, run: () => { void player().seek(playbackStore.getState().durationMs); } },
  ]);
}
