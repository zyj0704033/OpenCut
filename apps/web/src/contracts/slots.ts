import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Clip } from '@opencut/core';
import type { ContentRenderer, MatteProvider, RenderEngine } from './render.ts';
import type { MediaEngine } from './media.ts';
import type { FaceProvider, ObjectTracker } from './motion.ts';
import type { AssetFiles, ProjectStore } from './storage.ts';

/** 左侧资源面板的一个标签页 */
export interface PanelDef { id: string; title: string; icon: LucideIcon; order: number; component: ComponentType }

/** 右侧属性面板的一个标签页。appliesTo 收到当前选中的片段（可能多个，已按时间线顺序），返回 true 才显示 */
export interface InspectorTabDef { id: string; title: string; order: number; appliesTo(clips: readonly Clip[]): boolean; component: ComponentType<{ clips: readonly Clip[] }> }

/** 顶栏附加按钮，排在导出按钮左侧 */
export interface TopBarItemDef { id: string; order: number; component: ComponentType }

/** 最右侧可开合的整列面板，如 AI 助手。由 uiStore.sidePanel 控制 */
export interface SidePanelDef { id: string; title: string; icon: LucideIcon; width: number; component: ComponentType }

/** 固定区域的组件，由所属区域在 register 中登记 */
export interface RegionMap { home: ComponentType; topBar: ComponentType; player: ComponentType; inspector: ComponentType; timeline: ComponentType; arena: ComponentType }

/** 动作会出现的菜单/工具栏位置 */
export type ActionPlacement = 'clipMenu' | 'timelineMenu' | 'timelineToolbar' | 'assetMenu' | 'playerMenu' | 'appMenu';
/** 统一的用户动作：快捷键、右键菜单、工具栏、快捷键列表都由它生成 */
export interface ActionDef {
  id: string;
  title: string;
  icon?: LucideIcon;
  /** 如 'Mod+B'、'Space'、'Shift+ArrowLeft'；Mod 在 Mac 为 ⌘，其他为 Ctrl */
  keys?: string[];
  /** 快捷键列表与菜单分组名 */
  group: string;
  order?: number;
  placements?: ActionPlacement[];
  /** 不满足时菜单中置灰、快捷键不触发 */
  enabled?(): boolean;
  /** 不满足时完全不显示 */
  visible?(): boolean;
  /** 开关类动作的当前状态 */
  checked?(): boolean;
  run(): void | Promise<void>;
}

export interface AppServices {
  render: RenderEngine;
  media: MediaEngine;
  content: ContentRenderer;
  mattes: MatteProvider;
  faces: FaceProvider;
  tracker: ObjectTracker;
  files: AssetFiles;
  projects: ProjectStore;
}
/** 各区域 register(app) 收到的登记入口 */
export interface AppRegistry {
  region<K extends keyof RegionMap>(name: K, component: RegionMap[K]): void;
  panel(def: PanelDef): void;
  inspectorTab(def: InspectorTabDef): void;
  topBarItem(def: TopBarItemDef): void;
  sidePanel(def: SidePanelDef): void;
  actions(defs: ActionDef[]): void;
}
