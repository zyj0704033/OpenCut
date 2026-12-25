import { DraftLoadError, createDraft, type Canvas, type Draft } from '@opencut/core';
import { newProjectId } from '@/storage/projects.ts';
import { cancelPreview, editor, editorStore, openDraft } from '@/store';
import { confirmDialog } from '@/ui/dialog.tsx';
import { toast } from '@/ui/toast.tsx';
import { appStore } from './app-store.ts';
import { embed } from './embed.ts';
import { captureCover } from './capture.ts';
import { installOwnership, ownDraft, owns, releaseDraft } from './ownership.ts';
import { services } from './services.ts';

const SAVE_DELAY_MS = 400, RETRY_MS = 5000, RETRY_MAX_MS = 60_000;
let timer: ReturnType<typeof setTimeout> | null = null;
/** 依次写入；结果为最近一次写入是否成功 */
let saving: Promise<boolean> = Promise.resolve(true);
let written: Draft | null = null;
let failures = 0;

const schedule = (ms: number): void => { if (timer) clearTimeout(timer); timer = setTimeout(() => void saveNow(), ms); };
const unschedule = (): void => { if (timer) { clearTimeout(timer); timer = null; } };

/** 立即把当前草稿写入存储，返回是否已安全保存。以最后一次交给存储的版本判断是否还有改动 */
export function saveNow(): Promise<boolean> {
  unschedule();
  const draft = editor.draft, { projectId } = editorStore.getState();
  // 编辑权已被别的窗口接手时不能再写，否则会盖掉那边的内容
  if (!projectId || !owns(projectId)) return saving;
  const settle = (state: 'saved' | 'error') => { if (editor.draft === draft) editorStore.setState({ saveState: state }); };
  if (draft === written) return saving.then((ok) => { if (ok && draft === written) settle('saved'); return ok; });
  written = draft;
  editorStore.setState({ saveState: 'saving' });
  saving = saving.then(() => services().projects.save(draft)).then(() => { failures = 0; settle('saved'); return true; }, (error: unknown) => {
    if (written === draft) written = null;
    editorStore.setState({ saveState: 'error' });
    // 只提示第一次，之后在后台越来越慢地重试
    if (!failures) toast.error(error instanceof DOMException && error.name === 'QuotaExceededError' ? '磁盘空间不足，草稿未能保存。清理空间后会自动重试' : '草稿保存失败，正在自动重试');
    if (!timer) schedule(Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** failures++));
    return false;
  });
  return saving;
}

/** 草稿变化后自动保存；关闭或切走页面时立即保存 */
export function installAutosave(): void {
  editor.subscribe((_draft, event) => {
    if (event.type === 'load') return;
    if (editorStore.getState().saveState !== 'saving') editorStore.setState({ saveState: 'saving' });
    schedule(SAVE_DELAY_MS);
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void saveNow(); });
  window.addEventListener('beforeunload', (e) => {
    const { projectId, saveState } = editorStore.getState();
    if (projectId && saveState !== 'saved') { void saveNow(); e.preventDefault(); }
  });
  installOwnership({
    async yield() {
      const { name } = editor.draft;
      if (!(await settleDraft())) return false;
      await showHome();
      notice(`「${name}」已在另一个窗口继续编辑，这里的改动都已保存`);
      return true;
    },
    lost() {
      unschedule();
      const { name } = editor.draft;
      void showHome();
      notice(`「${name}」已在另一个窗口打开，本窗口停止编辑`);
    },
  });
}

/** 此刻用户多半在看另一个窗口，提示要一直留到他回来 */
const notice = (text: string): void => toast.info(text, { durationMs: 24 * 3600_000, action: { label: '知道了', run: () => undefined } });

/** 停下手头的预览与播放，把草稿存到不再有新改动为止 */
async function settleDraft(): Promise<boolean> {
  services().media.player.pause();
  for (;;) {
    if (editorStore.getState().previewing) cancelPreview();
    const { draft } = editor, ok = await saveNow();
    if (!ok || editor.draft === draft) return ok;
  }
}
/** 离开当前草稿之前保存；存不下来时由用户决定，返回 false 表示留下 */
async function leaveDraft(): Promise<boolean> {
  if (!editorStore.getState().projectId) return true;
  if (!(await settleDraft()) && !(await confirmDialog({
    title: '草稿还没有保存成功', danger: true, confirm: '放弃改动并离开',
    message: '现在离开会丢失最近的改动。可以先清理磁盘空间再试，或从左上角菜单导出工程文件作为备份。',
  }))) return false;
  unschedule(); failures = 0;
  return true;
}
const goTo = (hash: string): void => { if (location.hash !== hash) history.pushState(null, '', hash || `${location.pathname}${location.search}`); };
const showHome = (): Promise<void> => showPage('home');
async function showPage(view: 'home' | 'arena', arenaPath = ''): Promise<void> {
  editorStore.setState({ projectId: null });
  appStore.setState({ view, arenaPath });
  document.title = view === 'arena' ? 'Agent 评测 - OpenCut' : 'OpenCut';
  goTo(view === 'arena' ? `#/arena${arenaPath && `/${arenaPath}`}` : '');
  await releaseDraft();
}
function activate(draft: Draft, startMs = 0): void {
  written = draft;
  openDraft(draft);
  if (startMs) void services().media.player.seek(startMs);
  appStore.setState({ view: 'editor' });
  document.title = `${draft.name} - OpenCut`;
  goTo(`#/p/${draft.id}`);
}

const askTakeover = (): Promise<boolean> => confirmDialog({ title: '草稿正在另一个窗口中编辑', message: '同一个草稿一次只能在一个窗口里编辑。在这里继续时，另一个窗口会先保存再退出。', confirm: '在此窗口继续编辑' });
/** startMs 为打开后播放头的位置 */
export async function openProject(id: string, startMs = 0): Promise<boolean> {
  if (!(await leaveDraft())) return false;
  // 回看不修改，不必占用编辑权
  const right = embed === 'view' ? 'ok' : await ownDraft(id, askTakeover);
  if (right === 'refused') toast.error('另一个窗口里还有没保存成功的改动，请先到那边处理');
  if (right !== 'ok') return giveUp();
  try {
    const draft = await services().projects.load(id);
    if (draft) { activate(draft, startMs); return true; }
    toast.error('草稿不存在或已被删除');
  } catch (error) { toast.error(error instanceof DraftLoadError ? error.message : '草稿打开失败'); }
  return giveUp();
}
/** 没打开成：原来的草稿已保存并让出编辑权，不能留在界面上继续改 */
async function giveUp(): Promise<false> {
  await releaseDraft();
  if (editorStore.getState().projectId) await showHome();
  return false;
}
export async function createProject(options: { name?: string; ratio?: Canvas['ratio'] } = {}): Promise<boolean> {
  if (!(await leaveDraft())) return false;
  const now = new Date();
  const name = options.name ?? `${now.getMonth() + 1}月${now.getDate()}日 ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const draft = createDraft({ id: newProjectId(), name, createdAtMs: Date.now(), ...(options.ratio ? { ratio: options.ratio } : {}) });
  try { await services().projects.save(draft); } catch (error) {
    toast.error(error instanceof DOMException && error.name === 'QuotaExceededError' ? '磁盘空间不足，无法新建草稿' : '无法新建草稿');
    return false;
  }
  await ownDraft(draft.id, askTakeover);
  activate(draft);
  return true;
}
/** 用草稿时间线中间位置附近的画面更新首页封面；自定义封面优先 */
async function updateCover(draft: Draft): Promise<void> {
  const blob = await captureCover(draft, 360).catch(() => null);
  if (blob) await services().projects.setCover(draft.id, blob);
}
/** 更新缺失或过时的封面，由首页调用，因此离开编辑器不必等画面渲染。逐个进行，isActive 变假即停 */
export async function refreshCovers(isActive: () => boolean, onUpdate: () => void): Promise<void> {
  const { projects } = services();
  for (const meta of await projects.list()) {
    if (!meta.durationMs || meta.coverAtMs === meta.updatedAtMs) continue;
    const draft = isActive() ? await projects.load(meta.id).catch(() => null) : null;
    if (!isActive()) return;
    if (draft) { await updateCover(draft); onUpdate(); }
  }
}
export async function closeProject(): Promise<boolean> {
  if (!(await leaveDraft())) return false;
  await showHome();
  return true;
}
/** 打开评测页，或在页内换位置；path 为 #/arena/ 之后的部分 */
export async function openArena(path = ''): Promise<boolean> {
  if (!(await leaveDraft())) return false;
  await showPage('arena', path);
  return true;
}
/** 按地址栏打开首页、评测或草稿。浏览器的前进后退与界面按钮走同一套离开步骤 */
export async function openFromLocation(): Promise<void> {
  const id = /^#\/p\/([\w-]+)/.exec(location.hash)?.[1], arena = /^#\/arena(?:\/(.*))?$/.exec(location.hash), open = editorStore.getState().projectId;
  if (id && id === open) return;
  if (id ? await openProject(id) : await (arena ? openArena(arena[1]) : closeProject())) return;
  // 没打开新的草稿：原来的草稿还在（没有保存成功而留下）时，把地址改回去
  const still = editorStore.getState().projectId;
  if (still && owns(still)) history.pushState(null, '', `#/p/${still}`); else await showHome();
}
