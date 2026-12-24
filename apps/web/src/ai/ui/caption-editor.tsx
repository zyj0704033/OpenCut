import { clipEnd, findClip, formatSeconds, type Clip, type TextClip, type TextStylePatch } from '@opencut/core';
import { CheckCheck, Combine, Download, Languages, Replace, SpellCheck, SquareSplitHorizontal, Trash2 } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { seekTimeline } from '@/app/seek.ts';
import { call, cancelPreview, commitPreview, dispatch, dispatchAll, editorStore, playbackStore, preview, selectClips, useEditor } from '@/store';
import { Button, ColorField, Empty, Field, IconButton, Input, MenuButton, Select, toast } from '@/ui';
import { processLines, type TextTask } from '../assistant/text-tasks.ts';
import { captionGroups, rewriteCaptions, toCue } from '../features/captions.ts';
import { splitCue } from '../lib/segment.ts';
import { formatSubtitles, type SubtitleFormat } from '../lib/subtitles.ts';
import { clipsOf } from '../features/common.ts';
import { runFeature } from '../run.ts';
import { HIGHLIGHTS, highlightOf } from './captions-panel.tsx';
import { InlineJob, useJobRunning } from './job-indicator.tsx';
import css from './ai.module.css';

export const isCaption = (c: Clip): c is TextClip => c.type === 'text' && c.caption !== null;

/** 拆分：切开片段并改两边文字。返回右半条的 ID */
export function splitCaption(clip: TextClip, at: number): string | null {
  const parts = splitCue(toCue(clip), at);
  if (!parts || clip.durationMs < 200) return null;
  const cut = Math.min(clipEnd(clip) - 80, Math.max(clip.startMs + 80, parts[0].endMs));
  const r = dispatchAll([call('split_clips', { clipIds: [clip.id], atMs: cut, sequenceId: editorStore.getState().sequenceId }), call('set_text', { clipId: clip.id, content: parts[0].text }), { name: 'set_text', params: { clipId: '$0.splits.0.rightId', content: parts[1].text } }], { label: '拆分字幕' });
  return r.ok ? (r.results[0] as { splits: { rightId: string }[] }).splits[0]!.rightId : null;
}
/** 整组重建后片段换了 ID：选中同一时刻的那条，编辑面板不会因此关闭 */
function reselect(startMs: number): void {
  const { draft, sequenceId, selectedClipIds } = editorStore.getState();
  if (selectedClipIds.length) return;
  const all = captionGroups(draft, sequenceId).flatMap((g) => g.clips), near = all.sort((a, b) => Math.abs(a.startMs - startMs) - Math.abs(b.startMs - startMs))[0];
  if (!near) return;
  memory.group = near.caption!.groupId;
  selectClips([near.id]);
}
const joiner = (a: string, b: string) => (/[\u3000-\u9fff]$/.test(a) || /^[\u3000-\u9fff]/.test(b) ? '' : ' ');
export function mergeCaptions(a: TextClip, b: TextClip): boolean {
  return dispatch('merge_captions', { clipIds: [a.id, b.id], separator: joiner(a.text.content, b.text.content) }, { label: '合并字幕' }).ok;
}
/** 换选中的字幕时属性面板会重建本组件：记住光标、滚动位置和查找内容，重建后原样恢复 */
const memory: { group: string; scroll: number; caret: { id: string; at: number } | null; find: string | null; replacement: string } = { group: '', scroll: 0, caret: null, find: null, replacement: '' };
/** 把光标移到某条字幕。换行会切换选中的片段，光标由重建后的面板恢复 */
function moveTo(id: string, at: number): void {
  if (editorStore.getState().selectedClipIds.includes(id)) { requestAnimationFrame(() => { const el = document.querySelector<HTMLTextAreaElement>(`textarea[data-caption="${id}"]`); el?.focus(); el?.setSelectionRange(at, at); }); return; }
  memory.caret = { id, at };
  selectClips([id]);
  const { draft, sequenceId } = editorStore.getState(), clip = clipsOf(draft, sequenceId).find((c) => c.id === id);
  if (clip) void seekTimeline(clip.startMs + 1);
}

const Row = memo(function Row({ clip, previous, next, active, selected }: { clip: TextClip; previous: TextClip | undefined; next: TextClip | undefined; active: boolean; selected: boolean }) {
  const [text, setText] = useState(clip.text.content), element = useRef<HTMLDivElement>(null);
  /** 尚未写入草稿的文字；null 为没有改动 */
  const pending = useRef<string | null>(null);
  useEffect(() => { if (pending.current === null) setText(clip.text.content); }, [clip.text.content]);
  const commit = () => {
    const typed = pending.current, t = typed?.trim();
    pending.current = null;
    if (typed === null) return;
    const saved = findClip(editorStore.getState().committed, clip.id)?.clip;
    if (editorStore.getState().previewing) cancelPreview();
    if (saved?.type !== 'text') return;
    if (!t) dispatch('delete_clips', { clipIds: [clip.id] }, { label: '删除字幕' });
    else if (t !== saved.text.content) dispatch('set_text', { clipId: clip.id, content: t }, { label: '修改字幕' });
    else setText(t);
  };
  // 切换选中的字幕会重建面板，这时不会触发失焦，未写入的文字在此保存
  const save = useRef(commit); save.current = commit;
  useEffect(() => () => save.current(), []);
  /** 边打字边在画面上看到效果，离开这一条时才记一步历史 */
  const type = (value: string, composing: boolean) => { setText(value); pending.current = value; if (!composing && value.trim()) preview([call('set_text', { clipId: clip.id, content: value.trim() })]); };
  return (
    <div ref={element} className={css.row} data-active={active || undefined} data-selected={selected || undefined} data-row={clip.id}>
      <button type="button" onClick={() => { selectClips([clip.id]); void seekTimeline(clip.startMs + 1); }}>{formatSeconds(clip.startMs)}</button>
      <textarea data-caption={clip.id} rows={1} value={text} aria-label={`字幕 ${formatSeconds(clip.startMs)}`} onChange={(e) => type(e.target.value, (e.nativeEvent as InputEvent).isComposing)} onCompositionEnd={(e) => type(e.currentTarget.value, false)} onBlur={commit}
        onFocus={(e) => {
          const el = e.currentTarget;
          // 点击时光标在获得焦点之后才落位，等一拍再切换选中
          requestAnimationFrame(() => {
            if (document.activeElement !== el || editorStore.getState().selectedClipIds.includes(clip.id)) return;
            memory.caret = { id: clip.id, at: el.selectionStart };
            selectClips([clip.id]);
            void seekTimeline(clip.startMs + 1);
          });
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          const el = e.currentTarget, at = el.selectionStart, collapsed = at === el.selectionEnd;
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (pending.current !== null) { commit(); return; }
            const right = splitCaption(clip, at);
            if (right) moveTo(right, 0); else if (next) moveTo(next.id, 0);
          } else if (e.key === 'Backspace' && collapsed && at === 0 && previous && pending.current === null) {
            e.preventDefault();
            const caret = previous.text.content.length + joiner(previous.text.content, clip.text.content).length;
            // 先选中留下的那条：当前条合并后不复存在，选择为空会关掉编辑面板
            moveTo(previous.id, caret);
            mergeCaptions(previous, clip);
          } else if (e.key === 'ArrowUp' && collapsed && at === 0 && previous) { e.preventDefault(); commit(); moveTo(previous.id, previous.text.content.length); }
          else if (e.key === 'ArrowDown' && collapsed && at === text.length && next) { e.preventDefault(); commit(); moveTo(next.id, 0); }
          else if (e.key === 'Escape') { if (pending.current !== null) { pending.current = null; cancelPreview(); const saved = findClip(editorStore.getState().draft, clip.id)?.clip; if (saved?.type === 'text') setText(saved.text.content); } requestAnimationFrame(() => el.blur()); }
        }} />
      <div>
        <IconButton icon={SquareSplitHorizontal} size="s" iconSize={12} label="从中间拆分" onMouseDown={(e) => e.preventDefault()} onClick={() => { const el = element.current!.querySelector('textarea')!; const inside = document.activeElement === el && el.selectionStart > 0 && el.selectionStart < clip.text.content.length; if (!splitCaption(clip, inside ? el.selectionStart : Math.ceil(clip.text.content.length / 2))) toast.info('这条字幕太短，不能再拆'); }} />
        {next && <IconButton icon={Combine} size="s" iconSize={12} label="与下一条合并" onClick={() => mergeCaptions(clip, next)} />}
        <IconButton icon={Trash2} size="s" iconSize={12} label="删除" onClick={() => { dispatch('delete_clips', { clipIds: [clip.id] }, { label: '删除字幕' }); if (next ?? previous) selectClips([(next ?? previous)!.id]); }} />
      </div>
    </div>
  );
});

const EXPORTS: { format: SubtitleFormat; label: string }[] = [{ format: 'srt', label: 'SRT 字幕' }, { format: 'ass', label: 'ASS 字幕（含逐词时间）' }, { format: 'lrc', label: 'LRC 歌词' }, { format: 'vtt', label: 'WebVTT' }, { format: 'txt', label: '纯文本' }];
const TARGETS = ['英文', '简体中文', '日文', '韩文', '法文', '西班牙文'];

export function download(blob: Blob, name: string): void { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 60_000); }

/** 批量编辑字幕：像文本编辑器一样逐条改，回车拆分，行首退格合并 */
export function CaptionEditor({ clips }: { clips: readonly Clip[] }) {
  const draft = useEditor((s) => s.draft), sequenceId = useEditor((s) => s.sequenceId), selected = useEditor((s) => s.selectedClipIds);
  const first = clips.find(isCaption), groupId = first?.caption!.groupId;
  const group = useMemo(() => captionGroups(draft, sequenceId).find((g) => g.id === groupId), [draft, sequenceId, groupId]);
  const [active, setActive] = useState<string | null>(null), [find, setFindState] = useState<string | null>(memory.group === groupId ? memory.find : null), [replacement, setReplacementState] = useState(memory.group === groupId ? memory.replacement : '');
  const setFind = (v: string | null) => { memory.find = v; setFindState(v); }, setReplacement = (v: string) => { memory.replacement = v; setReplacementState(v); };
  const list = useRef<HTMLDivElement>(null), busy = useJobRunning(['校对字幕', '翻译字幕']);
  useLayoutEffect(() => {
    if (memory.group !== groupId) { Object.assign(memory, { group: groupId ?? '', scroll: 0, caret: null, find: null, replacement: '' }); return; }
    if (list.current) list.current.scrollTop = memory.scroll;
    const { caret } = memory, el = caret && list.current?.querySelector<HTMLTextAreaElement>(`textarea[data-caption="${caret.id}"]`);
    memory.caret = null;
    if (el) { el.focus({ preventScroll: true }); el.setSelectionRange(caret.at, caret.at); }
  }, [groupId]);
  useEffect(() => {
    const update = ({ timeMs }: { timeMs: number }) => setActive(group?.clips.find((c) => timeMs >= c.startMs && timeMs < clipEnd(c))?.id ?? null);
    update(playbackStore.getState());
    return playbackStore.subscribe(update);
  }, [group]);
  // 播放时跟随当前字幕滚动；正在编辑时不打扰
  useEffect(() => { if (active && !list.current?.contains(document.activeElement)) list.current?.querySelector(`[data-row="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [active]);
  if (!group) return <Empty>没有字幕</Empty>;

  const { highlight } = group.clips[0]!.caption!, style = group.clips[0]!.text.style, needle = find ?? '';
  const tint = (key: 'color' | 'boxColor') => { const calls = (v: string) => [call('set_text_style', { captionGroupId: group.id, highlight: { ...highlight!, [key]: v.slice(0, 7) } })]; return { value: highlight![key], onPreview: (v: string) => { preview(calls(v)); }, onCommit: (v: string) => { if (preview(calls(v)).ok) commitPreview({ label: '逐词高亮颜色' }); } }; };
  const hits = needle ? group.clips.filter((c) => c.text.content.includes(needle)) : [];
  const ai = (task: TextTask) => runFeature(task.kind === 'proofread' ? '校对字幕' : '翻译字幕', async (ctx) => {
    const target = captionGroups(ctx.draft, ctx.sequenceId).find((g) => g.id === groupId)!;
    const lines = await processLines(target.clips.map((c) => c.text.content), task, ctx.job);
    if (task.kind === 'proofread') {
      const changed = target.clips.filter((c, i) => c.text.content !== lines[i]);
      return { calls: rewriteCaptions(ctx, target.id, new Map(target.clips.map((c, i) => [c.id, lines[i]!]))), summary: changed.length ? `已校对，修改了 ${changed.length} 条` : '没有发现错误', label: '校对字幕' };
    }
    // 译文另起一组放在原文下方，可以单独改样式或删除
    const base = target.clips[0]!, { width, height } = ctx.draft.canvas, size = base.text.style.fontSize, line = ((size / 100) * Math.min(width, height)) / height, y = Math.min(0.46, base.transform.y + line * 1.25);
    return {
      calls: [
        ...(y - base.transform.y < line * 1.2 ? [call('set_text_style', { captionGroupId: target.id, y: y - line * 1.25 })] : []),
        call('add_captions', { captions: target.clips.map((c, i) => ({ startMs: c.startMs, endMs: clipEnd(c), text: lines[i]! })), style: { ...base.text.style, fontSize: size * 0.72, bold: false } as TextStylePatch, y, language: task.language === '英文' ? 'en' : 'zh', sequenceId: ctx.sequenceId }),
      ],
      summary: `已翻译 ${lines.length} 条，译文在原文下方`, label: '翻译字幕',
    };
  }).then(() => reselect(first!.startMs));
  const replaceAll = () => {
    const texts = new Map(hits.map((c) => [c.id, c.text.content.replaceAll(needle, replacement).trim()]));
    const r = dispatchAll(rewriteCaptions({ draft, sequenceId }, group.id, texts), { label: '批量替换字幕' });
    if (r.ok) { reselect(first!.startMs); toast.success(`已替换 ${hits.length} 条`); }
  };
  const save = (format: SubtitleFormat) => { const text = formatSubtitles(group.clips.map(toCue), format, { title: draft.name, width: draft.canvas.width, height: draft.canvas.height }); download(new Blob([format === 'txt' || format === 'srt' ? `\uFEFF${text}` : text], { type: 'text/plain;charset=utf-8' }), `${draft.name}.${format}`); };
  return (
    <div className={css.editor}>
      <div className={css.editorBar}>
        <span>{group.clips.length} 条字幕</span>
        <IconButton icon={CheckCheck} size="s" label="全选本组（统一改样式）" onClick={() => selectClips(group.clips.map((c) => c.id))} />
        <IconButton icon={Replace} size="s" label="查找替换" active={find !== null} onClick={() => setFind(find === null ? '' : null)} />
        <IconButton icon={SpellCheck} size="s" label="AI 校对错字" disabled={busy} onClick={() => void ai({ kind: 'proofread' })} />
        <MenuButton placement="bottom-end" items={() => [{ type: 'title', label: '翻译为' }, ...TARGETS.map((language) => ({ label: language, onSelect: () => void ai({ kind: 'translate', language }) }))]}>{({ ref, toggle }) => <button ref={ref} type="button" className="ui-icon-btn" data-size="s" aria-label="AI 翻译" title="AI 翻译" disabled={busy} onClick={toggle}><Languages size={14} /></button>}</MenuButton>
        <MenuButton placement="bottom-end" items={() => EXPORTS.map((e) => ({ label: e.label, onSelect: () => save(e.format) }))}>{({ ref, toggle }) => <button ref={ref} type="button" className="ui-icon-btn" data-size="s" aria-label="导出字幕" title="导出字幕" onClick={toggle}><Download size={14} /></button>}</MenuButton>
      </div>
      {find !== null && <div className={css.find}><Input autoFocus aria-label="查找" value={find} placeholder="查找" onChange={(e) => setFind(e.target.value)} /><Input aria-label="替换为" value={replacement} placeholder="替换为" onChange={(e) => setReplacement(e.target.value)} /><Button size="s" disabled={!hits.length} onClick={replaceAll}>{needle ? `替换 ${hits.length}` : '替换'}</Button></div>}
      <div className={css.editorOptions}><Field label="逐词高亮"><Select label="逐词高亮" value={highlight?.mode ?? 'none'} options={HIGHLIGHTS} onChange={(v) => dispatch('set_text_style', { captionGroupId: group.id, highlight: highlightOf(v, style) }, { label: '字幕逐词高亮' })} />
        {highlight && <ColorField label={highlight.mode === 'box' ? '高亮文字颜色' : '高亮颜色'} {...tint('color')} />}
        {highlight?.mode === 'box' && <ColorField label="底色" {...tint('boxColor')} />}</Field></div>
      <InlineJob titles={['校对字幕', '翻译字幕']} />
      <div ref={list} className={css.rows} role="list" aria-label="字幕列表" onScroll={(e) => { memory.scroll = e.currentTarget.scrollTop; }}>
        {group.clips.map((c, i) => <Row key={c.id} clip={c} previous={group.clips[i - 1]} next={group.clips[i + 1]} active={c.id === active} selected={selected.includes(c.id)} />)}
      </div>
      <p className={css.hint}>回车拆分 · 行首退格合并 · 上下键换行</p>
    </div>
  );
}
