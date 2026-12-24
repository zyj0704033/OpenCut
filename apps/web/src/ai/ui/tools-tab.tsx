import { AudioLines, AudioWaveform, Captions, ChevronDown, Drum, Mic, Music4, PersonStanding, Ratio, ScanLine, ScanText, Scissors, SwatchBook, Volume2, type LucideIcon } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import type { Clip } from '@opencut/core';
import { dispatch, uiStore, useEditor, useSelectedClips } from '@/store';
import { Button, Checkbox, Field, NumberField, Segmented, Select, Slider } from '@/ui';
import { DENSITY_LABELS } from '../features/music.ts';
import type { BeatDensity } from '../lib/beats.ts';
import { isFootage } from '../features/picture.ts';
import { hasSound } from '../features/common.ts';
import { runSmartTool } from '../run.ts';
import { InlineJob, useJobRunning } from './job-indicator.tsx';
import { openSpeechEditor } from './speech-editor.tsx';
import { openVoiceover } from './voiceover-dialog.tsx';
import { WorkflowCards } from './workflow-cards.tsx';
import css from './ai.module.css';

interface Tool { id: string; icon: LucideIcon; title: string; text: string; /** 需要选中这类片段；不给表示可作用于整条时间线 */ needs?: (c: Clip) => boolean; needsText?: string; /** 展开后的参数；没有则点击即执行 */ options?: (run: (params?: Record<string, unknown>) => void, busy: boolean, targets: Clip[]) => ReactNode; open?: (targets: Clip[]) => void }

/** 按「声音、画面」分组的智能工具，选中片段时只处理选中的 */
export function ToolsTab() {
  const selected = useSelectedClips(), draft = useEditor((s) => s.draft);
  const sounding = useMemo(() => hasSound(draft), [draft]);
  const groups: [string, Tool[]][] = [
    ['声音与文字', [
      { id: 'captions', icon: Captions, title: '识别字幕', text: '听懂说话内容，生成可编辑的字幕', open: () => uiStore.getState().set({ leftPanel: 'captions' }) },
      { id: 'speech', icon: ScanText, title: '文稿剪辑', text: '像改文章一样剪口播：删掉文字，画面跟着剪掉', needs: (c) => (c.type === 'video' || c.type === 'audio') && sounding(c), needsText: '请先选中一段带人声的视频或音频', open: (t) => openSpeechEditor(t[0]!.id) },
      { id: 'clean_speech', icon: Scissors, title: '清理口误', text: '自动剪掉语气词、重复和长停顿', options: (run, busy) => <CleanOptions run={run} busy={busy} /> },
      { id: 'remove_silence', icon: AudioLines, title: '智能去静音', text: '剪掉没有声音的部分', options: (run, busy) => <SilenceOptions run={run} busy={busy} /> },
      { id: 'enhance_voice', icon: Volume2, title: '优化人声', text: '降低背景噪声，统一音量大小' },
      { id: 'duck_music', icon: AudioWaveform, title: '人声闪避', text: '说话时自动压低配乐，停顿时恢复' },
      { id: 'voiceover', icon: Mic, title: '文本朗读', text: '把文字变成自然的配音，11 种音色', open: (t) => openVoiceover(t.filter((c) => c.type === 'text').map((c) => c.id)) },
    ]],
    ['画面', [
      { id: 'auto_color', icon: SwatchBook, title: '智能调色', text: '校正曝光、偏色和对比度', options: (run, busy) => <ColorOptions run={run} busy={busy} /> },
      { id: 'cutout', icon: PersonStanding, title: '智能抠像', text: '识别人物或主体，去掉背景', needs: isFootage, needsText: '请先选中视频或图片', options: (_, __, t) => <CutoutOptions clips={t} /> },
      { id: 'auto_reframe', icon: Ratio, title: '智能转比例', text: '横竖屏互转，画面跟着人物走', options: (run, busy) => <ReframeOptions run={run} busy={busy} /> },
      { id: 'split_scenes', icon: ScanLine, title: '镜头分割', text: '在画面切换处自动切开', options: (run, busy) => <SceneOptions run={run} busy={busy} /> },
    ]],
    ['音乐', [
      { id: 'sync_to_beats', icon: Drum, title: '音乐卡点', text: '让每次画面切换都踩在节拍上', options: (run, busy) => <BeatOptions run={run} busy={busy} initial="half" label="开始卡点" /> },
      { id: 'mark_beats', icon: Music4, title: '标记节拍', text: '找出音乐的节拍点，剪辑时自动吸附', options: (run, busy) => <BeatOptions run={run} busy={busy} initial="beat" label="标记" /> },
    ]],
  ];
  return (
    <div className={css.tools}>
      <h3>一键成片</h3>
      <WorkflowCards />
      <p className={css.scope}>{selected.length ? `作用于选中的 ${selected.length} 个片段` : '作用于整条时间线，也可以先选中片段'}</p>
      {groups.map(([name, tools]) => <section key={name}><h3>{name}</h3>{tools.map((t) => <ToolCard key={t.id} tool={t} selected={selected} />)}</section>)}
    </div>
  );
}

const TITLES: Record<string, string> = { clean_speech: '清理口误', remove_silence: '智能去静音', enhance_voice: '优化人声', duck_music: '人声闪避', auto_color: '智能调色', auto_reframe: '智能转比例', split_scenes: '镜头分割', sync_to_beats: '音乐卡点', mark_beats: '标记节拍' };
function ToolCard({ tool, selected }: { tool: Tool; selected: Clip[] }) {
  const [open, setOpen] = useState(false);
  const titles = [TITLES[tool.id] ?? tool.title], busy = useJobRunning(titles);
  const targets = tool.needs ? selected.filter(tool.needs) : selected, blocked = Boolean(tool.needs && !targets.length);
  const run = (params: Record<string, unknown> = {}) => {
    const ids = selected.map((c) => c.id);
    // 卡点按音乐与主轨整体计算，不受选择限制
    const scope: Record<string, unknown> = tool.id === 'sync_to_beats' || tool.id === 'duck_music' ? {} : ids.length ? { clipIds: ids } : {};
    void runSmartTool(tool.id, { ...scope, ...params });
  };
  return (
    <div className={css.tool} data-open={open || undefined}>
      <button type="button" disabled={busy} aria-expanded={tool.options ? open : undefined} onClick={() => { if (blocked && !tool.options) return; if (tool.open) tool.open(targets); else if (tool.options) setOpen(!open); else run(); }}>
        <span className={css.toolIcon}><tool.icon size={16} /></span>
        <span><strong>{tool.title}</strong><small>{blocked && (open || !tool.options) ? tool.needsText : tool.text}</small></span>
        {tool.options && <ChevronDown size={14} />}
      </button>
      {open && tool.options && !blocked && <div className={css.toolBody}>{tool.options(run, busy, targets)}</div>}
      <InlineJob titles={titles} />
    </div>
  );
}

interface OptionProps { run(params?: Record<string, unknown>): void; busy: boolean }
const Run = ({ busy, onClick, children }: { busy: boolean; onClick(): void; children: ReactNode }) => <Button variant="primary" size="s" block disabled={busy} onClick={onClick}>{children}</Button>;
function CleanOptions({ run, busy }: OptionProps) {
  const [on, setOn] = useState({ filler: true, repeat: true, pause: true });
  const list = ([['filler', '语气词'], ['repeat', '重复'], ['pause', '长停顿']] as const);
  return <><div className={css.checks}>{list.map(([k, l]) => <Checkbox key={k} checked={on[k]} onChange={(v) => setOn({ ...on, [k]: v })}>{l}</Checkbox>)}</div>
    <Run busy={busy || !Object.values(on).some(Boolean)} onClick={() => run({ include: list.map(([k]) => k).filter((k) => on[k]) })}>清理</Run></>;
}
function SilenceOptions({ run, busy }: OptionProps) {
  const [ms, setMs] = useState(500);
  return <><Field label="超过" onReset={() => setMs(500)}><Slider label="最短静音" min={200} max={3000} step={50} value={ms} onPreview={setMs} onCommit={setMs} origin={200} /><NumberField label="最短静音" display="ms" min={150} max={10000} step={50} value={ms} onCommit={setMs} /></Field><Run busy={busy} onClick={() => run({ minSilenceMs: ms })}>剪掉静音</Run></>;
}
function ColorOptions({ run, busy }: OptionProps) {
  const [v, setV] = useState(0.75);
  return <><Field label="强度" onReset={() => setV(0.75)}><Slider label="调色强度" min={0} max={1} step={0.05} value={v} onPreview={setV} onCommit={setV} /><NumberField label="调色强度" display="percent" min={0} max={1} step={0.05} value={v} onCommit={setV} /></Field><Run busy={busy} onClick={() => run({ strength: v })}>开始调色</Run></>;
}
function SceneOptions({ run, busy }: OptionProps) {
  const [v, setV] = useState(0.5);
  return <><Field label="灵敏度" onReset={() => setV(0.5)}><Slider label="灵敏度" min={0} max={1} step={0.05} value={v} onPreview={setV} onCommit={setV} /><NumberField label="灵敏度" display="percent" min={0} max={1} step={0.05} value={v} onCommit={setV} /></Field><Run busy={busy} onClick={() => run({ sensitivity: v })}>自动分割</Run></>;
}
function ReframeOptions({ run, busy }: OptionProps) {
  const [ratio, setRatio] = useState<'9:16' | '16:9' | '1:1' | '3:4' | '4:3'>('9:16');
  return <><Segmented label="目标比例" value={ratio} options={(['9:16', '16:9', '1:1', '3:4', '4:3'] as const).map((r) => ({ value: r, label: r }))} onChange={(v) => setRatio(v)} /><Run busy={busy} onClick={() => run({ ratio })}>转换</Run></>;
}
function BeatOptions({ run, busy, initial, label }: OptionProps & { initial: BeatDensity; label: string }) {
  const [density, setDensity] = useState(initial);
  return <><Field label="疏密"><Select label="节拍疏密" value={density} options={(Object.keys(DENSITY_LABELS) as BeatDensity[]).map((d) => ({ value: d, label: DENSITY_LABELS[d] }))} onChange={(v) => setDensity(v)} /></Field><Run busy={busy} onClick={() => run({ density })}>{label}</Run></>;
}
function CutoutOptions({ clips }: { clips: Clip[] }) {
  const footage = clips.filter(isFootage), current = footage[0]?.cutout?.target ?? null;
  const set = (target: 'person' | 'foreground' | 'off') => dispatch('set_cutout', { clipIds: footage.map((c) => c.id), cutout: target === 'off' ? null : { target } }, { label: target === 'off' ? '关闭智能抠像' : '智能抠像' });
  return <Segmented label="抠像对象" value={current ?? 'off'} options={[{ value: 'off', label: '关闭' }, { value: 'person', label: '人物' }, { value: 'foreground', label: '主体' }]} onChange={set} />;
}
