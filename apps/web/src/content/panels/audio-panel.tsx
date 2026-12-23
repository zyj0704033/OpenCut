import { catalog, type Asset, type AudioResource } from '@opencut/core';
import { Music, Pause, Play, Plus, Star, Upload, AudioLines } from 'lucide-react';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { beginDrag, insertItems } from '@/app/insert.ts';
import { importFiles, pickFiles } from '@/app/import.ts';
import { services } from '@/app/services.ts';
import { toggleFavorite, useEditor, useUi } from '@/store';
import { Button, Empty, SearchInput, Tabs, toast } from '@/ui';
import { audioPeaks, audioUrl } from '../audio/library.ts';
import { previewStore, stopPreview, togglePreview } from '../audio/preview.ts';
import css from './content.module.css';

const clock = (ms: number) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}`);
const hue = (text: string) => [...text].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 360, 7);

interface RowProps { title: string; detail: string; tip: string; url: string; peaks: number[]; seed: string; music: boolean; favorite?: { on: boolean; toggle(): void }; onAdd(): void; onDrag(e: React.DragEvent): void; id: string }
function Row({ title, detail, tip, url, peaks, seed, music, favorite, onAdd, onDrag, id }: RowProps) {
  const playing = previewStore((s) => s.url === url), ratio = previewStore((s) => (s.url === url ? s.ratio : 0)), h = hue(seed);
  const toggle = (at?: number) => togglePreview(url, () => toast.error('试听失败，请重试'), at);
  return (
    <div className={css.audio} data-playing={playing || undefined} data-resource={id} title={tip} draggable onDragStart={onDrag} onDoubleClick={() => { stopPreview(); onAdd(); }}>
      <button type="button" className={css.cover} aria-label={playing ? `停止试听${title}` : `试听${title}`} style={{ background: `linear-gradient(135deg, hsl(${h} 62% 52%), hsl(${(h + 48) % 360} 58% 34%))` }} onClick={() => toggle()} onDoubleClick={(e) => e.stopPropagation()}>
        {playing ? <Pause size={16} fill="currentColor" /> : music ? <Music size={16} /> : <AudioLines size={16} />}
      </button>
      <div className={css.audioInfo}>
        <div className={css.audioName}><b>{title}</b><span>{detail}</span></div>
        <div className={css.wave} onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); toggle(Math.min(0.99, Math.max(0, (e.clientX - b.left) / b.width))); }}>
          {peaks.map((p, i) => <i key={i} data-on={(playing && i / peaks.length <= ratio) || undefined} style={{ height: `${Math.max(8, p * 100)}%` }} />)}
        </div>
      </div>
      <div className={css.audioActions} data-pinned={favorite?.on || undefined}>
        {favorite && <button type="button" className="ui-icon-btn" data-size="s" data-on={favorite.on || undefined} aria-label={favorite.on ? '取消收藏' : '收藏'} onClick={favorite.toggle}><Star size={14} fill={favorite.on ? 'currentColor' : 'none'} /></button>}
        <button type="button" className={css.add} aria-label={`添加${title}`} onClick={onAdd}><Plus size={14} strokeWidth={2.6} /></button>
      </div>
    </div>
  );
}

const FAVORITES = '收藏', RECENT = '最近', ALL = '全部';
function Library({ kind }: { kind: 'music' | 'sfx' }) {
  const [text, setText] = useState(''), [category, setCategory] = useState(ALL), search = useDeferredValue(text.trim());
  const favorites = useUi((s) => s.favorites), recents = useUi((s) => s.recents);
  const all = useMemo(() => catalog.list(kind) as AudioResource[], [kind]);
  const pick = (ids: string[]) => ids.map((id) => all.find((r) => r.id === id)).filter((r) => r !== undefined);
  const groups: [string, AudioResource[]][] = search ? [['', catalog.search({ kind, text: search }) as AudioResource[]]] : category === FAVORITES ? [['', pick(favorites)]] : category === RECENT ? [['', pick(recents)]]
    : catalog.categories(kind).filter((c) => category === ALL || c === category).map((c) => [category === ALL ? c : '', all.filter((r) => r.category === c)]);
  const tabs = [ALL, ...(pick(favorites).length ? [FAVORITES] : []), ...(pick(recents).length ? [RECENT] : []), ...catalog.categories(kind)];
  return (
    <div className="ui-resources">
      <div className="ui-resources-bar"><SearchInput value={text} onChange={setText} placeholder={kind === 'music' ? '搜索音乐：风格、情绪、场景' : '搜索音效：转场、点击、掌声'} /></div>
      <div className="ui-resources-main">
        {!search && <div className="ui-resources-cats" role="tablist">{tabs.map((t) => <button key={t} type="button" role="tab" aria-selected={t === category} onClick={() => setCategory(t)}>{t}</button>)}</div>}
        <div className={css.audioList}>
          {groups.every(([, l]) => !l.length) && <Empty>没有找到相关{kind === 'music' ? '音乐' : '音效'}</Empty>}
          {groups.map(([title, list]) => list.length > 0 && <div key={title || 'only'}>{title && <h3>{title}</h3>}{list.map((r) => (
            <Row key={r.id} id={r.id} title={r.name} detail={`${clock(r.durationMs)}${r.bpm ? ` · ${r.bpm} BPM` : ''}`} tip={r.description} url={audioUrl(r.id)} peaks={audioPeaks(r.id)} seed={r.id} music={kind === 'music'}
              favorite={{ on: favorites.includes(r.id), toggle: () => toggleFavorite(r.id) }} onAdd={() => { insertItems([{ kind: 'resource', resourceId: r.id }]); }} onDrag={(e) => { stopPreview(); beginDrag(e, [{ kind: 'resource', resourceId: r.id }], r.name); }} />
          ))}</div>)}
        </div>
      </div>
    </div>
  );
}

/** 草稿里已导入的音频文件 */
function Local() {
  const assets = useEditor((s) => s.draft.assets), list = useMemo(() => Object.values(assets).filter((a) => a.type === 'audio' && a.source.kind !== 'resource').sort((a, b) => b.addedAtMs - a.addedAtMs), [assets]);
  const pick = async () => { const files = await pickFiles({ accept: 'audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg,.opus' }); if (files.length) await importFiles(files); };
  return (
    <div className="ui-resources">
      <div className={css.head} style={{ paddingTop: 10 }}><Button block icon={Upload} onClick={() => void pick()}>导入音频文件</Button></div>
      <div className={css.audioList}>{list.length ? list.map((a) => <LocalRow key={a.id} asset={a} />) : <Empty icon={Music}>导入的歌曲、录音会显示在这里</Empty>}</div>
    </div>
  );
}
function LocalRow({ asset }: { asset: Asset }) {
  const [url, setUrl] = useState(''), [peaks, setPeaks] = useState<number[]>([]);
  useEffect(() => {
    let alive = true, made = '';
    void services().files.get(asset).then((b) => { if (b && alive) { made = URL.createObjectURL(b); setUrl(made); } });
    void services().media.getWaveform(asset).then((w) => {
      if (!w || !alive) return;
      const n = 64, step = w.peaks.length / n, out = Array.from({ length: n }, (_, i) => { let m = 0; for (let k = Math.floor(i * step); k < (i + 1) * step; k++) m = Math.max(m, w.peaks[k] ?? 0); return m; }), top = Math.max(0.01, ...out);
      setPeaks(out.map((v) => v / top));
    });
    return () => { alive = false; if (made) { if (previewStore.getState().url === made) stopPreview(); URL.revokeObjectURL(made); } };
  }, [asset]);
  return <Row id={asset.id} title={asset.name} detail={clock(asset.durationMs)} tip={asset.name} url={url} peaks={peaks} seed={asset.id} music onAdd={() => { insertItems([{ kind: 'asset', assetId: asset.id }]); }} onDrag={(e) => { stopPreview(); beginDrag(e, [{ kind: 'asset', assetId: asset.id }], asset.name); }} />;
}

type TabId = 'music' | 'sfx' | 'local';
const TABS: { id: TabId; title: string }[] = [{ id: 'music', title: '音乐素材' }, { id: 'sfx', title: '音效素材' }, { id: 'local', title: '本地音频' }];
export function AudioPanel() {
  const [tab, setTab] = useState<TabId>('music');
  useEffect(() => stopPreview, [tab]);
  return <div className={css.panel}><Tabs<TabId> value={tab} tabs={TABS} onChange={setTab} />{tab === 'local' ? <Local /> : <Library key={tab} kind={tab} />}</div>;
}

