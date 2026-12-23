import type { Clip } from '@opencut/core';
import type { ActionDef, ActionPlacement, AppRegistry, InspectorTabDef, PanelDef, RegionMap, SidePanelDef, TopBarItemDef } from '@/contracts';

const regions: Partial<RegionMap> = {};
const panels: PanelDef[] = [];
const inspectorTabs: InspectorTabDef[] = [];
const topBarItems: TopBarItemDef[] = [];
const sidePanels: SidePanelDef[] = [];
const actionMap = new Map<string, ActionDef>();

function insert<T extends { id: string; order?: number }>(list: T[], def: T): void {
  if (list.some((x) => x.id === def.id)) throw new Error(`重复登记: ${def.id}`);
  list.push(def);
  list.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}
export const registry: AppRegistry = {
  region(name, component) { regions[name] = component; },
  panel: (def) => insert(panels, def),
  inspectorTab: (def) => insert(inspectorTabs, def),
  topBarItem: (def) => insert(topBarItems, def),
  sidePanel: (def) => insert(sidePanels, def),
  actions(defs) {
    for (const def of defs) {
      if (actionMap.has(def.id)) throw new Error(`重复登记动作: ${def.id}`);
      actionMap.set(def.id, def);
    }
  },
};

export function region<K extends keyof RegionMap>(name: K): RegionMap[K] {
  const component = regions[name];
  if (!component) throw new Error(`区域 ${name} 没有登记组件`);
  return component;
}
export const getPanels = (): readonly PanelDef[] => panels;
export const getInspectorTabs = (clips: readonly Clip[]): InspectorTabDef[] => (clips.length ? inspectorTabs.filter((t) => t.appliesTo(clips)) : []);
export const getTopBarItems = (): readonly TopBarItemDef[] => topBarItems;
export const getSidePanels = (): readonly SidePanelDef[] => sidePanels;
export const getAction = (id: string): ActionDef | undefined => actionMap.get(id);
export const allActions = (): ActionDef[] => [...actionMap.values()];
/** 某位置的动作，已去掉不可见项，按 group、order 排列 */
export function actionsFor(placement: ActionPlacement): ActionDef[] {
  const groups = [...new Set([...actionMap.values()].map((a) => a.group))];
  return [...actionMap.values()].filter((a) => a.placements?.includes(placement) && (a.visible?.() ?? true))
    .sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || (a.order ?? 0) - (b.order ?? 0));
}
/** 按 ID 触发动作；不可用时返回 false */
export function runAction(id: string): boolean {
  const action = actionMap.get(id);
  if (!action || action.enabled?.() === false || action.visible?.() === false) return false;
  void action.run();
  return true;
}
