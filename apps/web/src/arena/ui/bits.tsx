import { Check, Copy } from 'lucide-react';
import { useState } from 'react';
import { Button, toast } from '@/ui';
import css from './arena.module.css';

export function CopyBox({ label, text }: { label: string; text: string }) {
  const [done, setDone] = useState(false);
  const copy = () => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => toast.error('没能复制，请手动选中文字')); };
  return <div className={css.copy}><code tabIndex={0}>{text}</code><Button size="s" icon={done ? Check : Copy} aria-label={`复制${label}`} onClick={copy}>{done ? '已复制' : '复制'}</Button></div>;
}
export const problemText = (error: unknown): string => (error instanceof Error ? error.message : String(error));
