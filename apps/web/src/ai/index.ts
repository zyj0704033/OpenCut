import { AudioLines, Captions, Mic, ScanText, Sparkles, SwatchBook } from 'lucide-react';
import type { AppRegistry, FaceProvider, MatteProvider, ObjectTracker } from '@/contracts';
import { editorStore, selectedClips, uiStore } from '@/store';
import { installCutoutPrebuild } from './cutout-prebuild.ts';
import { faces } from './faces.ts';
import { hasSound } from './features/common.ts';
import { isFootage } from './features/picture.ts';
import { installLive } from './live/connection.ts';
import { mattes } from './matte.ts';
import { runSmartTool } from './run.ts';
import { tracker } from './tracker.ts';
import { AssistantButton } from './ui/assistant-button.tsx';
import { AssistantPanel } from './ui/assistant-panel.tsx';
import { CaptionEditor, isCaption } from './ui/caption-editor.tsx';
import { CaptionsPanel } from './ui/captions-panel.tsx';
import { JobIndicator } from './ui/job-indicator.tsx';
import { PANEL_ID, togglePanel } from './ui/panel-store.ts';
import { LiveChip } from './ui/live-tab.tsx';
import { openSpeechEditor } from './ui/speech-editor.tsx';
import { openVoiceover } from './ui/voiceover-dialog.tsx';

export const createMatteProvider = (): MatteProvider => mattes;
export const createFaceProvider = (): FaceProvider => faces;
export const createObjectTracker = (): ObjectTracker => tracker;

const selection = () => selectedClips();
const sounding = () => selection().filter(hasSound(editorStore.getState().draft));
const footage = () => selection().filter(isFootage);
const texts = () => selection().filter((c) => c.type === 'text');
const ids = (list: { id: string }[]) => list.map((c) => c.id);

export function register(app: AppRegistry): void {
  app.panel({ id: 'captions', title: '字幕', icon: Captions, order: 70, component: CaptionsPanel });
  app.inspectorTab({ id: 'captions', title: '字幕', order: 5, appliesTo: (clips) => clips.every(isCaption), component: CaptionEditor });
  app.sidePanel({ id: PANEL_ID, title: 'AI 助手', icon: Sparkles, width: 340, component: AssistantPanel });
  app.topBarItem({ id: 'ai.live', order: 0, component: LiveChip });
  app.topBarItem({ id: 'ai.jobs', order: 1, component: JobIndicator });
  app.topBarItem({ id: 'ai.assistant', order: 2, component: AssistantButton });
  app.actions([
    { id: 'ai.assistant', title: 'AI 助手', icon: Sparkles, keys: ['Mod+K'], group: '智能', order: 1, placements: ['appMenu'], checked: () => uiStore.getState().sidePanel === PANEL_ID, run: togglePanel },
    { id: 'ai.captions', title: '识别字幕', icon: Captions, group: '智能', order: 2, placements: ['clipMenu'], visible: () => sounding().length > 0, run: () => { uiStore.getState().set({ leftPanel: 'captions' }); } },
    { id: 'ai.speechEditor', title: '文稿剪辑', icon: ScanText, group: '智能', order: 3, placements: ['clipMenu'], visible: () => { const [c] = selection(); return selection().length === 1 && sounding().length === 1 && c?.type !== 'compound'; }, run: () => openSpeechEditor(selection()[0]!.id) },
    { id: 'ai.removeSilence', title: '智能去静音', icon: AudioLines, group: '智能', order: 4, placements: ['clipMenu'], visible: () => sounding().length > 0, run: () => { void runSmartTool('remove_silence', { clipIds: ids(sounding()) }); } },
    { id: 'ai.autoColor', title: '智能调色', icon: SwatchBook, group: '智能', order: 5, placements: ['clipMenu'], visible: () => footage().length > 0, run: () => { void runSmartTool('auto_color', { clipIds: ids(footage()) }); } },
    { id: 'ai.voiceover', title: '文本朗读', icon: Mic, group: '智能', order: 6, placements: ['clipMenu'], visible: () => texts().length > 0, run: () => openVoiceover(ids(texts())) },
  ]);
  installCutoutPrebuild();
  installLive();
}
