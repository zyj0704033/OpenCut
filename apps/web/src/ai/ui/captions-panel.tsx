import { Captions, FileInput, FileText, Languages, ListVideo, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { seekTimeline } from '@/app/seek.ts';
import { dispatch, editorStore, selectClips, uiStore, useEditor, useSelectedClips } from '@/store';
import { pickFiles } from '@/app/import.ts';
import { Button, Checkbox, Empty, Field, IconButton, Segmented, Select, TextArea, hexToRgba, toast } from '@/ui';
import type { CaptionHighlight, TextStyle } from '@opencut/core';
import { autoCaptions, captionCalls, captionGroups, matchScript } from '../features/captions.ts';
import { clipsOf, hasSound } from '../features/common.ts';
import { decodeText, parseSubtitles, SUBTITLE_EXTENSIONS } from '../lib/subtitles.ts';
import { ASR_MODELS } from '../models/registry.ts';
import { runFeature } from '../run.ts';
import { aiSettings } from '../settings.ts';
import { InlineJob, useJobRunning } from './job-indicator.tsx';
import css from './ai.module.css';

const LANGUAGES = [{ value: 'auto', label: '自动识别' }, { value: 'zh', label: '中文' }, { value: 'en', label: '英文' }, { value: 'yue', label: '粤语' }, { value: 'ja', label: '日语' }, { value: 'ko', label: '韩语' }, { value: 'fr', label: '法语' }, { value: 'de', label: '德语' }, { value: 'es', label: '西班牙语' }, { value: 'ru', label: '俄语' }] as const;
export const HIGHLIGHTS: { value: 'none' | CaptionHighlight['mode']; label: string }[] = [{ value: 'none', label: '无' }, { value: 'color', label: '变色' }, { value: 'fill', label: '填充' }, { value: 'pop', label: '放大' }, { value: 'box', label: '底色' }];
const ACCENTS = ['#ffd400', '#ff3b5c', '#22d3ee', '#ffffff'];
const apart = (a: string, b: string) => { const x = hexToRgba(a), y = hexToRgba(b); return Math.hypot(...[0, 1, 2].map((i) => x[i]! - y[i]!)); };
/** 高亮颜色取与字幕本身差别明显的一个，黄字幕上不会用黄色高亮 */
export function highlightOf(mode: 'none' | CaptionHighlight['mode'], style?: Pick<TextStyle, 'color' | 'gradient'>): CaptionHighlight | null {
  if (mode === 'none') return null;
  const text = style?.gradient?.stops.map((s) => s.color) ?? [style?.color ?? '#ffffff'], distinct = ACCENTS.find((c) => text.every((t) => apart(c, t) > 150)) ?? ACCENTS[0]!;
  return mode === 'box' ? { mode, color: '#ffffff', boxColor: '#ff3b5c' } : { mode, color: distinct, boxColor: '#ff3b5c' };
}
const TITLES = ['识别字幕', '文稿匹配'] as const;

/** 打开右侧的批量编辑，并定位到这条字幕 */
function editCaptions(clipId: string): void {
  const clip = clipsOf(editorStore.getState().draft, editorStore.getState().sequenceId).find((c) => c.id === clipId);
  if (!clip) return;
  selectClips([clipId]);
  uiStore.getState().set({ inspectorTab: 'captions' });
  void seekTimeline(clip.startMs + 1);
}
/** 导入字幕文件为一组可编辑字幕；拖入和按钮共用 */
export async function importSubtitles(files: readonly File[]): Promise<void> {
  for (const file of files) await runFeature('导入字幕', async (ctx) => {
    const { cues } = parseSubtitles(decodeText(await file.arrayBuffer()));
    return { calls: captionCalls(ctx, cues, { language: /[\u4e00-\u9fff]/.test(cues.map((c) => c.text).join('')) ? 'zh' : 'en', replace: false, highlight: null }), summary: `已导入 ${cues.length} 条字幕`, label: `导入字幕 ${file.name}` };
  });
}

export function CaptionsPanel() {
  const [mode, setMode] = useState<'auto' | 'script' | 'file'>('auto');
  const [language, setLanguage] = useState<(typeof LANGUAGES)[number]['value']>('auto'), [replace, setReplace] = useState(true), [highlight, setHighlight] = useState<(typeof HIGHLIGHTS)[number]['value']>('none');
  const [script, setScript] = useState(''), [heard, setHeard] = useState<string[]>([]), [dragging, setDragging] = useState(false);
  const draft = useEditor((s) => s.draft), sequenceId = useEditor((s) => s.sequenceId), selected = useSelectedClips();
  const model = aiSettings((s) => s.asrModel), set = aiSettings((s) => s.set), busy = useJobRunning(TITLES);
  const groups = captionGroups(draft, sequenceId), chosen = selected.filter(hasSound(draft));
  const common = { clipIds: chosen.length ? chosen.map((c) => c.id) : undefined, model, language: language === 'auto' ? null : language, replace, highlight: highlightOf(highlight, replace ? groups[0]?.clips[0]!.text.style : undefined), onPartial: setHeard };
  const start = async () => {
    setHeard([]);
    const result = await (mode === 'script' ? runFeature('文稿匹配', (ctx) => matchScript(ctx, { ...common, script })) : runFeature('识别字幕', (ctx) => autoCaptions(ctx, common)));
    setHeard([]);
    // 新建的一组 ID 最大，直接进入编辑
    if (result) { const { draft: d, sequenceId: s } = editorStore.getState(); const group = captionGroups(d, s).sort((a, b) => Number(b.id.split('_')[1]) - Number(a.id.split('_')[1]))[0]; if (group) editCaptions(group.clips[0]!.id); }
  };
  return (
    <div className={css.captions}>
      <Segmented label="字幕来源" value={mode} onChange={(v) => setMode(v)} options={[{ value: 'auto', label: '识别字幕' }, { value: 'script', label: '文稿匹配' }, { value: 'file', label: '导入文件' }]} />
      {mode === 'file' ? (
        <button type="button" className={css.drop} data-over={dragging || undefined} onClick={() => void pickFiles({ accept: SUBTITLE_EXTENSIONS.join(',') }).then(importSubtitles)}
          onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setDragging(false); void importSubtitles([...e.dataTransfer.files]); }}>
          <FileInput size={24} strokeWidth={1.5} /><strong>选择或拖入字幕文件</strong><small>支持 SRT、VTT、LRC、ASS</small>
        </button>
      ) : (
        <div className={css.captionForm}>
          <p>{mode === 'auto' ? '识别视频和音频中的说话内容，自动断句并对齐时间。全程在本机完成，声音不会上传。' : '已经有准确的文稿时，粘贴进来自动对齐到声音。每行一条，过长会自动断开。'}</p>
          {mode === 'script' && <TextArea aria-label="文稿" rows={8} value={script} placeholder="在这里粘贴文稿…" onChange={(e) => setScript(e.target.value)} />}
          <Field label="语言"><Select label="语言" value={language} options={LANGUAGES} onChange={(v) => setLanguage(v)} /></Field>
          <Field label="精度"><Select label="识别精度" value={model} options={ASR_MODELS.map((m) => ({ value: m.id, label: m.label }))} onChange={(asrModel) => set({ asrModel })} /></Field>
          <Field label="逐词高亮"><Select label="逐词高亮" value={highlight} options={HIGHLIGHTS} onChange={(v) => setHighlight(v)} /></Field>
          {groups.length > 0 && <Checkbox checked={replace} onChange={setReplace}>替换已有字幕（沿用样式）</Checkbox>}
          <Button variant="primary" size="l" block icon={mode === 'auto' ? Captions : FileText} disabled={busy || (mode === 'script' && !script.trim())} onClick={() => void start()}>{busy ? '处理中…' : mode === 'auto' ? '开始识别' : '开始匹配'}</Button>
          <small className={css.hint}>{chosen.length ? `识别选中的 ${chosen.length} 个片段` : '识别整条时间线上的人声，内置音乐除外'}</small>
          <InlineJob titles={TITLES} />
          {heard.length > 0 && <div className={css.heard} aria-live="polite">{heard.slice(-6).map((t, i) => <p key={`${heard.length}-${i}`}>{t}</p>)}</div>}
        </div>
      )}
      {groups.length > 0 && (
        <section className={css.groups}>
          <h3><Languages size={13} />已有字幕</h3>
          {groups.map((g) => (
            <div key={g.id}>
              <button type="button" onClick={() => editCaptions(g.clips[0]!.id)}><ListVideo size={14} /><span>{g.clips.length} 条</span><em>{g.clips[0]!.text.content}</em></button>
              <IconButton icon={Trash2} size="s" label="删除这组字幕" onClick={() => { dispatch('delete_clips', { clipIds: g.clips.map((c) => c.id) }, { label: '删除字幕' }); toast.success(`已删除 ${g.clips.length} 条字幕`); }} />
            </div>
          ))}
          <small className={css.hint}>点击进入批量编辑：改字、拆分合并、校对、翻译和导出</small>
        </section>
      )}
      {!groups.length && !busy && mode === 'auto' && <Empty icon={Captions}>识别完成后可在右侧逐条修改</Empty>}
    </div>
  );
}
