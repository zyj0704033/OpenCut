import { ArrowLeft, Clapperboard, Drum, Mic2, Play, Scissors, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { ROOT, catalog, formatSeconds, getSequence, sequenceDuration, type Draft } from '@opencut/core';
import { pickFiles, importFiles } from '@/app/import.ts';
import { useEditor } from '@/store';
import { Button, Checkbox, Field, IconButton, Input, Segmented, Select } from '@/ui';
import { runWorkflow } from '../assistant/store.ts';
import { STYLES } from '../lib/styles.ts';
import { panelStore } from './panel-store.ts';
import css from './ai.module.css';

type Kind = 'talking_head' | 'beat_montage' | 'extract_highlights' | 'auto_package';
interface Card { id: Kind; icon: LucideIcon; title: string; text: string; /** 缺什么素材；null 表示可以开始 */ missing(d: Draft): string | null; note: string }
const footage = (d: Draft, video = false) => Object.values(d.assets).filter((a) => a.type === 'video' || (!video && a.type === 'image'));
const CARDS: Card[] = [
  { id: 'talking_head', icon: Mic2, title: '口播精剪', text: '剪口误停顿，配字幕', missing: (d) => (footage(d, true).some((a) => a.hasAudio) || Object.values(d.assets).some((a) => a.type === 'audio' && a.source.kind !== 'resource') ? null : '先导入一段有人说话的视频'), note: '识别在本机完成，首次使用需下载模型' },
  { id: 'beat_montage', icon: Drum, title: '卡点混剪', text: '一堆素材变成踩点大片', missing: (d) => (footage(d).length ? null : '先导入几段视频或图片'), note: '自动挑出清晰好看的部分，切点都落在拍上' },
  { id: 'extract_highlights', icon: Scissors, title: '长剪短', text: '从长视频里挑出精华', missing: (d) => (footage(d, true).length ? null : '先导入一段长视频'), note: '按说话内容、情绪起伏和画面变化挑选' },
  { id: 'auto_package', icon: Clapperboard, title: '自动包装', text: '标题、转场、滤镜、配乐', missing: (d) => (d.tracks.some((t) => t.main && t.clips.length) ? null : '先把素材放到时间线上'), note: '不改动已有的剪辑，只加包装' },
];

/** 一键成片：不需要大模型。选好风格直接开始，结果以方案形式预览 */
export function WorkflowCards() {
  const [open, setOpen] = useState<Kind | null>(null), draft = useEditor((s) => s.draft), card = CARDS.find((c) => c.id === open);
  if (card) return <WorkflowForm key={card.id} card={card} draft={draft} onBack={() => setOpen(null)} />;
  return (
    <div className={css.flows}>
      {CARDS.map((c) => (
        <button key={c.id} type="button" data-flow={c.id} onClick={() => setOpen(c.id)}><span><c.icon size={17} /></span><strong>{c.title}</strong><small>{c.text}</small></button>
      ))}
    </div>
  );
}

const LENGTHS = [{ value: '15000', label: '15 秒' }, { value: '30000', label: '30 秒' }, { value: '60000', label: '1 分钟' }, { value: '180000', label: '3 分钟' }] as const;
const DEFAULT_STYLE: Record<Kind, string> = { talking_head: 'business', beat_montage: 'energetic', extract_highlights: 'fresh', auto_package: 'fresh' };
function WorkflowForm({ card, draft, onBack }: { card: Card; draft: Draft; onBack(): void }) {
  const [style, setStyle] = useState(DEFAULT_STYLE[card.id]), [title, setTitle] = useState(''), [target, setTarget] = useState<'auto' | (typeof LENGTHS)[number]['value']>(card.id === 'extract_highlights' ? '60000' : 'auto'), [music, setMusic] = useState('auto');
  const [on, setOn] = useState({ clean: true, captions: card.id === 'talking_head', zoom: true, voice: true, music: card.id === 'auto_package', transitions: true, filter: true, ending: true, useTranscript: true });
  const missing = card.missing(draft), check = (key: keyof typeof on, label: string) => <Checkbox key={key} checked={on[key]} onChange={(v) => setOn({ ...on, [key]: v })}>{label}</Checkbox>;
  const styled = card.id !== 'extract_highlights', chosen = STYLES.find((s) => s.id === style)!, total = sequenceDuration(getSequence(draft, ROOT)!);
  const start = () => {
    const name = title.trim() ? { title: title.trim() } : {}, tune = music === 'auto' ? {} : { musicId: music };
    const params: Record<Kind, Record<string, unknown>> = {
      talking_head: { style, clean: on.clean, captions: on.captions, zoom: on.zoom, voice: on.voice, music: on.music },
      beat_montage: { style, ...name, ...tune, ...(target === 'auto' ? {} : { targetMs: Number(target) }) },
      extract_highlights: { targetMs: Number(target), captions: on.captions, useTranscript: on.useTranscript },
      auto_package: { style, ...name, ...tune, music: on.music, transitions: on.transitions, filter: on.filter, ending: on.ending },
    };
    panelStore.setState({ tab: 'chat' });
    onBack();
    void runWorkflow(card.id, params[card.id]);
  };
  return (
    <section className={css.flowForm} aria-label={card.title}>
      <header><IconButton icon={ArrowLeft} size="s" label="返回" onClick={onBack} /><card.icon size={16} /><h3>{card.title}</h3></header>
      {styled && <>
        <div className={css.styles} role="radiogroup" aria-label="风格">{STYLES.map((s) => <button key={s.id} type="button" role="radio" aria-checked={s.id === style} data-style={s.id} onClick={() => setStyle(s.id)}>{s.name}</button>)}</div>
        <p className={css.hint}>{chosen.description}</p>
      </>}
      {(card.id === 'beat_montage' || card.id === 'auto_package') && <>
        <Field label="片名"><Input aria-label="片名" value={title} maxLength={40} placeholder={card.id === 'auto_package' ? '不填则自动取名' : '不填则不加标题'} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="配乐"><Select label="配乐" value={music} options={[{ value: 'auto', label: `随风格：${catalog.get(chosen.music)!.name}` }, ...catalog.list('music').map((m) => ({ value: m.id, label: `${m.category} · ${m.name}` }))]} onChange={(v) => setMusic(v)} /></Field>
      </>}
      {card.id === 'beat_montage' && <Field label="时长"><Select label="时长" value={target} options={[{ value: 'auto', label: '按素材多少决定' }, ...LENGTHS.slice(0, 3)]} onChange={(v) => setTarget(v)} /></Field>}
      {card.id === 'extract_highlights' && <Field label="留下"><Segmented label="目标时长" value={target} options={[...LENGTHS]} onChange={(v) => setTarget(v)} /></Field>}
      <div className={css.checks} data-wrap>
        {card.id === 'talking_head' && [check('clean', '剪口误'), check('captions', '字幕'), check('voice', '优化人声'), check('zoom', '跳切推近'), check('music', '轻音乐')]}
        {card.id === 'extract_highlights' && [check('useTranscript', '听懂内容'), check('captions', '加字幕')]}
        {card.id === 'auto_package' && [check('filter', '滤镜'), check('transitions', '转场'), check('music', '配乐'), check('ending', '片尾')]}
      </div>
      <p className={css.hint}>{missing ?? `${card.note}${total && card.id !== 'beat_montage' ? ` · 当前 ${formatSeconds(total)}` : ''}`}</p>
      {missing && card.id !== 'auto_package' ? <Button variant="primary" block onClick={() => void pickFiles({ accept: 'video/*,image/*,audio/*' }).then((f) => importFiles(f))}>导入素材</Button>
        : <Button variant="primary" block icon={Play} disabled={Boolean(missing)} onClick={start}>开始</Button>}
    </section>
  );
}
