import { AlignHorizontalSpaceAround, Magnet, Scissors, ZoomIn, ZoomOut } from 'lucide-react';
import { clipEnd } from '@opencut/core';
import type { AppRegistry } from '@/contracts';
import { currentSequence, dispatch, editorStore, playbackStore, uiStore } from '@/store';
import { Timeline } from './timeline.tsx';

const under = () => { const { timeMs } = playbackStore.getState(); return currentSequence().tracks.flatMap((t) => (t.locked ? [] : t.clips)).filter((c) => c.startMs < timeMs && clipEnd(c) > timeMs); };
const zoom = (factor: number) => { const { pxPerSecond, set } = uiStore.getState(); set({ pxPerSecond: Math.min(2000, Math.max(0.5, pxPerSecond * factor)) }); };

export function register(app: AppRegistry): void {
  app.region('timeline', Timeline);
  app.actions([
    { id: 'timeline.split', title: '分割', icon: Scissors, keys: ['Mod+B'], group: '时间线', order: 1, placements: ['timelineToolbar', 'clipMenu'], enabled: () => under().length > 0,
      run: () => {
        const { timeMs } = playbackStore.getState(), { selectedClipIds, sequenceId } = editorStore.getState(), here = under().map((c) => c.id), chosen = here.filter((id) => selectedClipIds.includes(id));
        const main = currentSequence().tracks.find((t) => t.main)!.clips.map((c) => c.id).filter((id) => here.includes(id));
        dispatch('split_clips', { clipIds: chosen.length ? chosen : main.length ? main : here, atMs: timeMs, sequenceId });
      } },
    { id: 'timeline.magnet', title: '主轨磁吸', icon: Magnet, keys: ['P'], group: '时间线设置', order: 1, placements: ['timelineToolbar'], checked: () => editorStore.getState().draft.settings.mainMagnetic, run: () => { dispatch('set_settings', { mainMagnetic: !editorStore.getState().draft.settings.mainMagnetic }); } },
    { id: 'timeline.snap', title: '自动吸附', icon: AlignHorizontalSpaceAround, keys: ['N'], group: '时间线设置', order: 2, placements: ['timelineToolbar'], checked: () => uiStore.getState().snapping, run: () => uiStore.getState().set({ snapping: !uiStore.getState().snapping }) },
    { id: 'timeline.zoomOut', title: '缩小时间线', icon: ZoomOut, keys: ['Mod+Minus'], group: '缩放', order: 1, placements: ['timelineToolbar'], run: () => zoom(1 / 1.4) },
    { id: 'timeline.zoomIn', title: '放大时间线', icon: ZoomIn, keys: ['Mod+Equal'], group: '缩放', order: 2, placements: ['timelineToolbar'], run: () => zoom(1.4) },
  ]);
}
