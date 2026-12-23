import { call, type Asset, type RawCall } from '@opencut/core';
import { createProject, saveNow } from '@/app/projects.ts';
import { services } from '@/app/services.ts';
import { clearSelection, dispatchAll, editor } from '@/store';
import { toast } from '@/ui/toast.tsx';
import { FontLibrary } from '../text/fonts.ts';
import { buildProjectCalls, templateSize } from './build.ts';
import { drawPlaceholder } from './placeholder.ts';
import type { ProjectTemplate } from './templates.ts';

/** 套用模板。assetIds 与槽位对应，缺的用占位图；fresh 时新建草稿 */
export async function applyProjectTemplate(t: ProjectTemplate, assetIds: readonly (string | null)[], options: { fresh?: boolean } = {}): Promise<boolean> {
  const picked = t.slots.map((_, i) => { const id = assetIds[i]; return id ? editor.draft.assets[id] ?? null : null; });
  if (options.fresh) { await saveNow(); await createProject({ name: t.name, ratio: t.ratio }); }
  const { files } = services(), size = templateSize(t), adds: RawCall[] = [];
  if (picked.some((a) => !a)) await new FontLibrary(null).load([{ fontId: 'font_sans', text: `${t.slots.map((s) => s.label).join('')}替换为你的素材` }], null);
  for (const [i, asset] of picked.entries()) {
    if (asset) { if (options.fresh) { const { id: _, ...rest } = asset; adds.push(call('add_asset', rest)); } continue; }
    const canvas = new OffscreenCanvas(size.width, size.height); drawPlaceholder(canvas.getContext('2d')!, size.width, size.height, t, i);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.86 }), key = await files.put(blob);
    adds.push(call('add_asset', { type: 'image', name: `${t.slots[i]!.label}（占位）`, source: { kind: 'file', key }, mimeType: 'image/jpeg', sizeBytes: blob.size, width: size.width, height: size.height, folder: '模板占位', addedAtMs: Date.now() }));
  }
  // 先登记素材得到真实 ID，再与模板命令合成一次提交，撤销一步即可全部收回
  const trial = editor.run(adds, { dryRun: true });
  if (!trial.ok) { toast.error(trial.error.message); return false; }
  let next = 0;
  const media = picked.map((asset): Asset => (asset && !options.fresh ? asset : trial.draft.assets[(trial.results[next++] as { assetId: string }).assetId]!));
  const r = dispatchAll([...adds, ...shift(buildProjectCalls(t, trial.draft, media), adds.length)], { label: `套用模板「${t.name}」` });
  if (!r.ok) return false;
  clearSelection();
  void services().media.player.seek(0);
  return true;
}
/** 命令里的 $n 引用整体后移 */
function shift(calls: RawCall[], by: number): RawCall[] {
  return by ? (JSON.parse(JSON.stringify(calls).replace(/"\$(\d+)\./g, (_, n: string) => `"$${Number(n) + by}.`)) as RawCall[]) : calls;
}
