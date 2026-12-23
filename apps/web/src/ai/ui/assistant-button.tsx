import { Sparkles } from 'lucide-react';
import { formatKeys } from '@/app/shortcuts.ts';
import { useUi } from '@/store';
import { Tooltip } from '@/ui';
import { PANEL_ID, togglePanel } from './panel-store.ts';
import css from './ai.module.css';

export function AssistantButton() {
  const open = useUi((s) => s.sidePanel === PANEL_ID);
  return <Tooltip text="AI 助手" keys={formatKeys('Mod+K')}><button type="button" className={css.launch} aria-label="AI 助手" aria-pressed={open} onClick={togglePanel}><Sparkles size={14} />AI 助手</button></Tooltip>;
}
