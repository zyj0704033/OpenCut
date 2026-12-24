import type { ColorAdjust } from '@opencut/core';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_EXPORT, type ExportPrefs } from './lib/export-plan.ts';

export type AdjustPage = 'basic' | 'hsl' | 'curves' | 'wheels';
export type VisualPage = 'basic' | 'cutout' | 'mask' | 'beauty' | 'background';
/** 从画面取色：onPreview 随指针变化，onPick 点击确定；取消时 onCancel */
export interface ColorPick { onPick(hex: string): void; onCancel(): void }

/** 归一化到素材显示画面 0..1 的目标框，见 contracts/motion.ts */
type TargetBox = import('@/contracts').TargetBox;
/** 正在画布上框选或跟踪目标 */
export interface Targeting {
  /** 要跟随目标的片段；maskId 非空时是它的某个蒙版 */
  clipId: string; maskId: string | null;
  /** 重新跟踪已有目标时给出 */
  motionId: string | null;
  /** 跟踪进行中的进度；null 为仍在框选 */
  progress: number | null;
  /** 跟踪中目标此刻的位置，以及画面所在的片段 */
  live: { hostId: string; box: TargetBox; sourceMs: number } | null;
}
/** 工作区的临时状态，刷新即忘 */
export interface SessionState {
  visualPage: VisualPage;
  adjustPage: AdjustPage;
  /** 正在画布上直接编辑的文字片段 */
  editingTextId: string | null;
  colorPick: ColorPick | null;
  /** 正在调整的蒙版；不属于当前片段时取其第一个 */
  maskId: string | null;
  targeting: Targeting | null;
  /** 允许在画布上非等比拉伸 */
  freeScale: boolean;
  /** 预览缩放：null 为适应窗口，数值为画布像素对应的屏幕像素 */
  zoom: number | null;
  pan: { x: number; y: number };
  /** 素材监看时选取的入点、出点 */
  range: { assetId: string; inMs: number; outMs: number } | null;
}
export const sessionStore = create<SessionState>(() => ({ visualPage: 'basic', adjustPage: 'basic', editingTextId: null, colorPick: null, maskId: null, targeting: null, freeScale: false, zoom: null, pan: { x: 0, y: 0 }, range: null }));
export const useSession = sessionStore;

export type ColorPreset = Omit<ColorAdjust, 'lut'>;
export type MediaSort = 'added' | 'name' | 'duration' | 'type';
/** 工作区偏好，保存在本机 */
export interface PrefsState {
  mediaView: 'grid' | 'list';
  mediaSort: MediaSort;
  homeView: 'grid' | 'list';
  homeSort: 'updated' | 'created' | 'name';
  guideGrid: boolean;
  safeArea: boolean;
  /** 预览降低清晰度换取流畅，不影响导出 */
  smoothPreview: boolean;
  exportPrefs: ExportPrefs;
  colorPresets: { id: string; name: string; color: ColorPreset }[];
  /** 录音用的麦克风，null 为系统默认 */
  recordDevice: string | null;
  /** 录音时不播放时间线的声音，避免被麦克风录进去 */
  recordQuiet: boolean;
}
export const prefsStore = create<PrefsState>()(persist((): PrefsState => ({
  mediaView: 'grid', mediaSort: 'added', homeView: 'grid', homeSort: 'updated', guideGrid: false, safeArea: false, smoothPreview: false, exportPrefs: DEFAULT_EXPORT, colorPresets: [], recordDevice: null, recordQuiet: true,
}), { name: 'opencut-workspace', version: 1 }));
export const usePrefs = prefsStore;
