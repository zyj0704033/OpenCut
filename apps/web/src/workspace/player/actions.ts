import { call, clipBox, clipEnd, formatTimecode, isPictureClip, isVisualClip, type Clip, type VisualClip } from '@opencut/core';
import { Camera, ChevronsLeft, ChevronsRight, Crosshair, FlipHorizontal2, Gauge, Grid3x3, Maximize, Play, Repeat, RotateCcwSquare, SquareDashed, StepBack, StepForward } from 'lucide-react';
import { captureFrame } from '@/app/capture.ts';
import { services } from '@/app/services.ts';
import type { ActionDef } from '@/contracts';
import { dispatchAll, editorStore, playbackStore, selectedClips } from '@/store';
import { toast } from '@/ui';
import { downloadBlob } from '../lib/download.ts';
import { coverFactor } from '../lib/gesture.ts';
import { shownClip, transformCall, transformCalls } from '../lib/place.ts';
import { canFollow, startTargeting } from '../lib/targets.ts';
import { prefsStore, sessionStore } from '../state.ts';
import { markIn, markOut, watchedAsset } from './asset-range.ts';
import { contentSize } from './canvas-items.ts';
import { shuttleBackward, shuttleForward, shuttleStop, stopShuttle } from './shuttle.ts';

const player = () => services().media.player;
const visualSelection = (): VisualClip[] => selectedClips().filter(isVisualClip);
/** 关键帧写入时刻：播放头限制在片段范围内 */
export const timeWithin = (clip: Pick<Clip, 'startMs' | 'durationMs'>): number => Math.min(clipEnd(clip) - 1, Math.max(clip.startMs, playbackStore.getState().timeMs));

/** 适应：完整显示；填满：铺满画布。同时回到画布中心，保留旋转 */
export function fitClips(clips: readonly VisualClip[], mode: 'contain' | 'cover'): void {
  const { draft } = editorStore.getState(), pictures = clips.filter(isPictureClip);
  if (!pictures.length) return;
  dispatchAll(pictures.map((clip) => {
    const at = timeWithin(clip), now = shownClip(clip, at);
    const box = clipBox({ ...now, transform: { ...now.transform, scale: 1, x: 0, y: 0, stretchX: 1, stretchY: 1 } }, draft.canvas, contentSize(draft, now));
    const r = (box.rotation * Math.PI) / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
    const contain = Math.min(draft.canvas.width / (box.width * c + box.height * s), draft.canvas.height / (box.width * s + box.height * c));
    return transformCall(clip, { x: 0, y: 0, stretchX: 1, stretchY: 1, scale: mode === 'cover' ? coverFactor(box, draft.canvas) : contain }, at);
  }), { label: mode === 'cover' ? '填满画布' : '适应画布' });
}
export function turnClips(clips: readonly VisualClip[]): void {
  dispatchAll(clips.map((clip) => { const at = timeWithin(clip); return transformCall(clip, { rotation: shownClip(clip, at).transform.rotation - 90 }, at); }), { label: '旋转 90°' });
}
export function flipClips(clips: readonly VisualClip[], axis: 'horizontal' | 'vertical'): void {
  const able = clips.filter((c) => 'flip' in c), first = able[0];
  if (first && 'flip' in first) dispatchAll([call('set_properties', { clipIds: able.map((c) => c.id), properties: { [`flip.${axis}`]: !first.flip[axis] } })], { label: axis === 'horizontal' ? '水平翻转' : '垂直翻转' });
}
function nudge(dx: number, dy: number): void {
  const { canvas } = editorStore.getState().draft, clips = visualSelection();
  if (!clips.length) return;
  dispatchAll(clips.flatMap((clip) => {
    const at = timeWithin(clip), { transform } = shownClip(clip, at);
    return transformCalls(clip, { x: transform.x + dx / canvas.width, y: transform.y + dy / canvas.height }, at);
  }), { mergeKey: 'nudge', label: '微调位置' });
}
export async function saveFrame(): Promise<void> {
  const { draft, sequenceId } = editorStore.getState(), { timeMs, durationMs } = playbackStore.getState();
  if (!durationMs) { toast.info('时间线上还没有内容'); return; }
  const blob = await captureFrame(draft, { timeMs: Math.min(timeMs, durationMs - 1), height: draft.canvas.height, type: 'image/png', sequenceId });
  downloadBlob(blob, `${draft.name} ${formatTimecode(timeMs, draft.canvas.fps).replaceAll(':', '.')}.png`);
  toast.success(`已保存静帧（${draft.canvas.width}×${draft.canvas.height}）`);
}
export function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen();
  // 整页进入全屏、播放器铺满，菜单与提示等浮层才能正常显示
  else void document.documentElement.requestFullscreen();
}
export function setZoom(zoom: number | null): void { sessionStore.setState({ zoom, ...(zoom === null ? { pan: { x: 0, y: 0 } } : {}) }); }

const seek = (ms: number) => { void player().seek(ms); };
const hasVisual = () => visualSelection().length > 0;
export const playerActions: ActionDef[] = [
  { id: 'player.toggle', title: '播放/暂停', icon: Play, keys: ['Space'], group: '播放', order: 1, run: () => { stopShuttle(); player().toggle(); } },
  { id: 'player.previousFrame', title: '上一帧', icon: StepBack, keys: ['ArrowLeft'], group: '播放', order: 2, run: () => player().step(-1) },
  { id: 'player.nextFrame', title: '下一帧', icon: StepForward, keys: ['ArrowRight'], group: '播放', order: 3, run: () => player().step(1) },
  { id: 'player.back5', title: '后退 5 帧', keys: ['Shift+ArrowLeft'], group: '播放', order: 4, run: () => player().step(-5) },
  { id: 'player.forward5', title: '前进 5 帧', keys: ['Shift+ArrowRight'], group: '播放', order: 5, run: () => player().step(5) },
  { id: 'player.shuttleBack', title: '倒放（重复按加速）', keys: ['J'], group: '播放', order: 6, run: shuttleBackward },
  { id: 'player.shuttleStop', title: '停止', keys: ['K'], group: '播放', order: 7, run: shuttleStop },
  { id: 'player.shuttleForward', title: '播放（重复按加速）', keys: ['L'], group: '播放', order: 8, run: shuttleForward },
  { id: 'player.start', title: '跳到开头', icon: ChevronsLeft, keys: ['Home'], group: '播放', order: 9, run: () => seek(0) },
  { id: 'player.end', title: '跳到结尾', icon: ChevronsRight, keys: ['End'], group: '播放', order: 10, run: () => seek(playbackStore.getState().durationMs) },
  { id: 'player.markIn', title: '素材预览：设为入点', keys: ['I'], group: '播放', order: 12, enabled: () => watchedAsset() !== null, run: markIn },
  { id: 'player.markOut', title: '素材预览：设为出点', keys: ['O'], group: '播放', order: 13, enabled: () => watchedAsset() !== null, run: markOut },
  { id: 'player.loop', title: '循环播放', icon: Repeat, group: '播放', order: 11, placements: ['playerMenu'], checked: () => playbackStore.getState().loop, run: () => playbackStore.setState((s) => ({ loop: !s.loop })) },

  { id: 'player.fullscreen', title: '全屏预览', icon: Maximize, keys: ['Mod+Shift+F'], group: '画面', order: 1, placements: ['playerMenu'], run: toggleFullscreen },
  { id: 'player.zoomFit', title: '预览适应窗口', keys: ['Mod+0'], group: '画面', order: 2, placements: ['playerMenu'], run: () => setZoom(null) },
  { id: 'player.grid', title: '网格线', icon: Grid3x3, group: '画面', order: 3, placements: ['playerMenu'], checked: () => prefsStore.getState().guideGrid, run: () => prefsStore.setState((s) => ({ guideGrid: !s.guideGrid })) },
  { id: 'player.safeArea', title: '安全区', icon: SquareDashed, group: '画面', order: 4, placements: ['playerMenu'], checked: () => prefsStore.getState().safeArea, run: () => prefsStore.setState((s) => ({ safeArea: !s.safeArea })) },
  { id: 'player.smooth', title: '流畅优先（降低预览清晰度）', icon: Gauge, group: '画面', order: 5, placements: ['playerMenu'], checked: () => prefsStore.getState().smoothPreview, run: () => prefsStore.setState((s) => ({ smoothPreview: !s.smoothPreview })) },
  { id: 'player.saveFrame', title: '导出静帧画面', icon: Camera, keys: ['Shift+E'], group: '画面', order: 6, placements: ['playerMenu', 'appMenu'], enabled: () => playbackStore.getState().durationMs > 0, run: saveFrame },

  { id: 'player.fit', title: '适应画布', group: '画布', order: 1, placements: ['clipMenu'], visible: () => selectedClips().some(isPictureClip), run: () => fitClips(visualSelection(), 'contain') },
  { id: 'player.cover', title: '填满画布', group: '画布', order: 2, placements: ['clipMenu'], visible: () => selectedClips().some(isPictureClip), run: () => fitClips(visualSelection(), 'cover') },
  { id: 'player.mirror', title: '水平翻转', icon: FlipHorizontal2, group: '画布', order: 2.1, placements: ['clipMenu'], enabled: () => visualSelection().some((c) => 'flip' in c), visible: () => visualSelection().some((c) => 'flip' in c), run: () => flipClips(visualSelection(), 'horizontal') },
  { id: 'player.turn', title: '向左旋转 90°', icon: RotateCcwSquare, group: '画布', order: 2.2, placements: ['clipMenu'], enabled: hasVisual, visible: hasVisual, run: () => turnClips(visualSelection()) },
  { id: 'player.track', title: '跟踪画面目标…', icon: Crosshair, group: '画布', order: 2.5, placements: ['clipMenu'], visible: () => { const c = selectedClips(); return c.length === 1 && canFollow(c[0]!); }, run: () => startTargeting(selectedClips()[0]!.id) },
  { id: 'player.nudgeLeft', title: '左移 1 像素', keys: ['Mod+ArrowLeft'], group: '画布', order: 3, enabled: hasVisual, run: () => nudge(-1, 0) },
  { id: 'player.nudgeRight', title: '右移 1 像素', keys: ['Mod+ArrowRight'], group: '画布', order: 4, enabled: hasVisual, run: () => nudge(1, 0) },
  { id: 'player.nudgeUp', title: '上移 1 像素', keys: ['Mod+ArrowUp'], group: '画布', order: 5, enabled: hasVisual, run: () => nudge(0, -1) },
  { id: 'player.nudgeDown', title: '下移 1 像素', keys: ['Mod+ArrowDown'], group: '画布', order: 6, enabled: hasVisual, run: () => nudge(0, 1) },
  { id: 'player.nudgeLeft10', title: '左移 10 像素', keys: ['Mod+Shift+ArrowLeft'], group: '画布', order: 7, enabled: hasVisual, run: () => nudge(-10, 0) },
  { id: 'player.nudgeRight10', title: '右移 10 像素', keys: ['Mod+Shift+ArrowRight'], group: '画布', order: 8, enabled: hasVisual, run: () => nudge(10, 0) },
  { id: 'player.nudgeUp10', title: '上移 10 像素', keys: ['Mod+Shift+ArrowUp'], group: '画布', order: 9, enabled: hasVisual, run: () => nudge(0, -10) },
  { id: 'player.nudgeDown10', title: '下移 10 像素', keys: ['Mod+Shift+ArrowDown'], group: '画布', order: 10, enabled: hasVisual, run: () => nudge(0, 10) },
];
