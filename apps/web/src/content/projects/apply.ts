import { call, catalog, executeCommands, type Asset, type Draft, type RawCall } from '@opencut/core';
import { seekTimeline } from '@/app/seek.ts';
import { createProject, saveNow } from '@/app/projects.ts';
import { services } from '@/app/services.ts';
import { clearSelection, dispatchAll, editor } from '@/store';
import { FontLibrary } from '../text/fonts.ts';
import { buildProjectCalls, templateSize } from './build.ts';
import { drawPlaceholder } from './placeholder.ts';
import type { ProjectTemplate } from './templates.ts';

/** 生成套用模板的整批命令。media 与槽位对应，null 用占位图；没有登记在草稿里的素材（carry）会一并登记 */
export async function templateCalls(t: ProjectTemplate, draft: Draft, media: readonly (Asset | null)[], carry = false): Promise<RawCall[]> {
  const { files } = services(), size = templateSize(t), adds: RawCall[] = [];
  if (media.some((a) => !a)) await new FontLibrary(null).load([{ fontId: 'font_sans', text: `${t.slots.map((s) => s.label).join('')}替换为你的素材` }], null);
  for (const [i, asset] of media.entries()) {
    if (asset) { if (carry) { const { id: _, ...rest } = asset; adds.push(call('add_asset', rest)); } continue; }
    const canvas = new OffscreenCanvas(size.width, size.height); drawPlaceholder(canvas.getContext('2d')!, size.width, size.height, t, i);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 }), key = await files.put(blob);
    adds.push(call('add_asset', { type: 'image', name: `${t.slots[i]!.label}（占位）`, source: { kind: 'file', key }, mimeType: 'image/jpeg', sizeBytes: blob.size, width: size.width, height: size.height, folder: '模板占位', addedAtMs: Date.now() }));
  }
  // 先试登记素材得到真实 ID，再与模板命令合成一次提交，撤销一步即可全部收回
  const trial = executeCommands(draft, adds, catalog);
  if (!trial.ok) throw new Error(trial.error.message);
  let next = 0;
  const ready = media.map((asset): Asset => (asset && !carry ? asset : trial.draft.assets[(trial.results[next++] as { assetId: string }).assetId]!));
  return [...adds, ...shift(buildProjectCalls(t, trial.draft, ready), adds.length)];
}
/** 套用模板。assetIds 与槽位对应，缺的用占位图；fresh 时新建草稿 */
export async function applyProjectTemplate(t: ProjectTemplate, assetIds: readonly (string | null)[], options: { fresh?: boolean } = {}): Promise<boolean> {
  const picked = t.slots.map((_, i) => { const id = assetIds[i]; return id ? editor.draft.assets[id] ?? null : null; });
  if (options.fresh) { await saveNow(); await createProject({ name: t.name, ratio: t.ratio }); }
  const r = dispatchAll(await templateCalls(t, editor.draft, picked, options.fresh), { label: `套用模板「${t.name}」` });
  if (!r.ok) return false;
  clearSelection();
  void seekTimeline(0);
  return true;
}
/** 命令里的 $n 引用整体后移 */
function shift(calls: RawCall[], by: number): RawCall[] {
  return by ? (JSON.parse(JSON.stringify(calls).replace(/"\$(\d+)\./g, (_, n: string) => `"$${Number(n) + by}.`)) as RawCall[]) : calls;
}
