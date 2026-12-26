import { register as registerAi, createFaceProvider, createMatteProvider, createObjectTracker } from '@/ai';
import { register as registerArena } from '@/arena';
import { register as registerContent, createContentRenderer, resolveResource } from '@/content';
import { createMediaEngine } from '@/engine/media';
import { createRenderEngine, onRenderProblem } from '@/engine/render';
import { toast } from '@/ui/toast.tsx';
import { register as registerGraphics } from '@/graphics';
import { IdbProjectStore } from '@/storage/projects.ts';
import { OpfsAssetFiles } from '@/storage/files.ts';
import { register as registerTimeline } from '@/timeline';
import { register as registerWorkspace } from '@/workspace';
import type { AppServices } from '@/contracts';
import { appActions } from './actions.ts';
import { automation } from './automation.ts';
import { installAutosave, openFromLocation } from './projects.ts';
import { embed } from './embed.ts';
import { registry } from './registry.ts';
import { setServices } from './services.ts';
import { installShortcuts } from './shortcuts.ts';

/** 唯一的装配处：创建各区域实现、互相注入、登记界面 */
export async function bootstrap(): Promise<void> {
  const files = new OpfsAssetFiles();
  files.setResourceResolver(resolveResource);
  const projects = new IdbProjectStore(files);
  const render = createRenderEngine();
  onRenderProblem((message) => toast.error(message));
  const content = createContentRenderer({ files });
  const mattes = createMatteProvider();
  const faces = createFaceProvider();
  const media = createMediaEngine({ files, render, content, mattes, faces });
  const services: AppServices = { render, media, content, mattes, faces, tracker: createObjectTracker(), files, projects };
  setServices(services);

  registry.actions(appActions);
  for (const register of [registerWorkspace, registerContent, registerTimeline, registerAi, registerGraphics, registerArena]) register(registry);

  window.opencut = automation;
  if (!embed) installShortcuts();
  installAutosave();
  window.addEventListener('popstate', () => void openFromLocation());
  void navigator.storage.persist?.();
  // 不等它：打开草稿时可能要弹窗询问，界面须先出来。此前显示加载状态
  void openFromLocation();
}
