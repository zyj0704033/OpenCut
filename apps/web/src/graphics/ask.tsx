import { clipEnd, findClip, formatSeconds, getSequence, sequenceDuration, timelineSpeech, type Clip } from '@opencut/core';
import { Check, Copy } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { liveStore } from '@/ai/live/store.ts';
import { editor, editorStore, headTime } from '@/store';
import { Button, Dialog, TextArea, openDialog, toast } from '@/ui';
import css from './graphics.module.css';

/** 复制给 Claude Code 或 Codex 的话：说清是哪份草稿、哪一段、该怎么做，最后是用户想要的效果 */
const compose = (task: string, wish: string): string => {
  const { info } = liveStore.getState(), slash = info?.windows ? '\\' : '/', guide = info ? `操作方法见 ${info.root.replace(/[\\/]$/, '')}${slash}AGENTS.md。` : '';
  return `${task}${guide}我想要：${wish.trim()}`;
};
const draftName = () => { const { id, name } = editor.draft; return `草稿「${name}」（编号 ${id}）`; };

export interface GraphicSpot { fromMs: number; toMs: number; text: string }
const LONG = 15_000, DEFAULT = 5000;
/** 动效做在哪一段：选中的内容；没选或选得太长时，取播放头处正在说的那句话 */
export function graphicSpot(): GraphicSpot {
  const { draft } = editor, { sequenceId, selectedClipIds } = editorStore.getState(), total = sequenceDuration(getSequence(draft, sequenceId)!), clips = selectedClipIds.flatMap((id) => { const f = findClip(draft, id); return f?.sequenceId === sequenceId ? [f.clip] : []; });
  const { lines } = timelineSpeech(draft, sequenceId), span = clips.length ? { fromMs: Math.min(...clips.map((c) => c.startMs)), toMs: Math.max(...clips.map(clipEnd)) } : { fromMs: 0, toMs: total }, at = Math.min(Math.max(headTime(), span.fromMs), Math.max(span.fromMs, span.toMs - 1));
  const said = (from: number, to: number) => lines.filter((l) => l.endMs > from && l.startMs < to).map((l) => l.text).join('');
  if (clips.length && span.toMs - span.fromMs <= LONG) { const only: Clip | undefined = clips.length === 1 ? clips[0] : undefined; return { ...span, text: (only?.type === 'text' ? only.text.content : said(span.fromMs, span.toMs)).slice(0, 200) }; }
  const line = lines.find((l) => l.startMs <= at && l.endMs > at);
  if (line) return { fromMs: line.startMs, toMs: line.endMs, text: line.text.slice(0, 200) };
  const toMs = Math.min(span.toMs, at + DEFAULT);
  return { fromMs: Math.round(at), toMs: Math.round(Math.max(toMs, at + 1000)), text: '' };
}
export const makePrompt = ({ fromMs, toMs, text }: GraphicSpot, wish: string): string => compose(`用 OpenCut 给${draftName()}做一段动效，放在第 ${Math.round(fromMs)}–${Math.round(toMs)} 毫秒（${formatSeconds(fromMs)}–${formatSeconds(toMs)}）${text ? `，这时说的是「${text}」` : ''}。先看 graphic_guide，再用 graphic_context 看这一段的画面和逐词时间；用 render_graphic 先出静图检查，满意后再放上时间线。别的内容不要动。`, wish);
export const editPrompt = (clipId: string, title: string, wish: string): string => compose(`用 OpenCut 修改${draftName()}里的动效「${title}」（片段 ${clipId}）：先用 open_graphic 取出代码，改好后用 render_graphic 换掉这个片段，别的不要动。`, wish);

/** 说出想法，复制成给 Agent 的话。完整的话平时收起 */
export function WishBox({ label, placeholder, examples = [], initial = '', prompt, autoFocus }: { label: string; placeholder: string; examples?: readonly string[]; initial?: string; prompt(wish: string): string; autoFocus?: boolean }) {
  const [wish, setWish] = useState(initial), [done, setDone] = useState(false), [open, setOpen] = useState(false), text = prompt(wish);
  const copy = () => { void navigator.clipboard.writeText(text).then(() => { setDone(true); toast.success('已复制，发给 Claude Code 或 Codex 就行'); setTimeout(() => setDone(false), 2000); }, () => { setOpen(true); toast.error('没能复制，请手动选中下面的文字'); }); };
  return (
    <div className={css.wish}>
      <TextArea aria-label={label} placeholder={placeholder} rows={2} value={wish} autoFocus={autoFocus} onChange={(e) => setWish(e.target.value)} />
      {examples.length > 0 && <div className={css.examples}>{examples.map((e) => <button key={e} type="button" onClick={() => setWish(e)}>{e}</button>)}</div>}
      <div className={css.wishFoot}><button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? '收起完整内容' : '查看完整内容'}</button><Button size="s" variant={wish.trim() ? 'primary' : 'default'} icon={done ? Check : Copy} onClick={copy}>{done ? '已复制' : '复制给 Agent'}</Button></div>
      {open && <code>{text}</code>}
    </div>
  );
}

export const GRAPHIC_IDEAS = ['把这句话里的数字做成图表', '圈出画面里正在说的东西，跟着它走', '给这一段做个章节标题', '让最关键的那个词在说出口时砸在画面上'] as const;
function MakeDialog({ spot, initial, onClose }: { spot: GraphicSpot; initial: string; onClose(): void }) {
  const Line = ({ children }: { children: ReactNode }) => <p className={css.spot}>{children}</p>;
  return (
    <Dialog title="让 Agent 做动效" width={480} onClose={onClose}>
      <Line><b>{formatSeconds(spot.fromMs)}–{formatSeconds(spot.toMs)}</b>{spot.text && <q>{spot.text}</q>}</Line>
      <WishBox autoFocus label="想要的效果" placeholder="说说想看到什么画面，越具体越好" examples={GRAPHIC_IDEAS} initial={initial} prompt={(wish) => makePrompt(spot, wish)} />
      <p className={css.hint}>Claude Code 或 Codex 会为这一段现写画面，直接放上时间线。之后文字、数据、颜色都能在右侧改。</p>
    </Dialog>
  );
}
export function openMakeGraphic(initial = ''): void {
  if (!sequenceDuration(getSequence(editor.draft, editorStore.getState().sequenceId)!)) { toast.info('先把画面放上时间线'); return; }
  const spot = graphicSpot();
  openDialog((close) => <MakeDialog spot={spot} initial={initial} onClose={close} />);
}
