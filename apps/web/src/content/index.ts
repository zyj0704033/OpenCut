import { Smile, Sparkles, Type, Blend, WandSparkles } from 'lucide-react';
import type { AppRegistry } from '@/contracts';
import { EffectsPanel, FiltersPanel, StickersPanel, TextPanel, TransitionsPanel, TextInspector } from './panels.tsx';

export { createContentRenderer } from './renderer.ts';
/** 内置音乐、音效的文件内容；目录中登记音频资源后在此生成 */
export async function resolveResource(_resourceId: string): Promise<Blob | null> { return null; }

export function register(app: AppRegistry): void {
  app.panel({ id: 'text', title: '文本', icon: Type, order: 30, component: TextPanel });
  app.panel({ id: 'sticker', title: '贴纸', icon: Smile, order: 40, component: StickersPanel });
  app.panel({ id: 'effect', title: '特效', icon: Sparkles, order: 50, component: EffectsPanel });
  app.panel({ id: 'transition', title: '转场', icon: Blend, order: 60, component: TransitionsPanel });
  app.panel({ id: 'filter', title: '滤镜', icon: WandSparkles, order: 70, component: FiltersPanel });
  app.inspectorTab({ id: 'text', title: '文本', order: 0, appliesTo: (clips) => clips.every((c) => c.type === 'text'), component: TextInspector });
}
