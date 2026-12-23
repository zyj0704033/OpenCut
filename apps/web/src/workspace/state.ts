import type { ColorAdjust } from '@opencut/core';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_EXPORT, type ExportPrefs } from './lib/export-plan.ts';

export type AdjustPage = 'basic' | 'hsl' | 'curves' | 'wheels';
export type VisualPage = 'basic' | 'cutout' | 'mask' | 'background';
/** 从画面取色：onPreview 随指针变化，onPick 点击确定；取消时 onCancel */
export interface ColorPick { onPick(hex: string): void; onCancel(): void }

/** 工作区的临时状态，刷新即忘 */
export interface SessionState {
  visualPage: VisualPage;
  adjustPage: AdjustPage;
  /** 正在画布上直接编辑的文字片段 */
  editingTextId: string | null;
  colorPick: ColorPick | null;
  /** 允许在画布上非等比拉伸 */
  freeScale: boolean;
  /** 预览缩放：null 为适应窗口，数值为画布像素对应的屏幕像素 */
  zoom: number | null;
  pan: { x: number; y: number };
  /** 素材监看时选取的入点、出点 */
  range: { assetId: string; inMs: number; outMs: number } | null;
}
export const sessionStore = create<SessionState>(() => ({ visualPage: 'basic', adjustPage: 'basic', editingTextId: null, colorPick: null, freeScale: false, zoom: null, pan: { x: 0, y: 0 }, range: null }));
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
}
export const prefsStore = create<PrefsState>()(persist((): PrefsState => ({
  mediaView: 'grid', mediaSort: 'added', homeView: 'grid', homeSort: 'updated', guideGrid: false, safeArea: false, smoothPreview: false, exportPrefs: DEFAULT_EXPORT, colorPresets: [],
}), { name: 'opencut-workspace', version: 1 }));
export const usePrefs = prefsStore;
