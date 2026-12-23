import { appStore } from './app-store.ts';
import { allActions } from './registry.ts';

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
const SYMBOLS: Record<string, string> = isMac
  ? { Mod: '⌘', Ctrl: '⌃', Alt: '⌥', Shift: '⇧' } : { Mod: 'Ctrl', Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Shift' };
const KEY_NAMES: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Space: '空格', Delete: isMac ? '⌦' : 'Del', Backspace: isMac ? '⌫' : '退格', Enter: '回车', Escape: 'Esc', Equal: '+', Minus: '-', Slash: '/', Backslash: '\\', Backquote: '`', Comma: ',', Period: '.', BracketLeft: '[', BracketRight: ']' };

/** 'Mod+Shift+Z' → '⌘⇧Z' 或 'Ctrl+Shift+Z' */
export function formatKeys(combo: string): string {
  return combo.split('+').map((k) => SYMBOLS[k] ?? KEY_NAMES[k] ?? k).join(isMac ? '' : '+');
}

/** 把按键事件规范为 'Mod+Shift+Z'。字母与数字按物理键位识别，不受输入法与 Shift 影响 */
export function comboOf(e: KeyboardEvent): string {
  const mods: string[] = [];
  if (isMac ? e.metaKey : e.ctrlKey) mods.push('Mod');
  if (isMac && e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : e.code || e.key;
  return [...mods, key].join('+');
}
const canonical = (combo: string) => {
  const parts = combo.split('+'), key = parts.pop()!;
  return [...['Mod', 'Ctrl', 'Alt', 'Shift'].filter((m) => parts.includes(m)), key].join('+');
};

export function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.isContentEditable || target.matches('input:not([type=range]):not([type=checkbox]):not([type=button]), textarea, select'));
}

export function installShortcuts(): () => void {
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || isTyping(e.target) || appStore.getState().view !== 'editor') return;
    // 对话框打开时只由对话框自己处理按键
    if (document.querySelector('[role=dialog][aria-modal=true]')) return;
    const combo = comboOf(e);
    for (const action of allActions()) {
      if (!action.keys?.some((k) => canonical(k) === combo)) continue;
      e.preventDefault();
      if (action.enabled?.() !== false && action.visible?.() !== false) { void action.run(); return; }
    }
  };
  window.addEventListener('keydown', onKeyDown);
  return () => window.removeEventListener('keydown', onKeyDown);
}
