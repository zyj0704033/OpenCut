import { graphicOf, type Clip } from '@opencut/core';
import { Shapes } from 'lucide-react';
import type { AppRegistry } from '@/contracts';
import { editorStore, selectedClips, uiStore } from '@/store';
import { openMakeGraphic } from './ask.tsx';
import { installGraphicEdits } from './edits.ts';
import { GraphicTab } from './graphic-tab.tsx';
import { askTrust } from './source-dialog.tsx';

const TAB = 'graphic';
/** 选中的都是同一段动效（如分割出的几截），改参数时一起更新 */
const oneGraphic = (clips: readonly Clip[]): boolean => { const { draft } = editorStore.getState(), [first] = clips; return first?.type === 'video' && graphicOf(draft, first) !== null && clips.every((c) => c.type === 'video' && c.assetId === first.assetId); };

export function register(app: AppRegistry): void {
  app.inspectorTab({ id: TAB, title: '动效', order: -10, appliesTo: oneGraphic, component: GraphicTab });
  app.actions([{ id: 'graphic.make', title: '让 Agent 做动效…', icon: Shapes, group: '动效', order: 0, placements: ['clipMenu', 'timelineMenu'], visible: () => !oneGraphic(selectedClips()), run: () => openMakeGraphic() }]);
  installGraphicEdits(askTrust);
  // 从别的内容选到动效时，先看它的参数；在几段动效之间切换时保留正在看的标签
  let before = false;
  editorStore.subscribe((s, old) => {
    if (s.selectedClipIds === old.selectedClipIds) return;
    const tracks = (s.sequenceId === 'root' ? s.draft.tracks : s.draft.compounds[s.sequenceId]?.tracks ?? []).flatMap((t) => t.clips), now = s.selectedClipIds.length > 0 && oneGraphic(tracks.filter((c) => s.selectedClipIds.includes(c.id)));
    if (now && !before) uiStore.getState().set({ inspectorTab: TAB });
    before = now;
  });
}
export { openMakeGraphic, GRAPHIC_IDEAS } from './ask.tsx';
export { graphicStatus, renderGraphic, GraphicError, type GraphicStatus, type GraphicSource } from './service.ts';
export { addGraphic, realign, updateGraphic, type GraphicPlacement, type PlacedGraphic, type RunCalls } from './place.ts';
