import { alignToFrame, catalog, isPictureClip, isTimedClip, type Clip } from '@opencut/core';
import {
  ArrowLeftToLine, ArrowRightToLine, AudioLines, Blend, Boxes, ChevronsLeftRight, Crosshair, EyeOff, Flag, FoldHorizontal, Group, Link2, Magnet, Maximize2, Music4, MousePointer2,
  PaintRoller, Rewind, Scissors, SeparatorVertical, Snowflake, SquareSplitHorizontal, Ungroup, Unlink2, VolumeX, ZoomIn, ZoomOut,
} from 'lucide-react';
import type { ActionDef } from '@/contracts';
import { currentSequence, dispatch, editorStore, enterCompound, leaveCompound, playbackStore, selectedClips, uiStore } from '@/store';
import { pasteAttributes, sourceForAttributes } from './attributes.tsx';
import {
  addDefaultTransition, autoBeats, clearBeats, clipsAtPlayhead, createCompound, cutPoints, dissolveCompound, freeze, hasSound, jump, nextNeighbor, nudge, selectSide, selectedAudio, split, splitAll, toggleBeat, toggleProperty,
  trimToPlayhead,
} from './edits.ts';
import { editMarker } from './ruler.tsx';
import { prefs, setView, view, zoomBy, zoomFit } from './view.ts';

const settings = () => editorStore.getState().draft.settings;
const only = <T extends Clip>(test: (c: Clip) => c is T): T | null => { const list = selectedClips(); return list.length === 1 && test(list[0]!) ? list[0] as T : null; };
const all = (test: (c: Clip) => boolean) => { const list = selectedClips(); return list.length > 0 && list.every(test); };
const some = (test: (c: Clip) => boolean) => selectedClips().some(test);
const ids = () => editorStore.getState().selectedClipIds;
const compound = () => only((c): c is Extract<Clip, { type: 'compound' }> => c.type === 'compound');
const videos = () => selectedClips().filter((c): c is Extract<Clip, { type: 'video' }> => c.type === 'video');
const detachable = () => videos().filter((c) => !c.audioDetached && c.freezeMs === null && editorStore.getState().draft.assets[c.assetId]?.hasAudio);
const markers = () => currentSequence().markers;
const now = () => playbackStore.getState().timeMs;
const canCut = () => clipsAtPlayhead().length > 0;

export const timelineActions: ActionDef[] = [
  // ---------- 剪辑 ----------
  { id: 'timeline.split', title: '分割', icon: SquareSplitHorizontal, keys: ['Mod+B'], group: '剪辑', order: 1, placements: ['timelineToolbar', 'clipMenu'], enabled: canCut, run: () => split(clipsAtPlayhead().map((c) => c.id)) },
  { id: 'timeline.trimLeft', title: '向左裁剪', icon: ArrowLeftToLine, keys: ['Q'], group: '剪辑', order: 2, placements: ['timelineToolbar', 'clipMenu'], enabled: canCut, run: () => trimToPlayhead('left') },
  { id: 'timeline.trimRight', title: '向右裁剪', icon: ArrowRightToLine, keys: ['W'], group: '剪辑', order: 3, placements: ['timelineToolbar', 'clipMenu'], enabled: canCut, run: () => trimToPlayhead('right') },
  { id: 'timeline.splitAll', title: '分割全部轨道', keys: ['Mod+Shift+B'], group: '剪辑', order: 4, placements: ['timelineMenu'], enabled: () => currentSequence().tracks.some((t) => !t.locked && t.clips.some((c) => c.startMs < now() && c.startMs + c.durationMs > now())), run: splitAll },
  { id: 'timeline.freeze', title: '定格', icon: Snowflake, group: '剪辑', order: 5, placements: ['timelineToolbar', 'clipMenu'], visible: () => !ids().length || some((c) => c.type === 'video'), enabled: () => clipsAtPlayhead().some((c) => c.type === 'video'), run: freeze },
  { id: 'timeline.reverse', title: '倒放', icon: Rewind, group: '剪辑', order: 6, placements: ['timelineToolbar', 'clipMenu'], visible: () => !ids().length || some(isTimedClip), enabled: () => some(isTimedClip), checked: () => all((c) => isTimedClip(c) && c.reversed),
    run: () => { const clips = selectedClips().filter(isTimedClip); dispatch('set_reversed', { clipIds: clips.map((c) => c.id), reversed: !clips.every((c) => c.reversed) }, { label: '倒放' }); } },
  { id: 'timeline.rippleDelete', title: '删除并补位', icon: FoldHorizontal, keys: ['Shift+Delete', 'Shift+Backspace'], group: '剪辑', order: 7, placements: ['clipMenu'], enabled: () => ids().length > 0, run: () => { dispatch('delete_clips', { clipIds: ids(), ripple: true }, { label: '删除并补位' }); } },
  { id: 'timeline.addTransition', title: '在片段后加转场', icon: Blend, group: '剪辑', order: 8, placements: ['clipMenu'], visible: () => { const c = only(isPictureClip); return Boolean(c && !c.transition && nextNeighbor(c.id) && catalog.list('transition').length); }, run: () => addDefaultTransition(ids()[0]!) },
  { id: 'timeline.pasteAttributes', title: '粘贴属性…', icon: PaintRoller, keys: ['Mod+Shift+V'], group: '剪辑', order: 9, placements: ['clipMenu'], enabled: () => sourceForAttributes() !== null, run: pasteAttributes },

  // ---------- 声音 ----------
  { id: 'timeline.detachAudio', title: '分离音频', icon: AudioLines, keys: ['Mod+Shift+S'], group: '声音', order: 1, placements: ['clipMenu'], visible: () => detachable().length > 0, run: () => { dispatch('detach_audio', { clipIds: detachable().map((c) => c.id) }); } },
  { id: 'timeline.restoreAudio', title: '还原音频', icon: AudioLines, group: '声音', order: 2, placements: ['clipMenu'], visible: () => videos().some((c) => c.audioDetached), run: () => { dispatch('restore_audio', { clipIds: videos().filter((c) => c.audioDetached).map((c) => c.id) }); } },
  { id: 'timeline.mute', title: '片段静音', icon: VolumeX, group: '声音', order: 3, placements: ['clipMenu'], visible: () => some(hasSound), checked: () => { const list = selectedClips().filter(hasSound); return list.length > 0 && list.every((c) => isTimedClip(c) && c.audio.muted); },
    run: () => toggleProperty(selectedClips().filter(hasSound), 'audio.muted', (c) => isTimedClip(c) && c.audio.muted, (on) => (on ? '片段静音' : '取消静音')) },
  { id: 'timeline.autoBeats', title: '自动踩点', icon: Music4, group: '声音', order: 4, placements: ['clipMenu'], visible: () => selectedAudio().length > 0, run: autoBeats },
  { id: 'timeline.beat', title: '添加/移除节拍点', keys: ['Mod+J'], group: '声音', order: 5, placements: ['clipMenu'], visible: () => selectedAudio().length > 0, enabled: () => selectedAudio().some((c) => c.startMs <= now() && c.startMs + c.durationMs > now()), run: toggleBeat },
  { id: 'timeline.clearBeats', title: '清空节拍点', group: '声音', order: 6, placements: ['clipMenu'], visible: () => selectedAudio().some((c) => c.beatsMs.length > 0), run: clearBeats },

  // ---------- 组织 ----------
  { id: 'timeline.disable', title: '停用片段', icon: EyeOff, keys: ['V'], group: '组织', order: 1, placements: ['clipMenu'], enabled: () => ids().length > 0, checked: () => all((c) => c.disabled), run: () => toggleProperty(selectedClips(), 'disabled', (c) => c.disabled, (on) => (on ? '停用片段' : '启用片段')) },
  { id: 'timeline.link', title: '联动所选片段', icon: Link2, group: '组织', order: 2, placements: ['clipMenu'], visible: () => ids().length > 1 && !(some((c) => c.linkId !== null) && new Set(selectedClips().map((c) => c.linkId)).size === 1), run: () => { dispatch('link_clips', { clipIds: ids() }); } },
  { id: 'timeline.unlink', title: '取消联动', icon: Unlink2, group: '组织', order: 3, placements: ['clipMenu'], visible: () => some((c) => c.linkId !== null), run: () => { dispatch('unlink_clips', { clipIds: selectedClips().filter((c) => c.linkId).map((c) => c.id) }); } },
  { id: 'timeline.group', title: '编组', icon: Group, keys: ['Mod+G'], group: '组织', order: 4, placements: ['clipMenu'], enabled: () => ids().length > 1, visible: () => !some((c) => c.groupId !== null), run: () => { dispatch('group_clips', { clipIds: ids() }); } },
  { id: 'timeline.ungroup', title: '解除编组', icon: Ungroup, keys: ['Mod+Shift+G'], group: '组织', order: 5, placements: ['clipMenu'], visible: () => some((c) => c.groupId !== null), run: () => { dispatch('ungroup_clips', { clipIds: ids() }); } },
  { id: 'timeline.compound', title: '新建复合片段', icon: Boxes, keys: ['Alt+G'], group: '组织', order: 6, placements: ['clipMenu'], enabled: () => ids().length > 0, run: createCompound },
  { id: 'timeline.enterCompound', title: '打开复合片段', icon: Maximize2, group: '组织', order: 7, placements: ['clipMenu'], visible: () => compound() !== null, run: () => enterCompound(compound()!.compoundId) },
  { id: 'timeline.leaveCompound', title: '返回上一层时间线', keys: ['Alt+ArrowUp'], group: '组织', order: 8, placements: ['timelineMenu'], visible: () => editorStore.getState().sequencePath.length > 1, run: () => leaveCompound() },
  { id: 'timeline.dissolve', title: '解除复合片段', keys: ['Alt+Shift+G'], group: '组织', order: 9, placements: ['clipMenu'], visible: () => compound() !== null, run: () => dissolveCompound(compound()!.id) },

  // ---------- 标记与定位 ----------
  { id: 'timeline.marker', title: '添加标记', icon: Flag, keys: ['M'], group: '标记与定位', order: 1, placements: ['timelineToolbar', 'timelineMenu'],
    run: () => {
      const { sequenceId, draft } = editorStore.getState(), at = alignToFrame(now(), draft.canvas.fps), old = markers().find((m) => m.timeMs === at);
      if (old) editMarker(old.id); else dispatch('add_marker', { timeMs: at, sequenceId });
    } },
  { id: 'timeline.previousMarker', title: '上一个标记', keys: ['Shift+ArrowUp'], group: '标记与定位', order: 2, enabled: () => markers().length > 0, run: () => jump(markers().map((m) => m.timeMs), -1) },
  { id: 'timeline.nextMarker', title: '下一个标记', keys: ['Shift+ArrowDown'], group: '标记与定位', order: 3, enabled: () => markers().length > 0, run: () => jump(markers().map((m) => m.timeMs), 1) },
  { id: 'timeline.previousCut', title: '上一个剪切点', keys: ['ArrowUp'], group: '标记与定位', order: 4, run: () => jump(cutPoints(), -1) },
  { id: 'timeline.nextCut', title: '下一个剪切点', keys: ['ArrowDown'], group: '标记与定位', order: 5, run: () => jump(cutPoints(), 1) },
  { id: 'timeline.selectLeft', title: '选中播放头左侧全部', group: '标记与定位', order: 6, placements: ['timelineMenu'], run: () => selectSide('left') },
  { id: 'timeline.selectRight', title: '选中播放头右侧全部', group: '标记与定位', order: 7, placements: ['timelineMenu'], run: () => selectSide('right') },
  { id: 'timeline.nudgeLeft', title: '片段左移一帧', keys: ['Alt+ArrowLeft'], group: '标记与定位', order: 8, enabled: () => ids().length > 0, run: () => nudge(-1) },
  { id: 'timeline.nudgeRight', title: '片段右移一帧', keys: ['Alt+ArrowRight'], group: '标记与定位', order: 9, enabled: () => ids().length > 0, run: () => nudge(1) },

  // ---------- 工具与开关 ----------
  { id: 'timeline.select', title: '选择工具', icon: MousePointer2, keys: ['A'], group: '时间线工具', order: 1, checked: () => view.getState().tool === 'select', run: () => setView({ tool: 'select' }) },
  { id: 'timeline.blade', title: '分割工具', icon: Scissors, keys: ['B'], group: '时间线工具', order: 2, checked: () => view.getState().tool === 'blade', run: () => setView({ tool: view.getState().tool === 'blade' ? 'select' : 'blade' }) },
  { id: 'timeline.leaveBlade', title: '退出分割工具', keys: ['Escape'], group: '时间线工具', order: 3, enabled: () => view.getState().tool === 'blade', run: () => setView({ tool: 'select' }) },
  { id: 'timeline.magnet', title: '主轨磁吸', icon: Magnet, keys: ['P'], group: '时间线设置', order: 1, checked: () => settings().mainMagnetic, run: () => { dispatch('set_settings', { mainMagnetic: !settings().mainMagnetic }, { label: settings().mainMagnetic ? '关闭主轨磁吸' : '开启主轨磁吸' }); } },
  { id: 'timeline.snap', title: '自动吸附', icon: SeparatorVertical, keys: ['N'], group: '时间线设置', order: 2, checked: () => uiStore.getState().snapping, run: () => uiStore.getState().set({ snapping: !uiStore.getState().snapping }) },
  { id: 'timeline.linkage', title: '联动主轨', icon: Link2, keys: ['Shift+L'], group: '时间线设置', order: 3, checked: () => settings().linkage, run: () => { dispatch('set_settings', { linkage: !settings().linkage }, { label: settings().linkage ? '关闭联动' : '开启联动' }); } },
  { id: 'timeline.previewAxis', title: '预览轴', icon: Crosshair, keys: ['S'], group: '时间线设置', order: 4, checked: () => prefs.getState().previewAxis, run: () => prefs.setState({ previewAxis: !prefs.getState().previewAxis }) },
  { id: 'timeline.zoomOut', title: '缩小时间线', icon: ZoomOut, keys: ['Mod+Minus'], group: '缩放', order: 1, run: () => zoomBy(1 / 1.4) },
  { id: 'timeline.zoomIn', title: '放大时间线', icon: ZoomIn, keys: ['Mod+Equal'], group: '缩放', order: 2, run: () => zoomBy(1.4) },
  { id: 'timeline.fit', title: '缩放到全部内容', icon: ChevronsLeftRight, keys: ['Shift+Z'], group: '缩放', order: 3, placements: ['timelineMenu'], run: zoomFit },
];
