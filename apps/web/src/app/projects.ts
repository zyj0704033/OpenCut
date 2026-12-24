import { DraftLoadError, createDraft, parseDraft, serializeDraft, type Canvas, type Draft } from '@opencut/core';
import { newProjectId } from '@/storage/projects.ts';
import { cancelPreview, editor, editorStore, openDraft } from '@/store';
import { toast } from '@/ui/toast.tsx';
import { appStore } from './app-store.ts';
import { captureCover } from './capture.ts';
import { services } from './services.ts';

const SAVE_DELAY_MS = 400;
let timer: ReturnType<typeof setTimeout> | null = null;
let saving: Promise<void> = Promise.resolve();
let written: Draft | null = null;
let releaseLock: (() => void) | null = null;

/** 立即把当前草稿写入存储。依次写入，以最后一次交给存储的版本判断是否还有改动 */
export function saveNow(): Promise<void> {
  if (timer) { clearTimeout(timer); timer = null; }
  const draft = editor.draft, settle = (state: 'saved' | 'error') => { if (editor.draft === draft) editorStore.setState({ saveState: state }); };
  if (!editorStore.getState().projectId) return saving;
  if (draft === written) return saving.then(() => { if (draft === written) settle('saved'); });
  written = draft;
  editorStore.setState({ saveState: 'saving' });
  saving = saving.then(() => services().projects.save(draft)).then(() => settle('saved'), (error: unknown) => {
    if (written === draft) written = null;
    editorStore.setState({ saveState: 'error' });
    toast.error(error instanceof DOMException && error.name === 'QuotaExceededError' ? '磁盘空间不足，草稿未能保存' : '草稿保存失败');
  });
  return saving;
}

/** 草稿变化后自动保存；关闭或切走页面时立即保存 */
export function installAutosave(): void {
  editor.subscribe((_draft, event) => {
    if (event.type === 'load') return;
    if (editorStore.getState().saveState !== 'saving') editorStore.setState({ saveState: 'saving' });
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void saveNow(), SAVE_DELAY_MS);
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void saveNow(); });
  window.addEventListener('beforeunload', (e) => { if (timer) { void saveNow(); e.preventDefault(); } });
}

function lock(id: string): void {
  releaseLock?.();
  void navigator.locks.request(`opencut:${id}`, { ifAvailable: true }, (held) => {
    if (!held) { toast.info('该草稿已在另一个窗口打开，后保存的内容会覆盖先保存的'); return undefined; }
    return new Promise<void>((resolve) => { releaseLock = resolve; });
  });
}
function activate(draft: Draft, startMs = 0): void {
  written = draft;
  openDraft(draft);
  if (startMs) void services().media.player.seek(startMs);
  lock(draft.id);
  appStore.setState({ view: 'editor' });
  document.title = `${draft.name} - OpenCut`;
  if (location.hash !== `#/p/${draft.id}`) history.pushState(null, '', `#/p/${draft.id}`);
}

/** startMs 为打开后播放头的位置 */
export async function openProject(id: string, startMs = 0): Promise<boolean> {
  try {
    const draft = await services().projects.load(id);
    if (!draft) { toast.error('草稿不存在或已被删除'); return false; }
    activate(draft, startMs);
    return true;
  } catch (error) {
    toast.error(error instanceof DraftLoadError ? error.message : '草稿打开失败');
    return false;
  }
}
export async function createProject(options: { name?: string; ratio?: Canvas['ratio'] } = {}): Promise<void> {
  const now = new Date();
  const name = options.name ?? `${now.getMonth() + 1}月${now.getDate()}日 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const draft = createDraft({ id: newProjectId(), name, createdAtMs: Date.now(), ...(options.ratio ? { ratio: options.ratio } : {}) });
  await services().projects.save(draft);
  activate(draft);
}
/** 用草稿时间线中间位置附近的画面更新首页封面；自定义封面优先 */
async function updateCover(draft: Draft): Promise<void> {
  const blob = await captureCover(draft, 360).catch(() => null);
  if (blob) await services().projects.setCover(draft.id, blob);
}
/** 补上缺失或过时的封面：直接关掉标签页时来不及生成。逐个进行，isActive 变假即停 */
export async function refreshCovers(isActive: () => boolean, onUpdate: () => void): Promise<void> {
  const { projects } = services();
  for (const meta of await projects.list()) {
    if (!meta.durationMs || meta.coverAtMs === meta.updatedAtMs) continue;
    const draft = isActive() ? await projects.load(meta.id).catch(() => null) : null;
    if (!isActive()) return;
    if (draft) { await updateCover(draft); onUpdate(); }
  }
}
export async function closeProject(): Promise<void> {
  cancelPreview();
  services().media.player.pause();
  const draft = editor.draft;
  await saveNow();
  await updateCover(draft);
  releaseLock?.(); releaseLock = null;
  editorStore.setState({ projectId: null });
  appStore.setState({ view: 'home' });
  document.title = 'OpenCut';
  if (location.hash) history.pushState(null, '', location.pathname);
}
/** 按地址栏打开首页或草稿 */
export async function openFromLocation(): Promise<void> {
  const id = /^#\/p\/([\w-]+)/.exec(location.hash)?.[1];
  if (id && id === editorStore.getState().projectId) return;
  if (editorStore.getState().projectId) await saveNow();
  if (!id || !(await openProject(id))) { editorStore.setState({ projectId: null }); appStore.setState({ view: 'home' }); }
}

/** 导出/导入草稿 JSON（不含素材文件；素材按指纹自动对应本机已有文件） */
export const exportDraftJson = (draft: Draft): Blob => new Blob([serializeDraft(draft, true)], { type: 'application/json' });
export async function importDraftJson(file: Blob): Promise<void> {
  try {
    const draft = { ...parseDraft(await file.text()), id: newProjectId() };
    await services().projects.save(draft);
    activate(draft);
  } catch (error) { toast.error(error instanceof DraftLoadError ? error.message : '无法读取该草稿文件'); }
}
