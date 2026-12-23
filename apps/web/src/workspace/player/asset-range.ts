import type { Asset } from '@opencut/core';
import { editorStore, playbackStore } from '@/store';
import { sessionStore } from '../state.ts';

/** 正在监看的有时长的素材 */
export const watchedAsset = (): Asset | null => {
  const { monitor, draft } = editorStore.getState(), asset = monitor.kind === 'asset' ? draft.assets[monitor.assetId] : undefined;
  return asset?.durationMs ? asset : null;
};
/** 素材监看时选取的区间，缺省为整段 */
export const rangeOf = (asset: Asset, range = sessionStore.getState().range): { inMs: number; outMs: number } =>
  range?.assetId === asset.id ? range : { inMs: 0, outMs: asset.durationMs };
/** 设置区间，至少留一帧 */
export function setRange(asset: Asset, patch: { inMs?: number; outMs?: number }): void {
  const now = rangeOf(asset), frame = 1000 / editorStore.getState().draft.canvas.fps;
  let inMs = Math.max(0, patch.inMs ?? now.inMs), outMs = Math.min(asset.durationMs, patch.outMs ?? now.outMs);
  // 越过另一端时把它推到头，而不是拒绝操作
  if (outMs - inMs < frame) { if (patch.inMs !== undefined) { inMs = Math.min(inMs, asset.durationMs - frame); outMs = asset.durationMs; } else { outMs = Math.max(outMs, frame); inMs = 0; } }
  sessionStore.setState({ range: { assetId: asset.id, inMs, outMs } });
}
export const markIn = (): void => { const a = watchedAsset(); if (a) setRange(a, { inMs: playbackStore.getState().timeMs }); };
export const markOut = (): void => { const a = watchedAsset(); if (a) setRange(a, { outMs: playbackStore.getState().timeMs }); };
