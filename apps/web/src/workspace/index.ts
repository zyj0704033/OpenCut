import { hasAudioProps, isPictureClip, isVisualClip, type Clip } from '@opencut/core';
import { catalog } from '@opencut/core';
import { Clapperboard, Crop, FileDown, FolderInput, Image, Import, Keyboard, Mic, Replace, Share, SlidersHorizontal } from 'lucide-react';
import { importFiles, pickFiles } from '@/app/import.ts';
import type { AppRegistry } from '@/contracts';
import { editorStore, selectedClips } from '@/store';
import { Home } from './home/home.tsx';
import { AdjustTab } from './inspector/adjust.tsx';
import { AnimationTab } from './inspector/animation.tsx';
import { AudioTab } from './inspector/audio.tsx';
import { EffectsTab, FilterTab, StickerTab } from './inspector/effects.tsx';
import { Inspector } from './inspector/inspector.tsx';
import { SpeedTab } from './inspector/speed.tsx';
import { VisualTab } from './inspector/visual.tsx';
import { exportProjectFile, openFiles } from './lib/projects.ts';
import { PROJECT_EXTENSION } from './lib/project-file.ts';
import { AdjustPanel } from './media/adjust-panel.tsx';
import { MediaPanel } from './media/media-panel.tsx';
import { canReplace, openReplace } from './media/replace-dialog.tsx';
import { playerActions } from './player/actions.ts';
import { openCrop } from './player/crop-dialog.tsx';
import { Player } from './player/player.tsx';
import { openRecorder, recorderOpen } from './player/record.tsx';
import { openCoverEditor } from './topbar/cover-editor.tsx';
import { openExport } from './topbar/export-dialog.tsx';
import { openShortcuts } from './topbar/shortcuts-dialog.tsx';
import { TopBar } from './topbar/top-bar.tsx';

const every = (test: (c: Clip) => boolean) => (clips: readonly Clip[]) => clips.every(test);
const paramsOf = (c: Clip) => ('resourceId' in c ? catalog.get(c.resourceId)?.params?.length ?? 0 : 0);
const onePicture = () => { const c = selectedClips(); return c.length === 1 && isPictureClip(c[0]!); };

export function register(app: AppRegistry): void {
  app.region('home', Home); app.region('topBar', TopBar); app.region('player', Player); app.region('inspector', Inspector);
  app.panel({ id: 'media', title: '媒体', icon: Clapperboard, order: 10, component: MediaPanel });
  app.panel({ id: 'adjustment', title: '调节', icon: SlidersHorizontal, order: 90, component: AdjustPanel });

  app.inspectorTab({ id: 'visual', title: '画面', order: 10, appliesTo: every(isVisualClip), component: VisualTab });
  app.inspectorTab({ id: 'audio', title: '音频', order: 20, appliesTo: every(hasAudioProps), component: AudioTab });
  app.inspectorTab({ id: 'speed', title: '变速', order: 30, appliesTo: every(hasAudioProps), component: SpeedTab });
  app.inspectorTab({ id: 'animation', title: '动画', order: 40, appliesTo: every(isVisualClip), component: AnimationTab });
  app.inspectorTab({ id: 'adjust', title: '调节', order: 50, appliesTo: every((c) => 'color' in c), component: AdjustTab });
  app.inspectorTab({ id: 'effects', title: '特效', order: 60, appliesTo: (clips) => clips.every((c) => c.type === 'effect') || (clips.every(isPictureClip) && clips.some((c) => 'effects' in c && c.effects.length > 0)), component: EffectsTab });
  app.inspectorTab({ id: 'filter', title: '滤镜', order: 61, appliesTo: (clips) => clips.every((c) => c.type === 'filter') || (clips.every(isPictureClip) && isPictureClip(clips[0]!) && clips[0].filter !== null), component: FilterTab });
  app.inspectorTab({ id: 'sticker', title: '贴纸', order: 62, appliesTo: every((c) => c.type === 'sticker' && paramsOf(c) > 0), component: StickerTab });

  app.actions([
    ...playerActions,
    { id: 'workspace.import', title: '导入素材', icon: Import, keys: ['Mod+I'], group: '文件', order: 1, placements: ['appMenu'], run: () => void pickFiles().then(importFiles) },
    { id: 'workspace.export', title: '导出视频', icon: Share, keys: ['Mod+E'], group: '文件', order: 2, placements: ['appMenu'], run: openExport },
    { id: 'workspace.cover', title: '设置封面', icon: Image, group: '文件', order: 3, placements: ['appMenu'], run: openCoverEditor },
    { id: 'workspace.exportProject', title: '导出工程文件', icon: FileDown, group: '文件', order: 4, placements: ['appMenu'], run: () => exportProjectFile() },
    { id: 'workspace.importProject', title: '打开工程文件', icon: FolderInput, group: '文件', order: 5, placements: ['appMenu'], run: () => void pickFiles({ accept: `${PROJECT_EXTENSION},.json`, multiple: false }).then((f) => openFiles(f)) },
    { id: 'workspace.crop', title: '裁剪画面', icon: Crop, keys: ['C'], group: '画布', order: 0, placements: ['clipMenu'], enabled: onePicture, visible: () => selectedClips().some(isPictureClip), run: () => openCrop(editorStore.getState().selectedClipIds[0]!) },
    { id: 'workspace.replace', title: '替换片段…', icon: Replace, group: '画布', order: -1, placements: ['clipMenu'], visible: () => { const c = selectedClips(); return c.length === 1 && canReplace(c[0]); }, run: () => openReplace(selectedClips()[0]!) },
    { id: 'workspace.record', title: '录音', icon: Mic, group: '声音', order: 0, placements: ['timelineToolbar', 'timelineMenu'], checked: recorderOpen, run: openRecorder },
    { id: 'workspace.shortcuts', title: '快捷键', icon: Keyboard, keys: ['Mod+Slash'], group: '帮助', order: 1, placements: ['appMenu'], run: openShortcuts },
  ]);
}
