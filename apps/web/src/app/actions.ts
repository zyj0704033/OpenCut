import { call } from '@opencut/core';
import { Clipboard, Copy, Redo2, Scissors, Trash2, Undo2 } from 'lucide-react';
import type { ActionDef } from '@/contracts';
import {
  clearSelection, copySelection, currentSequence, dispatch, dispatchAll, editorStore, headTime, redo, redoLabel, selectClips, selectedClips, undo, undoLabel,
} from '@/store';

const hasSelection = () => editorStore.getState().selectedClipIds.length > 0;

/** 与具体区域无关的基础编辑动作。区域自有动作（分割、播放、缩放时间线等）在各自 register 中登记。 */
export const appActions: ActionDef[] = [
  { id: 'edit.undo', title: '撤销', icon: Undo2, keys: ['Mod+Z'], group: '编辑', order: 1, placements: ['appMenu'], enabled: () => undoLabel() !== null, run: undo },
  { id: 'edit.redo', title: '恢复', icon: Redo2, keys: ['Mod+Shift+Z', 'Mod+Y'], group: '编辑', order: 2, placements: ['appMenu'], enabled: () => redoLabel() !== null, run: redo },
  { id: 'edit.copy', title: '复制', icon: Copy, keys: ['Mod+C'], group: '编辑', order: 10, placements: ['clipMenu'], enabled: hasSelection, run: () => { copySelection(); } },
  { id: 'edit.cut', title: '剪切', icon: Scissors, keys: ['Mod+X'], group: '编辑', order: 11, placements: ['clipMenu'], enabled: hasSelection,
    run: () => { if (copySelection()) dispatch('delete_clips', { clipIds: editorStore.getState().selectedClipIds }, { label: '剪切' }); } },
  { id: 'edit.paste', title: '粘贴', icon: Clipboard, keys: ['Mod+V'], group: '编辑', order: 12, placements: ['clipMenu', 'timelineMenu'], enabled: () => editorStore.getState().clipboard !== null,
    run: () => {
      const { clipboard, sequenceId } = editorStore.getState();
      const r = dispatch('paste_clips', { clipboard: clipboard!, atMs: headTime(), sequenceId });
      if (r.ok) selectClips(r.result.clipIds);
    } },
  { id: 'edit.duplicate', title: '创建副本', keys: ['Mod+D'], group: '编辑', order: 13, placements: ['clipMenu'], enabled: hasSelection,
    run: () => { const r = dispatch('duplicate_clips', { clipIds: editorStore.getState().selectedClipIds }); if (r.ok) selectClips(r.result.clipIds); } },
  { id: 'edit.delete', title: '删除', icon: Trash2, keys: ['Delete', 'Backspace'], group: '编辑', order: 14, placements: ['clipMenu'],
    enabled: () => { const s = editorStore.getState(); return s.selectedClipIds.length > 0 || s.selectedTransition !== null || s.selectedKeyframes.length > 0; },
    run: () => {
      const s = editorStore.getState();
      if (s.selectedKeyframes.length) dispatchAll(s.selectedKeyframes.map((k) => call('remove_keyframes', k)), { label: '删除关键帧' });
      else if (s.selectedTransition) dispatch('remove_transitions', { clipIds: [s.selectedTransition] });
      else dispatch('delete_clips', { clipIds: s.selectedClipIds });
    } },
  { id: 'edit.selectAll', title: '全选', keys: ['Mod+A'], group: '编辑', order: 20, placements: ['timelineMenu'], run: () => selectClips(currentSequence().tracks.filter((t) => !t.locked).flatMap((t) => t.clips.map((c) => c.id))) },
  { id: 'edit.deselect', title: '取消选择', keys: ['Escape'], group: '编辑', order: 21, enabled: () => selectedClips().length > 0 || editorStore.getState().selectedTransition !== null || editorStore.getState().selectedKeyframes.length > 0, run: clearSelection },
];
