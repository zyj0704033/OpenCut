import { alignToFrame, call, clipEnd, findClip, getSequence, graphicOf, realignGraphic, type Draft, type Graphic, type RawCall, type RunResult } from '@opencut/core';
import { services } from '@/app/services.ts';
import { dispatchAll, editor, editorStore, headTime } from '@/store';
import { changeGraphic } from './edits.ts';

/** 修改草稿的方式。界面缺省走用户的撤销记录，本地 Agent 传入自己的 */
export type RunCalls = (calls: readonly RawCall[], options: { label?: string }) => RunResult;
const byUser: RunCalls = (calls, options) => dispatchAll(calls, { ...options, silent: true });

/** 画面文件存入素材库，得到登记素材的命令 */
async function store(file: File, graphic: Graphic, name: string, folder = ''): Promise<RawCall & { params: { durationMs: number } }> {
  const { media, files } = services(), { warning: _, ...info } = await media.probe(file, file.name);
  if (info.type !== 'video') throw new Error('渲染结果不是视频');
  return call('add_asset', { ...info, name, folder, source: { kind: 'file', key: await files.put(file) }, addedAtMs: Date.now(), hasAlpha: true, graphic }) as RawCall & { params: { durationMs: number } };
}
function submit(run: RunCalls, calls: readonly RawCall[], label: string): Record<string, unknown>[] {
  const r = run(calls, { label });
  if (!r.ok) throw new Error(r.error.message);
  return r.results as Record<string, unknown>[];
}

/** 放在所有视频画面之上、文字之下 */
function topTrack(draft: Draft, sequenceId: string, atMs: number, durationMs: number): { trackId: string; newTrackIndex?: number } {
  const { tracks } = getSequence(draft, sequenceId)!, at = tracks.findLastIndex((t) => t.type === 'video'), top = tracks[at]!, start = alignToFrame(atMs, draft.canvas.fps);
  if (!top.main && !top.locked && !top.hidden && top.clips.every((c) => clipEnd(c) <= start || c.startMs >= start + durationMs)) return { trackId: top.id };
  return { trackId: 'new', newTrackIndex: at + 1 };
}

export interface GraphicPlacement {
  file: File; graphic: Graphic; name: string;
  /** 缺省为播放头处 */
  atMs?: number;
  /** 换掉这个动效片段，保留位置、大小、动画等 */
  clipId?: string;
  trackId?: string;
  /** 换掉已有片段时，存好文件、写入草稿之前最后确认一次；不该再写入时抛错 */
  confirm?(): void;
}
export interface PlacedGraphic { clipId: string; assetId: string; trackId: string; startMs: number; durationMs: number }
/** 把渲染好的动效存为素材并放上时间线，或换掉已有的片段。对应一步撤销；失败抛错，草稿不变 */
export async function addGraphic({ file, graphic, name, atMs, clipId, trackId, confirm }: GraphicPlacement, { run = byUser }: { run?: RunCalls } = {}): Promise<PlacedGraphic> {
  const { projectId, sequenceId } = editorStore.getState();
  if (clipId !== undefined) {
    const old = findClip(editor.draft, clipId);
    if (!old || !graphicOf(editor.draft, old.clip)) throw new Error(old ? `${clipId} 不是动效片段` : `片段 ${clipId} 不存在`);
    await updateGraphic({ file, graphic, clipIds: [clipId], name, stillWanted: () => { confirm?.(); return [clipId]; } }, run);
    return placed(clipId);
  }
  const asset = await store(file, graphic, name);
  // 存文件要一会儿，其间用户可能换了草稿
  if (editorStore.getState().projectId !== projectId) throw new Error('草稿已经切换，动效没有放上去');
  const { draft } = editor, { canvas } = draft, start = atMs ?? headTime(), fit = Math.min(canvas.width / graphic.width, canvas.height / graphic.height);
  const results = submit(run, [
    asset, call('add_clip', { assetId: '$0.assetId', atMs: start, sequenceId, ...(trackId === undefined ? topTrack(draft, sequenceId, start, asset.params.durationMs) : { trackId }) }),
    // 比画布小的画面按原尺寸摆放，不放大铺满
    ...(fit > 1.001 ? [{ name: 'set_properties', params: { clipIds: ['$1.clipId'], properties: { 'transform.scale': 1 / fit } } }] : []),
  ], `添加动效「${name}」`);
  return placed(String(results[1]!.clipId));
}
function placed(clipId: string): PlacedGraphic {
  const { clip, track } = findClip(editor.draft, clipId)!;
  return { clipId, assetId: 'assetId' in clip ? clip.assetId : '', trackId: track.id, startMs: clip.startMs, durationMs: clip.durationMs };
}

/** 换成重新渲染的画面。clipIds 须是同一段动效；startMs 同时移动片段 */
export async function updateGraphic({ file, graphic, clipIds, name, whole, startMs, label = '更新动效', stillWanted }: { file: File; graphic: Graphic; clipIds: readonly string[]; name?: string; whole?: boolean; startMs?: number; label?: string; /** 存好文件后再确认一次，返回仍要更新的片段 */ stillWanted?(): readonly string[] }, run: RunCalls = byUser): Promise<void> {
  const { projectId } = editorStore.getState(), first = findClip(editor.draft, clipIds[0]!)!.clip, old = 'assetId' in first ? editor.draft.assets[first.assetId] : undefined;
  const asset = await store(file, graphic, name ?? old?.name ?? '动效', old?.folder);
  if (editorStore.getState().projectId !== projectId) throw new Error('草稿已经切换，动效没有更新');
  const ids = stillWanted?.() ?? clipIds;
  if (!ids.length) return;
  submit(run, [asset, ...(startMs === undefined ? [] : [moveCall(ids[0]!, startMs)]), ...ids.map((clipId) => ({ name: 'replace_graphic', params: { clipId, assetId: '$0.assetId', ...(whole ? { whole } : {}) } }))], label);
}
const moveCall = (clipId: string, startMs: number) => call('move_clips', { moves: [{ clipId, startMs }], includeLinked: false });

/** 口播剪辑变动后，让时刻重新对准原来的话。能只移动片段时立即完成，否则排队重新渲染。返回是否需要改动 */
export function realign(clipId: string): boolean {
  const { draft } = editor, found = findClip(draft, clipId), change = found && realignGraphic(draft, found.sequenceId, found.clip);
  if (!found || !change) return false;
  if (Object.keys(change.props).length) changeGraphic([found.clip], change, { label: '重新对齐动效', now: true });
  else if (change.startMs !== undefined) dispatchAll([moveCall(clipId, change.startMs)], { label: '重新对齐动效' });
  return true;
}
