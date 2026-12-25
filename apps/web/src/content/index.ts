import { AudioLines, Blend, LayoutTemplate, Smile, Sparkles, Type, WandSparkles } from 'lucide-react';
import type { AppRegistry } from '@/contracts';
import { AudioPanel } from './panels/audio-panel.tsx';
import { EffectsPanel, FiltersPanel, StickersPanel, TextPanel, TransitionsPanel } from './panels/library-panels.tsx';
import { TemplatesPanel } from './panels/templates-panel.tsx';
import { TextInspector } from './panels/text-inspector.tsx';

export { audioFile as resolveResource } from './audio/library.ts';
export { demoPoster, graphicDemoPoster, openDemo, openGraphicDemo } from './demo/open.ts';
export { Poster, openTemplate } from './panels/templates-panel.tsx';
export { templateDurationMs } from './projects/build.ts';
export { applyProjectTemplate } from './projects/apply.ts';
export { projectTemplates } from './projects/templates.ts';
export { createContentRenderer } from './renderer.ts';

export function register(app: AppRegistry): void {
  app.panel({ id: 'audio', title: '音频', icon: AudioLines, order: 20, component: AudioPanel });
  app.panel({ id: 'text', title: '文本', icon: Type, order: 30, component: TextPanel });
  app.panel({ id: 'sticker', title: '贴纸', icon: Smile, order: 40, component: StickersPanel });
  app.panel({ id: 'effect', title: '特效', icon: Sparkles, order: 50, component: EffectsPanel });
  app.panel({ id: 'transition', title: '转场', icon: Blend, order: 60, component: TransitionsPanel });
  app.panel({ id: 'filter', title: '滤镜', icon: WandSparkles, order: 80, component: FiltersPanel });
  app.panel({ id: 'template', title: '模板', icon: LayoutTemplate, order: 100, component: TemplatesPanel });
  app.inspectorTab({ id: 'text', title: '文本', order: 0, appliesTo: (clips) => clips.every((c) => c.type === 'text'), component: TextInspector });
}
